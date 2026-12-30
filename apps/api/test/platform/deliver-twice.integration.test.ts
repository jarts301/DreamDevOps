import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { webhookSecret } from '@dreamdevops/contracts/webhooks/signature';
import { placeId } from '@dreamdevops/contracts/environments/telemetry';
import { parseCompanyId, runWithCompany } from '@dreamdevops/shared-kernel';
import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AlertChecks } from '../../src/alerts/application/alert-checks.ts';
import { BACKGROUND_PROCESSING } from '../../src/background/background-processing.ts';
import { BACKGROUND_SUBSCRIBERS, type BackgroundSubscriber } from '../../src/background/background-subscriber.ts';
import { Builds } from '../../src/builds/application/builds.ts';
import { IMAGE_REGISTRY, PIPELINE_HOST } from '../../src/builds/application/ports.ts';
import { ENVIRONMENT_REPOSITORIES } from '../../src/environments/application/ports.ts';
import { IDENTITY_PROVIDER } from '../../src/identity-access/application/ports.ts';
import { MAILER, WEBHOOK_SENDER } from '../../src/notifications/application/ports.ts';
import { Releases } from '../../src/releases/application/releases.ts';
import { PermanentSourceError, SOURCE_HOST } from '../../src/source-governance/application/ports.ts';
import { GIT_PROVIDER, PermanentProvisioningError } from '../../src/tenancy/application/ports.ts';
import {
  FakeEnvironmentRepositories,
  FakeGitProvider,
  FakeIdentityProvider,
  FakeImageRegistry,
  FakeMailer,
  FakePipelineHost,
  FakeSourceHost,
} from '../fakes.ts';
import { HttpStub } from '../support/http-stub.ts';
import { type Agent, signIn as signInAs } from '../support/integration.ts';
import { noting, type Repeat, RepeatedDelivery } from '../support/repeated-delivery.ts';
import { buildApp, testConfig } from '../test-app.ts';
import { startTestDatabase, type TestDatabase } from '../test-database.ts';

/**
 * Delivery is at least once, so every handler must be safe to repeat. This runs one company
 * through everything that has a handler, with every event delivered twice to every handler,
 * and compares the database and the other tools before and after each repeat.
 *
 * It ends by delivering every event again, in the original order. A job whose worker died is
 * only given out again once it expires, so newer events can have been handled by then, and
 * the repeat must not undo what they did.
 */

const ZERO = '0'.repeat(40);
const TOKEN_URL = 'http://api.test/api/v1/agent/token';
/** What can't be taken back once done, so a repeat must never do it again. */
const IRREVERSIBLE = ['mail.send', 'chat.post', 'pipelines.run', 'registry.deleteTag'];

const calls: string[] = [];
const git = new FakeGitProvider();
const source = new FakeSourceHost();
const registry = new FakeImageRegistry();
const pipelines = new FakePipelineHost();
const environments = new FakeEnvironmentRepositories();
const mailer = new FakeMailer();
const posts: { url: string; body: object }[] = [];
const chat = { post: async (url: string, body: object) => void posts.push({ url, body }) };
const prometheus = new HttpStub();
let cpu = '10';

let database: TestDatabase;
let superuser: pg.Pool;
let app: INestApplication;
let delivery: RepeatedDelivery;
let late: Repeat[] = [];
let world: Awaited<ReturnType<typeof runEverything>>;

/** What the other tools hold. A commit has one status per context: setting it again replaces it. */
const outside = () => ({
  'git.organizations': git.organizations,
  'git.repositories': new Map(
    [...source.repositories].map(([name, repository]) => [
      name,
      { ...repository, statuses: new Map(repository.statuses.map(({ commit, status }) => [`${commit} ${status.context}`, status])) },
    ]),
  ),
  'git.teams': source.teams,
  'git.pipelines': pipelines.pipelines,
  'git.runs': pipelines.runs,
  'git.environments': environments.repositories,
  'git.deployKeys': environments.deployKeys,
  'registry.images': registry.images,
  'registry.signatures': registry.signatures,
  'mail.sent': mailer.sent,
  'chat.posts': posts,
});

const settle = () => delivery.settle();
const signIn = (user: string) => signInAs(app, user);

beforeAll(async () => {
  await prometheus.start();
  prometheus.on('POST', '/api/v1/query', (recorded) => {
    const query = new URLSearchParams(String(recorded.body)).get('query') ?? '';
    const places = /dreamdevops_place_id=~?"([^"]+)"/.exec(query)?.[1]!.split('|') ?? [];
    return {
      body: {
        status: 'success',
        data: {
          resultType: 'vector',
          result: places.map((id) => ({ metric: { dreamdevops_place_id: id }, value: [Date.now() / 1000, cpu] })),
        },
      },
    };
  });
  database = await startTestDatabase();
  superuser = new pg.Pool({ connectionString: database.superuserUrl() });
  app = await buildApp({
    background: true,
    config: { databaseUrl: database.urlFor('app'), secureCookies: false, prometheusUrl: prometheus.url },
    overrides: [
      { provide: IDENTITY_PROVIDER, useValue: new FakeIdentityProvider() },
      { provide: GIT_PROVIDER, useValue: noting(git, 'git', calls) },
      { provide: SOURCE_HOST, useValue: noting(source, 'source', calls) },
      { provide: IMAGE_REGISTRY, useValue: noting(registry, 'registry', calls) },
      { provide: PIPELINE_HOST, useValue: noting(pipelines, 'pipelines', calls) },
      { provide: ENVIRONMENT_REPOSITORIES, useValue: noting(environments, 'environments', calls) },
      { provide: MAILER, useValue: noting(mailer, 'mail', calls) },
      { provide: WEBHOOK_SENDER, useValue: noting(chat, 'chat', calls) },
      {
        provide: BACKGROUND_PROCESSING,
        useFactory: (subscribers: readonly BackgroundSubscriber[]) =>
          new RepeatedDelivery({
            subscribers,
            relayUrl: database.urlFor('relay'),
            superuserUrl: database.superuserUrl(),
            outside,
            calls,
          }),
        inject: [BACKGROUND_SUBSCRIBERS],
      },
    ],
  });
  delivery = app.get(BACKGROUND_PROCESSING);
  world = await runEverything();
  late = await delivery.replayAll();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await superuser?.end();
  await prometheus.stop();
  await database?.stop();
});

/**
 * A company whose Git organization couldn't be made gets another try from a repeat, which only
 * counts it, or puts the company right. It announces nothing twice.
 */
const isAnotherTry = (change: string) => /^tenancy\.company_resources: attempts \d+ became \d+$/.test(change);

/** One line per repeat that did something, so a failure says which handler and what. */
const unsafe = (repeats: readonly Repeat[]) =>
  repeats.flatMap(({ queue, eventType, changes, calls: made }) => [
    ...changes.filter((change) => !isAnotherTry(change)).map((change) => `${queue} (${eventType}) ${change}`),
    ...made.filter((call) => IRREVERSIBLE.includes(call)).map((call) => `${queue} (${eventType}) called ${call} again`),
  ]);

describe('every handler of an event', () => {
  it('is given at least one event here, so none is left out', () => {
    expect([...delivery.handled()].filter(([, count]) => count === 0).map(([queue]) => queue)).toEqual([]);
  });

  it('does nothing more when the same event comes twice in a row', () => {
    expect(unsafe(delivery.repeats)).toEqual([]);
  });

  it('does not undo what happened since when an old event comes again', () => {
    expect(unsafe(late)).toEqual([]);
  });
});

/**
 * A repeat must also finish what the first delivery began. A handler that commits a step and
 * then stops leaves the rest to the repeat, which must not take that step as all of it.
 */
describe('a handler that stopped halfway', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const release = async (version: string) => {
    const { body } = await world.lead.get(`${world.applicationPath}/releases`).expect(200);
    return body.releases.find((entry: { version: string }) => entry.version === version) as {
      status: string;
      candidates: { buildId: string | null }[];
      mergeBackPullRequest: number | null;
      finalBuildId: string | null;
    };
  };
  const rcStatus = (commit: string) =>
    world.repository().statuses.filter((entry) => entry.commit === commit && entry.status.context === 'dreamdevops/rc-image').at(-1)?.status.state;

  it('still builds a release candidate that was tagged before it stopped', async () => {
    world.push('develop');
    vi.spyOn(app.get(Builds), 'request').mockRejectedValueOnce(new Error('Stopped.'));
    await world.lead.post(`${world.applicationPath}/releases`).send({ kind: 'release', version: '0.2.0' }).expect(201);

    await settle();

    expect((await release('0.2.0')).candidates).toEqual([expect.objectContaining({ buildId: expect.any(String) })]);
  });

  it('does not report a finished candidate as still building', async () => {
    const commit = world.push('release/0.2.0');
    await world.pushed('release/0.2.0', commit, world.repository().branches.get('develop')!);
    await world.runPipeline(await world.newestBuild('rc'));
    expect(rcStatus(commit)).toBe('success');
    // It stopped after it asked for the build, before it noted which one.
    await superuser.query('UPDATE releases.candidates SET build_id = NULL WHERE commit_sha = $1', [commit]);

    await delivery.replayAll();

    expect(rcStatus(commit)).toBe('success');
    expect((await release('0.2.0')).candidates.map((candidate) => candidate.buildId)).toEqual([expect.any(String), expect.any(String)]);
  });

  it('still opens the pull request back into develop, even once the version is published', async () => {
    // The one the last release opened was merged since, so this release needs its own.
    world.repository().pullRequests.splice(0);
    const merge = () =>
      runWithCompany(parseCompanyId(world.companyId), () =>
        app.get(Releases).onPullRequestMerged({ applicationId: world.applicationId, head: 'release/0.2.0', base: 'main', mergeCommit: 'f'.repeat(40) }),
      );
    vi.spyOn(source, 'openPullRequest').mockRejectedValueOnce(new Error('Stopped.'));
    await expect(merge()).rejects.toThrow('Stopped.');
    await settle();
    const begun = (await release('0.2.0')).finalBuildId;
    if (begun !== null) {
      await world.runPipeline(begun);
    }

    await merge();
    await settle();

    expect(await release('0.2.0')).toMatchObject({ mergeBackPullRequest: expect.any(Number), finalBuildId: expect.any(String) });
  });
});

/** Takes one company through everything a handler reacts to, going back on much of it. */
async function runEverything() {
  // The company, whose Git organization can't be made at first.
  const platformAdmin = await signIn('platform-admin');
  // Twice, so a repeat that tries again fails again too, and is seen to have tried.
  git.failures.push(...[1, 2].map(() => new PermanentProvisioningError('The Git service refused.')));
  const { body: created } = await platformAdmin
    .post('/api/v1/platform/companies')
    .send({ name: 'Company', firstAdminEmail: 'admin@example.com' })
    .expect(201);
  const companyId = created.company.id as string;
  const organization = created.company.slug as string;
  const company = `/api/v1/platform/companies/${companyId}`;
  await settle();
  git.failures.length = 0;
  await platformAdmin.post(`${company}/provision`).expect(204);
  await settle();
  await platformAdmin.patch(company).send({ name: 'Company One' }).expect(204);
  await settle();
  await platformAdmin.patch(company).send({ name: 'Company Two' }).expect(204);
  await settle();
  const admin = await signIn('admin');
  await admin.post('/api/v1/invitations/accept').send({ token: created.invitation.token }).expect(200);
  const join = async (name: string, role: string): Promise<Agent> => {
    const { body } = await admin.post('/api/v1/company/invitations').send({ email: `${name}@example.com`, role }).expect(201);
    const agent = await signIn(name);
    await agent.post('/api/v1/invitations/accept').send({ token: body.token }).expect(200);
    return agent;
  };
  await admin
    .post('/api/v1/company/notification-rules')
    .send({ name: 'Everyone', kind: 'generic', url: 'https://chat.example.com/hook', eventTypes: ['RoleGranted', 'DeploymentFailed'] })
    .expect(201);
  for (const name of ['admin', 'developer', 'operator', 'lead']) {
    source.users.add(`${name}@example.com`).add(name).add(`fake|${name}`);
  }
  const developer = await join('developer', 'developer');
  const operator = await join('operator', 'operator');
  const lead = await join('lead', 'tech-lead');
  await settle();

  // Suspended and back.
  await platformAdmin.post(`${company}/suspend`).expect(204);
  await settle();
  await platformAdmin.post(`${company}/reactivate`).expect(204);
  await settle();

  // The application, whose repository can't be made at first, then archived and restored.
  source.failures.push(...[1, 2].map(() => new PermanentSourceError('The Git service refused.')));
  const { body: application } = await lead
    .post('/api/v1/company/applications')
    .send({ name: 'Billing API', type: 'restful-service' })
    .expect(201);
  const applicationPath = `/api/v1/company/applications/${application.id}`;
  await settle();
  source.failures.length = 0;
  await admin.post(`${applicationPath}/repository`).expect((response) => expect(response.status).toBeLessThan(300));
  await settle();
  await admin.post(`${applicationPath}/archive`).expect(204);
  await settle();
  await admin.post(`${applicationPath}/restore`).expect(204);
  await settle();

  const slug = application.slug as string;
  const webhook = async (event: string, payload: object) => {
    const body = JSON.stringify({ repository: { full_name: `${organization}/${slug}` }, ...payload });
    await request(app.getHttpServer())
      .post('/api/v1/webhooks/forgejo')
      .set('Content-Type', 'application/json')
      .set('X-Forgejo-Event', event)
      .set('X-Forgejo-Delivery', randomUUID())
      .set('X-Forgejo-Signature', createHmac('sha256', webhookSecret(testConfig().webhookSecretKey, application.id)).update(body).digest('hex'))
      .send(body)
      .expect(204);
    await settle();
  };
  const pushed = (branch: string, after: string, before: string) =>
    webhook('push', { ref: `refs/heads/${branch}`, before, after, commits: [{}], pusher: { login: 'someone' } });

  /** Plays a build's pipeline jobs. */
  const runPipeline = async (buildId: string, options: { testsPass?: boolean; check?: boolean } = {}) => {
    const send = async (path: string, body: string | Buffer, type = 'application/octet-stream') => {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/pipeline/builds/${buildId}${path}`)
        .set('Authorization', `Bearer ${pipelines.tokenOf(buildId)}`)
        .set('Content-Type', type)
        .send(body);
      expect(`${path} ${response.status}`).toBe(`${path} 204`);
    };
    await send('/reports/secrets', '[]');
    await send(`/reports/tests?passed=${options.testsPass ?? true}`, 'output');
    if (options.check !== true && options.testsPass !== false) {
      const image = Buffer.from(`image of ${buildId}`);
      await send('/image/parts/0', image.toString('base64'), 'text/plain');
      await send(`/image/complete?parts=1&sha256=${createHash('sha256').update(image).digest('hex')}`, '');
      await send('/reports/scan', JSON.stringify({ Results: [] }));
      await send('/reports/sbom', JSON.stringify({ bomFormat: 'CycloneDX', components: [] }));
    }
    await settle();
  };
  const newestBuild = async (kind: string) => {
    const { rows } = await superuser.query<{ id: string }>('SELECT id FROM builds.builds WHERE kind = $1 ORDER BY created_at DESC LIMIT 1', [kind]);
    return rows[0]!.id;
  };

  // A feature branch, built, deleted, then made again and built again.
  for (const last of [false, true]) {
    const commit = source.push(organization, slug, 'feature/login');
    await pushed('feature/login', commit, ZERO);
    await developer.post(`${applicationPath}/feature-builds`).send({ branch: 'feature/login' }).expect(201);
    await settle();
    await runPipeline(await newestBuild('feature'));
    if (!last) {
      await pushed('feature/login', ZERO, commit);
    }
  }

  // A pull request whose check fails, then passes for the same commit when it's opened again.
  const checked = source.push(organization, slug, 'feature/checked');
  for (const action of ['opened', 'reopened']) {
    await webhook('pull_request', {
      action,
      number: 9,
      pull_request: { number: 9, head: { ref: 'feature/checked', sha: checked }, base: { ref: 'develop' } },
    });
    await runPipeline(await newestBuild('check'), { check: true, testsPass: action === 'reopened' });
  }

  // Another pull request, whose check fails and is left at that.
  const broken = source.push(organization, slug, 'feature/broken');
  await webhook('pull_request', {
    action: 'opened',
    number: 10,
    pull_request: { number: 10, head: { ref: 'feature/broken', sha: broken }, base: { ref: 'develop' } },
  });
  await runPipeline(await newestBuild('check'), { check: true, testsPass: false });

  // A release whose first candidate fails, and whose second becomes the version.
  await lead.post(`${applicationPath}/releases`).send({ kind: 'release', version: '0.1.0' }).expect(201);
  await settle();
  await runPipeline(await newestBuild('rc'), { testsPass: false });
  const first = source.repositories.get(`${organization}/${slug}`)!.branches.get('release/0.1.0')!;
  await pushed('release/0.1.0', source.push(organization, slug, 'release/0.1.0'), first);
  await runPipeline(await newestBuild('rc'));
  const merged = (branch: string) =>
    webhook('pull_request', {
      action: 'closed',
      number: 1,
      pull_request: {
        number: 1,
        merged: true,
        merge_commit_sha: source.merge(organization, slug, branch, 'main'),
        head: { ref: branch },
        base: { ref: 'main' },
      },
    });
  await merged('release/0.1.0');
  await runPipeline(await newestBuild('final'));

  // A hotfix whose final image fails, and waits for someone to ask for it again.
  await lead.post(`${applicationPath}/releases`).send({ kind: 'hotfix', version: '0.1.1' }).expect(201);
  await settle();
  await runPipeline(await newestBuild('rc'));
  await merged('hotfix/0.1.1');
  await runPipeline(await newestBuild('final'), { testsPass: false });

  // An environment, with one target, then another.
  const { body: environment } = await operator.post('/api/v1/company/environments').send({ name: 'Staging', kind: 'test' }).expect(201);
  const target = `/api/v1/company/environments/${environment.id}/target`;
  const connect = async () => connectAgent((await operator.post(target).expect(201)).body.registrationToken as string);
  await connect();
  await operator.delete(target).expect(204);
  await settle();
  const agent = await connect();

  // Deployments: one that works, one that fails, one that's aborted, and a newer one that works.
  const deploy = async (phase: 'Healthy' | 'Degraded' | 'Aborted') => {
    const { body } = await developer
      .post(`${applicationPath}/deployments`)
      .send({ environment: environment.id, version: await newestBuild('feature'), strategy: phase === 'Aborted' ? 'blue-green' : 'rolling' })
      .expect(201);
    await settle();
    if (phase === 'Aborted') {
      await agent.heartbeat(body.id, 'Paused');
      await developer.post(`/api/v1/company/deployments/${body.id}/abort`).expect(204);
    }
    await agent.heartbeat(body.id, phase);
    await settle();
  };
  await deploy('Healthy');
  await deploy('Degraded');
  await deploy('Aborted');
  await deploy('Healthy');

  // An alert that fires and is resolved, for someone who leaves and comes back.
  const members = (await operator.get('/api/v1/company/alerts/members').expect(200)).body as { userId: string; email: string }[];
  const { userId } = members.find((member) => member.email === 'developer@example.com')!;
  const { body: alert } = await operator
    .post('/api/v1/company/alerts')
    .send({
      name: 'High CPU',
      environmentId: environment.id,
      applicationId: application.id,
      metric: 'cpu',
      comparator: 'above',
      threshold: 80,
      forMinutes: 0,
      recipients: [userId],
    })
    .expect(201);
  expect(alert.placeId).toBe(placeId(environment.id, application.id));
  for (const value of ['95', '10']) {
    cpu = value;
    await runWithCompany(parseCompanyId(companyId), () => app.get(AlertChecks).check());
    await settle();
  }
  await admin.delete(`/api/v1/company/members/${userId}`).expect(204);
  await settle();
  await join('developer', 'developer');
  await settle();
  await operator.patch(`/api/v1/company/alerts/${alert.id}`).send({ recipients: [userId] }).expect(200);
  await settle();
  return { companyId, applicationId: application.id as string, applicationPath, repository: () => source.repositories.get(`${organization}/${slug}`)!, lead, newestBuild, runPipeline, pushed, push: (branch: string) => source.push(organization, slug, branch) };
}

/** Plays the agent of a target: it registers, adds its deploy key and reports. */
async function connectAgent(registrationToken: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const { x } = publicKey.export({ format: 'jwk' }) as { x: string };
  const server = app.getHttpServer();
  const { body } = await request(server)
    .post('/api/v1/agent/register')
    .send({ registrationToken, publicKey: { kty: 'OKP', crv: 'Ed25519', x } })
    .expect(201);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { iss: body.targetId, sub: body.targetId, aud: TOKEN_URL, iat: now, exp: now + 60, jti: randomBytes(16).toString('base64url') };
  const unsigned = `${encode({ alg: 'EdDSA', typ: 'JWT' })}.${encode(claims)}`;
  const assertion = `${unsigned}.${sign(null, Buffer.from(unsigned), privateKey).toString('base64url')}`;
  const { accessToken } = (await request(server).post('/api/v1/agent/token').send({ assertion }).expect(200)).body as { accessToken: string };
  const call = (method: 'put' | 'post', path: string, content: object) =>
    request(server)[method](`/api/v1/agent${path}`).set('Authorization', `Bearer ${accessToken}`).send(content);
  await call('put', '/deploy-key', { publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${randomBytes(33).toString('base64url').replaceAll(/[-_]/g, 'A').slice(0, 43)}` }).expect(204);
  const heartbeat = async (deploymentId: string, phase: string) => {
    const ready = phase === 'Healthy' || phase === 'Paused' ? 2 : 0;
    const workload = {
      deploymentId,
      namespace: 'billing-api',
      name: 'billing-api',
      kind: 'Rollout',
      phase,
      desired: 2,
      updated: ready,
      ready,
      available: ready,
      message: null,
    };
    await call('post', '/heartbeat', { agentVersion: '0.1.3', sync: null, workloads: [workload] }).expect(200);
  };
  return { heartbeat };
}

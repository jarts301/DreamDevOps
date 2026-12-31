import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IDENTITY_PROVIDER } from '../../src/identity-access/application/ports.ts';
import { PermanentSourceError, SOURCE_HOST } from '../../src/source-governance/application/ports.ts';
import { POLICY_VERSION, Repositories } from '../../src/source-governance/application/repositories.ts';
import { GIT_PROVIDER } from '../../src/tenancy/application/ports.ts';
import { FakeGitProvider, FakeIdentityProvider, FakeSourceHost } from '../fakes.ts';
import { buildApp } from '../test-app.ts';
import { startTestDatabase, type TestDatabase } from '../test-database.ts';
import { type Agent, asContextRole, eventually as waitUntil, signIn as signInAs, unique } from '../support/integration.ts';

let database: TestDatabase;
let ownerPool: pg.Pool;
let app: INestApplication;
const host = new FakeSourceHost();

const eventually = (assertion: () => Promise<void> | void) => waitUntil(assertion);

const signIn = (user: string) => signInAs(app, user);

/** The fake login gives each person this subject, which is also their Git username. */
const gitUser = (name: string) => `fake|${name}`;

const createCompany = async () => {
  const platformAdmin = await signIn('platform-admin');
  const adminName = unique('admin');
  const { body } = await platformAdmin
    .post('/api/v1/platform/companies')
    .send({ name: unique('Company'), firstAdminEmail: `${adminName}@example.com` })
    .expect(201);
  const admin = await signIn(adminName);
  await admin.post('/api/v1/invitations/accept').send({ token: body.invitation.token }).expect(200);
  // Repositories need the company's Git organization, which is set up in the background.
  await eventually(async () => {
    const { rows } = await ownerPool.query('SELECT status FROM tenancy.companies WHERE id = $1', [body.company.id]);
    expect(rows[0].status).toBe('active');
  });
  return {
    platformAdmin,
    admin,
    adminName,
    companyId: body.company.id as string,
    organization: body.company.slug as string,
  };
};

const addMember = async (admin: Agent, role: string) => {
  const name = unique(role);
  const { body } = await admin
    .post('/api/v1/company/invitations')
    .send({ email: `${name}@example.com`, role })
    .expect(201);
  const agent = await signIn(name);
  await agent.post('/api/v1/invitations/accept').send({ token: body.token }).expect(200);
  const me = await agent.get('/api/v1/auth/me').expect(200);
  return { agent, name, userId: me.body.userId as string };
};

const register = async (agent: Agent, name: string, type = 'restful-service', blueprint?: string) =>
  (await agent.post('/api/v1/company/applications').send({ name, type, blueprint }).expect(201)).body as {
    id: string;
    slug: string;
    blueprint: { key: string; name: string; language: string; framework: string } | null;
  };

const repositoryOf = async (agent: Agent, applicationId: string) => {
  const { body } = await agent.get('/api/v1/company/repositories').expect(200);
  return (body as { applicationId: string }[]).find((repository) => repository.applicationId === applicationId) as
    | {
        status: string;
        fullName: string;
        url: string;
        blueprint: { key: string; version: string } | null;
        lastError: string | null;
      }
    | undefined;
};

const auditTypes = async (admin: Agent) =>
  ((await admin.get('/api/v1/company/audit').expect(200)).body.entries as { eventType: string }[]).map(
    (entry) => entry.eventType,
  );

beforeAll(async () => {
  database = await startTestDatabase();
  ownerPool = new pg.Pool({ connectionString: database.urlFor('owner') });
  app = await buildApp({
    background: true,
    config: {
      databaseUrl: database.urlFor('app'),
      relayDatabaseUrl: database.urlFor('relay'),
      jobsDatabaseUrl: database.urlFor('jobs'),
      secureCookies: false,
      provisioningMaxAttempts: 3,
      provisioningRetrySeconds: 1,
    },
    overrides: [
      { provide: IDENTITY_PROVIDER, useValue: new FakeIdentityProvider() },
      { provide: GIT_PROVIDER, useValue: new FakeGitProvider() },
      { provide: SOURCE_HOST, useValue: host },
    ],
  });
}, 180_000);

afterAll(async () => {
  await app?.close();
  await ownerPool?.end();
  await database?.stop();
});

beforeEach(() => {
  host.failures.length = 0;
});

describe('application types', () => {
  it('show the blueprint each type starts from', async () => {
    const { admin } = await createCompany();

    const { body } = await admin.get('/api/v1/company/application-types').expect(200);

    expect(body).toEqual([
      expect.objectContaining({
        key: 'restful-service',
        blueprint: expect.objectContaining({ key: 'node-service', version: '1.3.1', language: 'TypeScript' }),
      }),
      expect.objectContaining({
        key: 'web-frontend',
        blueprint: expect.objectContaining({ key: 'angular-frontend', version: '1.3.1' }),
      }),
    ]);
    // A web frontend can start from any of several languages and frameworks.
    const frontend = (body as { key: string; blueprints: { key: string; language: string; framework: string }[] }[]).find(
      (type) => type.key === 'web-frontend',
    )!;
    expect(frontend.blueprints.map((blueprint) => `${blueprint.language}: ${blueprint.framework}`)).toEqual([
      'JavaScript: React 19',
      'JavaScript: Svelte 5',
      'JavaScript: Vue 3',
      'Python: PyScript 0.7, on Pyodide 314',
      'TypeScript: Angular 22',
      'TypeScript: React 19',
      'TypeScript: Svelte 5',
      'TypeScript: Vue 3',
    ]);
    expect(frontend.blueprints[0]).toEqual({
      key: 'react-javascript-frontend',
      version: '1.0.1',
      name: 'React frontend in JavaScript',
      description: expect.stringContaining('React'),
      language: 'JavaScript',
      framework: 'React 19',
    });
    // So can a service, and it still starts from node-service when none is chosen, though
    // others come before it by key.
    const service = (body as { key: string; blueprints: { language: string; framework: string }[] }[]).find(
      (type) => type.key === 'restful-service',
    )!;
    expect(service.blueprints.map((blueprint) => `${blueprint.language}: ${blueprint.framework}`)).toEqual([
      'C++: cpp-httplib on C++20',
      'JavaScript: Express 5 on Node.js 24',
      'JavaScript: Fastify 5 on Node.js 24',
      'Python: FastAPI on Python 3',
      'Python: Flask 3 on Python 3',
      'Rust: Actix Web 4',
      'Rust: Axum 0.8 on Tokio',
      'TypeScript: Express 5 on Node.js 24',
      'TypeScript: NestJS 12 on Node.js 24',
      'TypeScript: Fastify on Node.js 24',
    ]);
  });

  it('start from the blueprint each type names, or its first by key when the type names none it has', async () => {
    const { admin } = await createCompany();
    const defaultOf = async (type: string) =>
      ((await admin.get('/api/v1/company/application-types').expect(200)).body as { key: string; blueprint: { key: string } }[]).find(
        (candidate) => candidate.key === type,
      )!.blueprint.key;

    try {
      await ownerPool.query("UPDATE catalog.application_types SET default_blueprint = 'axum-rust-service' WHERE key = 'restful-service'");
      expect(await defaultOf('restful-service')).toBe('axum-rust-service');
      const application = await register(admin, 'Ledger');
      expect(application.blueprint).toMatchObject({ key: 'axum-rust-service', language: 'Rust' });

      await ownerPool.query("UPDATE catalog.application_types SET default_blueprint = 'angular-frontend' WHERE key = 'restful-service'");
      expect(await defaultOf('restful-service')).toBe('actix-web-rust-service');
    } finally {
      await ownerPool.query("UPDATE catalog.application_types SET default_blueprint = 'node-service' WHERE key = 'restful-service'");
    }
  });

  it('leave out a type with no blueprint, and refuse to register it', async () => {
    const { admin } = await createCompany();
    await ownerPool.query(
      "INSERT INTO catalog.application_types (key, name, description) VALUES ('mobile-app', 'Mobile App', 'Phones') ON CONFLICT DO NOTHING",
    );

    const { body } = await admin.get('/api/v1/company/application-types').expect(200);

    expect(body.map((type: { key: string }) => type.key)).not.toContain('mobile-app');
    await admin.post('/api/v1/company/applications').send({ name: 'Phone', type: 'mobile-app' }).expect(400);
  });
});

describe('the blueprint library', () => {
  it('lists every version for any signed-in user', async () => {
    const { admin } = await createCompany();

    const { body } = await admin.get('/api/v1/blueprints').expect(200);

    expect(body.map((blueprint: { key: string; version: string }) => `${blueprint.key}@${blueprint.version}`)).toEqual([
      'actix-web-rust-service@1.0.1',
      'actix-web-rust-service@1.0.0',
      'angular-frontend@1.3.1',
      'angular-frontend@1.3.0',
      'angular-frontend@1.2.0',
      'angular-frontend@1.1.0',
      'angular-frontend@1.0.0',
      'axum-rust-service@1.0.1',
      'axum-rust-service@1.0.0',
      'express-javascript-service@1.0.1',
      'express-javascript-service@1.0.0',
      'express-typescript-service@1.0.1',
      'express-typescript-service@1.0.0',
      'fastapi-python-service@1.0.2',
      'fastapi-python-service@1.0.1',
      'fastapi-python-service@1.0.0',
      'fastify-javascript-service@1.0.1',
      'fastify-javascript-service@1.0.0',
      'flask-python-service@1.0.2',
      'flask-python-service@1.0.1',
      'flask-python-service@1.0.0',
      'httplib-cpp-service@1.0.1',
      'httplib-cpp-service@1.0.0',
      'nestjs-typescript-service@1.0.1',
      'nestjs-typescript-service@1.0.0',
      'node-service@1.3.1',
      'node-service@1.3.0',
      'node-service@1.2.0',
      'node-service@1.1.0',
      'node-service@1.0.0',
      'pyscript-frontend@1.0.1',
      'pyscript-frontend@1.0.0',
      'react-javascript-frontend@1.0.1',
      'react-javascript-frontend@1.0.0',
      'react-typescript-frontend@1.0.1',
      'react-typescript-frontend@1.0.0',
      'svelte-javascript-frontend@1.0.1',
      'svelte-javascript-frontend@1.0.0',
      'svelte-typescript-frontend@1.0.1',
      'svelte-typescript-frontend@1.0.0',
      'vue-javascript-frontend@1.0.1',
      'vue-javascript-frontend@1.0.0',
      'vue-typescript-frontend@1.0.1',
      'vue-typescript-frontend@1.0.0',
    ]);
  });
});

describe('registering an application', () => {
  it('creates its repository from the blueprint, with Git Flow, in the background', async () => {
    const { admin, organization } = await createCompany();

    const application = await register(admin, 'Billing API');

    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));
    const repository = await repositoryOf(admin, application.id);
    expect(repository).toEqual({
      applicationId: application.id,
      status: 'ready',
      fullName: `${organization}/billing-api`,
      url: `http://git.test/${organization}/billing-api`,
      blueprint: { key: 'node-service', version: '1.3.1' },
      lastError: null,
    });
    const stored = host.repositories.get(`${organization}/billing-api`)!;
    expect(stored.gitFlow).toBe(true);
    const packageJson = stored.files.find((file) => file.path === 'package.json')!;
    expect(JSON.parse(packageJson.content.toString()).name).toBe('billing-api');
    await eventually(async () => expect(await auditTypes(admin)).toContain('RepositoryCreated'));
  });

  it('uses the blueprint of the chosen type', async () => {
    const { admin, organization } = await createCompany();

    const application = await register(admin, 'Storefront', 'web-frontend');

    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));
    const files = host.repositories.get(`${organization}/storefront`)!.files;
    expect(files.find((file) => file.path === 'src/app/app-info.ts')!.content.toString()).toContain('"Storefront"');
  });

  it('starts from the language and framework chosen for it', async () => {
    const { admin, organization } = await createCompany();

    const vue = await register(admin, 'Checkout', 'web-frontend', 'vue-typescript-frontend');
    const python = await register(admin, 'Dashboard', 'web-frontend', 'pyscript-frontend');

    expect(vue.blueprint).toEqual({ key: 'vue-typescript-frontend', name: 'Vue frontend in TypeScript', language: 'TypeScript', framework: 'Vue 3' });
    expect(python.blueprint).toMatchObject({ key: 'pyscript-frontend', language: 'Python' });
    await eventually(async () => expect((await repositoryOf(admin, vue.id))?.status).toBe('ready'));
    await eventually(async () => expect((await repositoryOf(admin, python.id))?.status).toBe('ready'));
    expect((await repositoryOf(admin, vue.id))?.blueprint).toEqual({ key: 'vue-typescript-frontend', version: '1.0.1' });
    const vueFiles = host.repositories.get(`${organization}/checkout`)!.files;
    expect(vueFiles.find((file) => file.path === 'src/App.vue')).toBeDefined();
    expect(JSON.parse(vueFiles.find((file) => file.path === 'package.json')!.content.toString()).name).toBe('checkout');
    const pythonFiles = host.repositories.get(`${organization}/dashboard`)!.files;
    expect(pythonFiles.find((file) => file.path === 'src/app_info.py')!.content.toString()).toContain('APP_NAME: str = "Dashboard"');
    // What each started from stays on the application, as the type does.
    const { body: listed } = await admin.get('/api/v1/company/applications').expect(200);
    expect(listed.map((application: { name: string; blueprint: { framework: string } }) => `${application.name}: ${application.blueprint.framework}`)).toEqual([
      'Checkout: Vue 3',
      'Dashboard: PyScript 0.7, on Pyodide 314',
    ]);
  });

  it('starts a service from the language and framework chosen for it', async () => {
    const { admin, organization } = await createCompany();

    const rust = await register(admin, 'Ledger', 'restful-service', 'axum-rust-service');
    const cpp = await register(admin, 'Pricing', 'restful-service', 'httplib-cpp-service');

    expect(rust.blueprint).toEqual({ key: 'axum-rust-service', name: 'Axum service in Rust', language: 'Rust', framework: 'Axum 0.8 on Tokio' });
    await eventually(async () => expect((await repositoryOf(admin, rust.id))?.status).toBe('ready'));
    await eventually(async () => expect((await repositoryOf(admin, cpp.id))?.status).toBe('ready'));
    const rustFiles = host.repositories.get(`${organization}/ledger`)!.files;
    expect(rustFiles.find((file) => file.path === 'src/telemetry.rs')!.content.toString()).toContain('SERVICE_NAME: &str = "ledger";');
    expect(rustFiles.find((file) => file.path === 'Cargo.lock')).toBeDefined();
    const cppFiles = host.repositories.get(`${organization}/pricing`)!.files;
    expect(cppFiles.find((file) => file.path === 'README.md')!.content.toString()).toMatch(/^# Pricing\n/);
  });

  it('refuses a framework its type doesn’t offer', async () => {
    const { admin } = await createCompany();

    for (const blueprint of ['node-service', 'cobol-frontend', 42]) {
      const { body } = await admin
        .post('/api/v1/company/applications')
        .send({ name: 'Storefront', type: 'web-frontend', blueprint })
        .expect(400);
      expect(body.detail).toBe('Choose one of the languages and frameworks this type offers.');
    }
    expect((await admin.get('/api/v1/company/applications').expect(200)).body).toEqual([]);
  });

  it('tries again after a temporary failure', async () => {
    const { admin } = await createCompany();
    host.failures.push(new Error('The Git service could not be reached.'));

    const application = await register(admin, 'Retried');

    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));
    expect((await repositoryOf(admin, application.id))?.lastError).toBeNull();
  });

  it('gives up on a permanent failure, says why, and can be tried again', async () => {
    const { admin } = await createCompany();
    host.failures.push(new PermanentSourceError('A repository named "clash" exists but belongs to something else.'));

    const application = await register(admin, 'Clash');

    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('failed'));
    expect((await repositoryOf(admin, application.id))?.lastError).toContain('belongs to something else');
    await eventually(async () => expect(await auditTypes(admin)).toContain('RepositoryCreationFailed'));

    await admin.post(`/api/v1/company/applications/${application.id}/repository`).expect(202);

    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));
    await admin.post(`/api/v1/company/applications/${application.id}/repository`).expect(409);
  });

  it('lets only Tech Leads and Company Admins ask for a repository', async () => {
    const { admin } = await createCompany();
    const developer = await addMember(admin, 'developer');
    const application = await register(admin, 'Guarded');

    await developer.agent.post(`/api/v1/company/applications/${application.id}/repository`).expect(403);
    await developer.agent.get('/api/v1/company/repositories').expect(200);
  });
});

describe('archiving an application', () => {
  it('makes its repository read-only, and restoring undoes it', async () => {
    const { admin, organization } = await createCompany();
    const application = await register(admin, 'Old Service');
    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));

    await admin.post(`/api/v1/company/applications/${application.id}/archive`).expect(204);
    await eventually(() => expect(host.repositories.get(`${organization}/old-service`)!.archived).toBe(true));

    await admin.post(`/api/v1/company/applications/${application.id}/restore`).expect(204);
    await eventually(() => expect(host.repositories.get(`${organization}/old-service`)!.archived).toBe(false));
  });

  it('refuses to create a repository while archived', async () => {
    const { admin } = await createCompany();
    const application = await register(admin, 'Shelved');
    await admin.post(`/api/v1/company/applications/${application.id}/archive`).expect(204);

    await admin.post(`/api/v1/company/applications/${application.id}/repository`).expect(409);
  });
});

describe('newer Git Flow rules', () => {
  it("reach every company's ready repositories made under older ones", async () => {
    const { admin, organization } = await createCompany();
    const application = await register(admin, 'Legacy Service');
    await eventually(async () => expect((await repositoryOf(admin, application.id))?.status).toBe('ready'));
    // As if it was made under the first rules. Row-level security binds even the owner, so the superuser reaches it.
    const superuser = new pg.Pool({ connectionString: database.superuserUrl() });
    const policyVersion = async () =>
      (await superuser.query('SELECT policy_version FROM source.repositories WHERE application_id = $1', [application.id])).rows;
    await superuser.query('UPDATE source.repositories SET policy_version = 1 WHERE application_id = $1', [application.id]);
    host.repositories.get(`${organization}/legacy-service`)!.gitFlow = false;
    const failures: string[] = [];

    await app.get(Repositories).upgradeEveryCompany((companyId) => failures.push(companyId));

    expect(failures).toEqual([]);
    expect(host.repositories.get(`${organization}/legacy-service`)!.gitFlow).toBe(true);
    const rows = await policyVersion();
    await superuser.end();
    expect(rows[0]?.policy_version).toBe(POLICY_VERSION);
  });
});

describe('Git access', () => {
  it('puts each member who has a Git account in the team for their role', async () => {
    const { admin, adminName, organization } = await createCompany();
    const developer = await addMember(admin, 'developer');
    const techLead = await addMember(admin, 'tech-lead');
    const viewer = await addMember(admin, 'viewer');
    for (const name of [adminName, developer.name, techLead.name]) {
      host.users.add(gitUser(name));
    }

    await admin.post('/api/v1/company/source-access/sync').expect(201);

    expect(host.teamOf(organization)).toEqual({
      [gitUser(adminName)]: 'readers',
      [gitUser(developer.name)]: 'developers',
      [gitUser(techLead.name)]: 'tech-leads',
    });
    // The viewer hasn't signed in to Forgejo yet, so they join once they do.
    const before = await viewer.agent.get('/api/v1/company/source-access').expect(200);
    expect(before.body).toEqual({
      signInUrl: 'http://git.test/user/oauth2/keycloak',
      gitUrl: 'http://git.test',
      hasAccount: false,
      team: 'readers',
    });
    host.users.add(gitUser(viewer.name));
    const after = await viewer.agent.post('/api/v1/company/source-access/sync').expect(201);
    expect(after.body.hasAccount).toBe(true);
    expect(host.teamOf(organization)[gitUser(viewer.name)]).toBe('readers');
  });

  it('follows role changes and removals at once', async () => {
    const { admin, organization } = await createCompany();
    const member = await addMember(admin, 'developer');
    host.users.add(gitUser(member.name));
    await admin.post('/api/v1/company/source-access/sync').expect(201);

    await admin.patch(`/api/v1/company/members/${member.userId}`).send({ role: 'tech-lead' }).expect(204);
    await eventually(() => expect(host.teamOf(organization)[gitUser(member.name)]).toBe('tech-leads'));

    await admin.delete(`/api/v1/company/members/${member.userId}`).expect(204);
    await eventually(() => expect(host.teamOf(organization)[gitUser(member.name)]).toBeUndefined());
  });

  it('removes people added to a team by hand in Forgejo', async () => {
    const { admin, organization } = await createCompany();
    await admin.post('/api/v1/company/source-access/sync').expect(201);
    await host.addTeamMember(organization, 'tech-leads', 'someone-else');

    await admin.post('/api/v1/company/source-access/sync').expect(201);

    expect(host.teamOf(organization)['someone-else']).toBeUndefined();
  });

  it("removes everyone while the company is suspended, and restores them after", async () => {
    const { platformAdmin, admin, adminName, companyId, organization } = await createCompany();
    host.users.add(gitUser(adminName));
    await admin.post('/api/v1/company/source-access/sync').expect(201);
    expect(host.teamOf(organization)[gitUser(adminName)]).toBe('readers');

    await platformAdmin.post(`/api/v1/platform/companies/${companyId}/suspend`).expect(204);
    await eventually(() => expect(host.teamOf(organization)).toEqual({}));

    await platformAdmin.post(`/api/v1/platform/companies/${companyId}/reactivate`).expect(204);
    await eventually(() => expect(host.teamOf(organization)[gitUser(adminName)]).toBe('readers'));
  });

  it('is refused to users without a company', async () => {
    const platformAdmin = await signIn('platform-admin');

    await platformAdmin.get('/api/v1/company/source-access').expect(403);
    await platformAdmin.get('/api/v1/company/repositories').expect(403);
  });
});

describe('company separation', () => {
  it("keeps each company's repositories apart", async () => {
    const first = await createCompany();
    const second = await createCompany();
    const application = await register(first.admin, 'Private');
    await eventually(async () => expect((await repositoryOf(first.admin, application.id))?.status).toBe('ready'));

    await expect(second.admin.get('/api/v1/company/repositories').expect(200)).resolves.toMatchObject({ body: [] });
    await second.admin.post(`/api/v1/company/applications/${application.id}/repository`).expect(404);
    // As Source governance's own role, outside any company's context: nothing shows.
    await asContextRole(database.urlFor('app'), 'dreamdevops_source', null, async (client) => {
      await expect(client.query('SELECT * FROM source.repositories')).resolves.toMatchObject({ rows: [] });
      await expect(client.query('SELECT * FROM source.member_accounts()')).resolves.toMatchObject({ rows: [] });
    });
  });
});

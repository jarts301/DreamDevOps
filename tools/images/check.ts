// Checks that the platform's images work together, on throwaway containers:
//
//   node tools/images/check.ts <api image> <dashboard image> <agent image>
//
// - The API's image fills an empty database, and changes nothing the second time.
// - The API starts in production mode on that database, and says it's ready.
// - The dashboard's image serves its page and files, and passes /api on.
// - The agent's image starts, as far as it can without a cluster.
//
// Keycloak, Forgejo and OpenBao aren't here: the API reaches them only when it needs them.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const POSTGRES_IMAGE = 'postgres:17.11-alpine';
const START_TIMEOUT_MS = 90_000;
const INIT_FOLDER = fileURLToPath(new URL('../../infra/local/postgres', import.meta.url));

const id = `dreamdevops-check-${randomBytes(4).toString('hex')}`;
const containers: string[] = [];

function docker(args: readonly string[], env: Record<string, string> = {}): { code: number | null; output: string } {
  const { status, stdout, stderr, error } = spawnSync('docker', args, { encoding: 'utf8', env: { ...process.env, ...env } });
  if (error !== undefined) {
    throw error;
  }
  return { code: status, output: `${stdout}${stderr}`.trim() };
}

function mustRun(what: string, args: readonly string[], env?: Record<string, string>): string {
  const { code, output } = docker(args, env);
  if (code !== 0) {
    throw new Error(`${what} failed:\n${output}`);
  }
  return output;
}

function expect(what: string, passed: boolean, seen: string): void {
  if (!passed) {
    throw new Error(`Not as expected: ${what}. Seen:\n${seen}`);
  }
  console.log(`ok  ${what}`);
}

/** The options that pass settings by name, so no value shows in a command line. */
const settings = (env: Record<string, string>) => Object.keys(env).flatMap((name) => ['-e', name]);

/** Starts a container the others reach by the name given. */
function start(name: string, image: string, env: Record<string, string>, options: readonly string[] = []): string {
  const container = `${id}-${name}`;
  containers.push(container);
  mustRun(`Starting ${name}`, ['run', '-d', '--name', container, '--network', id, '--network-alias', name, ...settings(env), ...options, image], env);
  return container;
}

async function until(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await ready())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out: ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log(`ok  ${what}`);
}

const healthy = (container: string) => () => {
  const state = mustRun('Reading a container', ['inspect', '-f', '{{.State.Status}} {{.State.Health.Status}}', container]);
  if (state.startsWith('exited')) {
    throw new Error(`${container} stopped.`);
  }
  return state === 'running healthy';
};

async function check(api: string, dashboard: string, agent: string): Promise<void> {
  const password = () => randomBytes(24).toString('hex');
  const passwords = { superuser: password(), owner: password(), app: password(), relay: password(), jobs: password() };
  const databaseUrl = (role: 'owner' | 'app' | 'relay' | 'jobs') => `postgres://dreamdevops_${role}:${passwords[role]}@postgres:5432/dreamdevops`;

  const postgres = start('postgres', POSTGRES_IMAGE, { POSTGRES_PASSWORD: passwords.superuser }, ['-v', `${INIT_FOLDER}:/init:ro`]);
  // Over TCP, because the image first starts a temporary server that only listens on its socket.
  await until('PostgreSQL is ready', () => docker(['exec', postgres, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).code === 0);
  mustRun('Creating the database and its roles', [
    'exec', postgres, 'psql', '--no-psqlrc', '-q', '-U', 'postgres',
    ...(['owner', 'app', 'relay', 'jobs'] as const).flatMap((role) => ['-v', `${role}_password=${passwords[role]}`]),
    '-f', '/init/init-platform-database.sql',
  ]);

  const owner = { OWNER_DATABASE_URL: databaseUrl('owner') };
  const migrate = () => mustRun('Migrating', ['run', '--rm', '--network', id, ...settings(owner), api, 'node', 'apps/api/dist/migrate.js'], owner);
  const first = migrate();
  expect('migrate fills an empty database', /^Applied \d+ migrations/m.test(first), first);
  const second = migrate();
  expect('migrate changes nothing the second time', second === 'Migrations are up to date.', second);

  const apiContainer = start('api', api, {
    API_HOST: '0.0.0.0',
    API_DATABASE_URL: databaseUrl('app'),
    RELAY_DATABASE_URL: databaseUrl('relay'),
    JOBS_DATABASE_URL: databaseUrl('jobs'),
    API_PUBLIC_URL: 'https://dreamdevops.example.com',
    DASHBOARD_URL: 'https://dreamdevops.example.com',
    KEYCLOAK_ISSUER_URL: 'https://keycloak.example.com/realms/dreamdevops',
    KEYCLOAK_CLIENT_ID: 'dreamdevops-dashboard',
    KEYCLOAK_CLIENT_SECRET: password(),
    FORGEJO_URL: 'https://forgejo.example.com',
    FORGEJO_BOT_USERNAME: 'bot',
    FORGEJO_BOT_PASSWORD: password(),
    FORGEJO_ADMIN_USERNAME: 'admin',
    FORGEJO_ADMIN_PASSWORD: password(),
    OPENBAO_URL: 'https://openbao.example.com',
    OPENBAO_TOKEN: password(),
    WEBHOOK_SECRET_KEY: password(),
    SIGNING_KEY_SECRET: password(),
    IMAGE_RUNNER_LABEL: `images-${randomBytes(4).toString('hex')}`,
    BUILD_WORK_DIR: '/tmp/builds',
    SMTP_HOST: 'smtp.example.com',
    SMTP_FROM: 'DreamDevOps <no-reply@example.com>',
  });
  await until('the API is ready on the migrated database, in production mode', healthy(apiContainer));

  const dashboardContainer = start('dashboard', dashboard, { API_URL: 'http://api:4000' }, ['-p', '127.0.0.1::8080']);
  await until('the dashboard is healthy', healthy(dashboardContainer));
  const address = `http://${mustRun('Finding the port', ['port', dashboardContainer, '8080']).split('\n')[0]}`;
  const get = async (path: string) => {
    const response = await fetch(address + path, { signal: AbortSignal.timeout(10_000) });
    return { status: response.status, headers: response.headers, body: await response.text() };
  };

  const page = await get('/');
  expect('the dashboard serves its page', page.status === 200 && page.body.includes('<app-root>'), page.body);
  expect('the page is asked for again each time', page.headers.get('cache-control') === 'no-cache', String(page.headers.get('cache-control')));
  const deep = await get('/applications/1/builds');
  expect("an address inside the application gets the page", deep.status === 200 && deep.body === page.body, `${deep.status}`);
  const script = /src="([^"]+\.js)"/.exec(page.body)?.[1] ?? '';
  const file = await get(`/${script}`);
  expect('its script is served, and kept by browsers', file.status === 200 && (file.headers.get('cache-control') ?? '').includes('immutable'), `${script}: ${file.status}`);
  expect('a missing script is an error, not the page', (await get('/chunk-MISSING.js')).status === 404, 'another status');
  const ready = await get('/api/v1/health/ready');
  expect('the dashboard passes /api on', ready.status === 200 && ready.body === '{"status":"up"}', `${ready.status} ${ready.body}`);
  const me = await get('/api/v1/auth/me');
  expect("the API's own refusals come through", me.status === 401, `${me.status} ${me.body}`);

  // There is no cluster here, so all it can do is start, and stop at the cluster's missing certificate.
  const { output } = docker(['run', '--rm', '--network', id, '-e', 'PLATFORM_URL=http://api:4000', agent]);
  expect('the agent starts, and looks for its cluster', output.includes('starting.') && output.includes('/var/run/secrets/kubernetes.io/serviceaccount/'), output);
}

const [api, dashboard, agent] = process.argv.slice(2);
if (api === undefined || dashboard === undefined || agent === undefined) {
  throw new Error('Usage: node tools/images/check.ts <api image> <dashboard image> <agent image>');
}
try {
  // A small range of its own, because Docker runs out of the ones it gives by itself on a
  // machine that keeps many networks, as one that hosts applications for DreamDevOps does.
  mustRun('Creating the network', ['network', 'create', '--subnet', `10.214.${randomInt(256)}.0/24`, id]);
  await check(api, dashboard, agent);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  for (const container of containers) {
    console.error(`--- ${container}\n${docker(['logs', '--tail', '40', container]).output}`);
  }
  process.exitCode = 1;
} finally {
  if (containers.length > 0) {
    docker(['rm', '-f', '-v', ...containers]);
  }
  docker(['network', 'rm', id]);
}

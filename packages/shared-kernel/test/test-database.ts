import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrateSharedKernel } from '../src/postgres/migrate.ts';

const BOOTSTRAP_SQL = fileURLToPath(new URL('../../../infra/local/postgres/init-platform-database.sql', import.meta.url));

/**
 * Waits, for up to 10 seconds, until the database has no connections left. A pool's end() returns
 * before its connections have closed, and one still open when the database stops is an error
 * nobody listens for, which fails the test run.
 */
const NO_CONNECTIONS_LEFT = `DO $$ BEGIN
  FOR attempt IN 1..200 LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = 'dreamdevops');
    PERFORM pg_sleep(0.05);
  END LOOP;
END $$`;

export interface TestDatabase {
  readonly container: StartedPostgreSqlContainer;
  urlFor(role: 'owner' | 'app' | 'relay' | 'jobs'): string;
  stop(): Promise<void>;
}

/** Starts a disposable PostgreSQL, set up by the same script and migrations as the local stack. */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:17.11-alpine')
    .withCopyFilesToContainer([{ source: BOOTSTRAP_SQL, target: '/tmp/init-platform-database.sql' }])
    .start();

  const bootstrap = await container.exec([
    'psql',
    '-U',
    container.getUsername(),
    '-d',
    'postgres',
    '-v',
    'owner_password=fake-dummy-owner-password',
    '-v',
    'app_password=fake-dummy-app-password',
    '-v',
    'relay_password=fake-dummy-relay-password',
    '-v',
    'jobs_password=fake-dummy-jobs-password',
    '-f',
    '/tmp/init-platform-database.sql',
  ]);
  if (bootstrap.exitCode !== 0) {
    throw new Error(`Database setup failed: ${bootstrap.output}`);
  }

  const urlFor: TestDatabase['urlFor'] = (role) =>
    `postgres://dreamdevops_${role}:fake-dummy-${role}-password@${container.getHost()}:${container.getPort()}/dreamdevops`;

  await migrateSharedKernel(urlFor('owner'));

  return {
    container,
    urlFor,
    stop: async () => {
      await container.exec(['psql', '-U', container.getUsername(), '-d', 'postgres', '-c', NO_CONNECTIONS_LEFT]);
      await container.stop();
    },
  };
}

import { PgBoss } from 'pg-boss';

/**
 * Looks for jobs whose time is up now, as pg-boss does on its own once a minute, so tests
 * needn't wait for it. Jobs that ran out of time are failed, and wait to be tried again.
 */
export async function expireJobsNow(connectionString: string): Promise<void> {
  const boss = new PgBoss({ connectionString, schema: 'pgboss', supervise: false, schedule: false, migrate: false, monitorIntervalSeconds: 1 });
  boss.on('error', (error) => console.error(error));
  await boss.start();
  try {
    await boss.supervise();
  } finally {
    await boss.stop();
  }
}

import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AlertTriggered } from '@dreamdevops/contracts/alerts/events';
import type { CompanyDirectory } from '@dreamdevops/contracts/tenancy/services';
import { type CompanyId, type DomainEvent, parseCompanyId, runWithCompany } from '@dreamdevops/shared-kernel';
import { appendToOutbox, TenantDatabase } from '@dreamdevops/shared-kernel/postgres';
import pg from 'pg';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AuditLog } from '../../src/audit/application/audit-log.ts';
import { postgresAuditStore } from '../../src/audit/infrastructure/postgres-audit-store.ts';
import { expireJobsNow } from '../../../../packages/shared-kernel/test/expire-jobs.ts';
import { eventually } from '../support/integration.ts';
import { startTestDatabase, type TestDatabase } from '../test-database.ts';

/**
 * Kills a process that delivers events, at the two points where a crash could repeat one,
 * and starts another. Everything it touches is real: PostgreSQL, the relay, pg-boss, the audit
 * log and a mail server. It says where duplicates come from, which handlers must cope with.
 */

const WORKER = fileURLToPath(new URL('../support/crash-worker.ts', import.meta.url));
const BATCH = 3;
/** How long a failed job waits before its next try, by default. */
const RETRY_DELAY_SECONDS = 30;

let database: TestDatabase;
let mailpit: StartedTestContainer;
let superuser: pg.Pool;
let appPool: pg.Pool;
const running = new Set<ChildProcess>();

/** Starts a process, and collects what it says. */
const startWorker = (crashAt: 'before-mark' | 'before-completion' | 'never') => {
  const child = spawn(process.execPath, ['--conditions=@dreamdevops/source', WORKER], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      CRASH_AT: crashAt,
      AUDIT_BATCH: String(BATCH),
      APP_URL: database.urlFor('app'),
      RELAY_URL: database.urlFor('relay'),
      JOBS_URL: database.urlFor('jobs'),
      SMTP_HOST: mailpit.getHost(),
      SMTP_PORT: String(mailpit.getMappedPort(1025)),
    },
  });
  running.add(child);
  const lines: string[] = [];
  createInterface({ input: child.stdout }).on('line', (line) => lines.push(line));
  return {
    lines,
    said: (prefix: string) => lines.filter((line) => line.startsWith(prefix)),
    /** Ends it at once, with no chance to clean up, as `docker kill` does. */
    kill: () =>
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill('SIGKILL');
        running.delete(child);
      }),
  };
};

const newCompany = async (): Promise<CompanyId> => {
  const id = parseCompanyId(randomUUID());
  await superuser.query("INSERT INTO tenancy.companies (id, name, slug, status) VALUES ($1, $2, $3, 'active')", [
    id,
    `Crash ${id.slice(0, 8)}`,
    `crash-${id.slice(0, 8)}`,
  ]);
  return id;
};

/** Saves alert events in the outbox, as a transaction that changed something would. */
const saveEvents = async (companyId: CompanyId): Promise<DomainEvent[]> => {
  const events = Array.from({ length: BATCH }, (_, index) =>
    AlertTriggered.create({
      companyId,
      actorId: null,
      payload: {
        alertId: randomUUID(),
        incidentId: randomUUID(),
        name: `Alert ${index}`,
        environmentId: randomUUID(),
        environmentName: 'Live',
        applicationId: randomUUID(),
        applicationName: 'Billing API',
        production: true,
        metric: 'cpu',
        comparator: 'above',
        threshold: 80,
        forMinutes: 5,
        condition: 'CPU above 80%',
        measured: 90,
        value: '90%',
        firingSince: new Date().toISOString(),
      },
    }),
  );
  await runWithCompany(companyId, () => new TenantDatabase(appPool).transaction((tx) => appendToOutbox(tx, events)));
  return events;
};

const unmarked = async () => Number((await superuser.query('SELECT count(*) FROM kernel.outbox WHERE published_at IS NULL')).rows[0].count);
const jobStates = async (queue: string) =>
  (await superuser.query<{ state: string }>('SELECT state FROM pgboss.job WHERE name = $1 ORDER BY created_on', [queue])).rows.map((row) => row.state);
const verifyHistory = (companyId: CompanyId) =>
  runWithCompany(companyId, () => new AuditLog(postgresAuditStore(new TenantDatabase(appPool)), {} as CompanyDirectory).verify());
const emails = async () => {
  const response = await fetch(`http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}/api/v1/messages`);
  return ((await response.json()) as { messages: { Subject: string }[] }).messages.map((message) => message.Subject).sort();
};

beforeAll(async () => {
  [database, mailpit] = await Promise.all([
    startTestDatabase(),
    new GenericContainer('axllent/mailpit:v1.33.0').withExposedPorts(1025, 8025).withWaitStrategy(Wait.forHttp('/readyz', 8025)).start(),
  ]);
  superuser = new pg.Pool({ connectionString: database.superuserUrl() });
  appPool = new pg.Pool({ connectionString: database.urlFor('app') });
}, 180_000);

afterEach(async () => {
  for (const child of running) {
    child.kill('SIGKILL');
  }
  running.clear();
  await superuser?.query('DELETE FROM pgboss.job');
  await fetch(`http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}/api/v1/messages`, { method: 'DELETE' });
});

afterAll(async () => {
  await superuser?.end();
  await appPool?.end();
  await Promise.all([database?.stop(), mailpit?.stop()]);
});

describe('a process killed while it delivers events', () => {
  it('after the relay sent them and before it marked them, sends them again, and job IDs keep them from the handlers', async () => {
    const companyId = await newCompany();
    const events = await saveEvents(companyId);
    const first = startWorker('before-mark');
    await eventually(() => expect(first.said('stopped relay')).toHaveLength(1));
    // The handlers don't wait for the mark: they've all run by the time of the crash.
    await eventually(() => expect(first.said('audit')).toHaveLength(BATCH));
    await eventually(async () => expect(await jobStates('events.audit.all')).toEqual(Array(BATCH).fill('completed')));
    await first.kill();
    expect(await unmarked()).toBe(BATCH);

    const second = startWorker('never');
    await eventually(async () => expect(await unmarked()).toBe(0));
    // Long enough for several polls of the queue.
    await new Promise((resolve) => setTimeout(resolve, 2_000));

    expect(second.said('published').sort()).toEqual(events.map((event) => `published ${event.eventId}`).sort());
    expect(second.said('audit')).toEqual([]);
    expect(second.said('email')).toEqual([]);
    expect(await verifyHistory(companyId)).toMatchObject({ valid: true });
  });

  it('after the handlers did their work and before the job queue knew, runs the whole batch again', async () => {
    const companyId = await newCompany();
    await saveEvents(companyId);
    const first = startWorker('before-completion');
    await eventually(() => expect(first.said('stopped')).toHaveLength(2));
    expect(first.said('audit')).toHaveLength(BATCH);
    const [emailed] = first.said('email');
    await first.kill();
    // Handled, and yet the job queue has every one of the batch as still running.
    expect(await jobStates('events.audit.all')).toEqual(Array(BATCH).fill('active'));

    // The 15 minutes a job may run pass, the job queue notices, and so does the wait for the next try.
    await superuser.query("UPDATE pgboss.job SET started_on = started_on - interval '15 minutes' WHERE state = 'active'");
    await expireJobsNow(database.urlFor('jobs'));
    expect(await jobStates('events.audit.all')).toEqual(Array(BATCH).fill('retry'));
    await superuser.query(`UPDATE pgboss.job SET start_after = start_after - interval '${RETRY_DELAY_SECONDS} seconds' WHERE state = 'retry'`);
    const second = startWorker('never');
    await eventually(() => expect(second.said('audit')).toHaveLength(BATCH));
    await eventually(() => expect(second.said('email')).toContain(emailed));

    // The audit log is safe to repeat, and an email, once accepted, is not.
    expect(await verifyHistory(companyId)).toMatchObject({ valid: true });
    const { rows } = await superuser.query('SELECT 1 FROM audit.entries WHERE company_id = $1', [companyId]);
    expect(rows).toHaveLength(BATCH);
    const subjects = await emails();
    expect(subjects.length).toBeGreaterThan(new Set(subjects).size);
  });

  it('once a job ID is forgotten, a week after its job, lets the same event through again', async () => {
    const companyId = await newCompany();
    const [event] = await saveEvents(companyId);
    const worker = startWorker('never');
    await eventually(() => expect(worker.said('audit')).toHaveLength(BATCH));
    await eventually(async () => expect(await jobStates('events.audit.all')).toEqual(Array(BATCH).fill('completed')));
    const { rows } = await superuser.query('SELECT DISTINCT deletion_seconds FROM pgboss.queue WHERE name = $1', ['events.audit.all']);
    expect(rows).toEqual([{ deletion_seconds: 7 * 24 * 60 * 60 }]);

    const again = () => superuser.query('UPDATE kernel.outbox SET published_at = NULL WHERE event_id = $1', [event!.eventId]);
    await again();
    await eventually(() => expect(worker.said(`published ${event!.eventId}`)).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(worker.said(`audit ${event!.eventId}`)).toHaveLength(1);

    // What pg-boss's own clean-up does a week later.
    await superuser.query('DELETE FROM pgboss.job WHERE id = $1', [event!.eventId]);
    await again();
    await eventually(() => expect(worker.said(`audit ${event!.eventId}`)).toHaveLength(2));
    expect(await verifyHistory(companyId)).toMatchObject({ valid: true });
  });
});

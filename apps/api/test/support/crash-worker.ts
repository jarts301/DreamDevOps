import { AlertTriggered } from '@dreamdevops/contracts/alerts/events';
import type { CompanyDirectory } from '@dreamdevops/contracts/tenancy/services';
import { EventBus, type EventPublisher } from '@dreamdevops/shared-kernel';
import { OutboxRelay, PgBossJobQueue, TenantDatabase } from '@dreamdevops/shared-kernel/postgres';
import pg from 'pg';
import { AuditLog } from '../../src/audit/application/audit-log.ts';
import { postgresAuditStore } from '../../src/audit/infrastructure/postgres-audit-store.ts';
import { SmtpMailer } from '../../src/notifications/infrastructure/smtp-mailer.ts';

/**
 * A process for crash-replay.integration.test.ts to kill. It runs the real relay, job queue,
 * audit log and mailer, says what it does on its output, one line each, and stops for good
 * at the point CRASH_AT names, so the test kills it exactly there:
 *
 * - "before-mark": the relay has sent a batch's events to the job queue, and hasn't marked them.
 * - "before-completion": the handlers have done their work, and the job queue doesn't know yet.
 * - "never": it runs as usual.
 */
const { CRASH_AT, AUDIT_BATCH, APP_URL, RELAY_URL, JOBS_URL, SMTP_HOST, SMTP_PORT } = process.env as Record<string, string>;
const say = (line: string) => console.log(line);
const stopForGood = async (line: string): Promise<never> => {
  say(line);
  return new Promise<never>(() => {});
};

const queue = await PgBossJobQueue.start({ connectionString: JOBS_URL!, pollingIntervalSeconds: 0.5 });
const bus = new EventBus(queue);
const audit = new AuditLog(postgresAuditStore(new TenantDatabase(new pg.Pool({ connectionString: APP_URL! }))), {} as CompanyDirectory);
const mailer = new SmtpMailer({
  host: SMTP_HOST!,
  port: Number(SMTP_PORT),
  from: 'DreamDevOps <no-reply@example.com>',
  security: 'none',
  username: null,
  password: null,
});

let recorded = 0;
await bus.subscribeToAll('audit', async (event) => {
  await audit.record(event);
  recorded += 1;
  say(`audit ${event.eventId}`);
  if (CRASH_AT === 'before-completion' && recorded === Number(AUDIT_BATCH)) {
    await stopForGood('stopped audit');
  }
});
await bus.subscribe(AlertTriggered, 'crash-email', async (event) => {
  await mailer.send({ to: 'on-call@example.com', subject: `[Firing] ${event.payload.name}`, text: event.eventId });
  say(`email ${event.eventId}`);
  if (CRASH_AT === 'before-completion') {
    await stopForGood('stopped email');
  }
});

let published = 0;
const publisher: EventPublisher = {
  publish: async (event) => {
    await bus.publish(event);
    published += 1;
    say(`published ${event.eventId}`);
    if (CRASH_AT === 'before-mark' && published === Number(AUDIT_BATCH)) {
      await stopForGood('stopped relay');
    }
  },
};
new OutboxRelay(new pg.Pool({ connectionString: RELAY_URL! }), publisher, { pollIntervalMs: 100 }).start();
say('ready');

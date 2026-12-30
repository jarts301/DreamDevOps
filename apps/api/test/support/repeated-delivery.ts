import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { EventBus, type DomainEvent, type Job, type JobHandler, type WorkOptions } from '@dreamdevops/shared-kernel';
import { OutboxRelay } from '@dreamdevops/shared-kernel/postgres';
import { InMemoryJobQueue } from '@dreamdevops/shared-kernel/testing';
import pg from 'pg';
import type { BackgroundSubscriber } from '../../src/background/background-subscriber.ts';

/** Queues of events, which are the ones delivered twice. Others, such as sweeps, run as usual. */
const EVENT_QUEUE = /^events\./;

/** Something a repeated delivery did that the first one hadn't. */
export interface Repeat {
  readonly queue: string;
  readonly eventType: string;
  /** What changed, such as "deployments.deployments" or "git.environments", with before and after. */
  readonly changes: readonly string[];
  /** Calls made to other tools, whether or not they changed anything. */
  readonly calls: readonly string[];
}

interface Delivery {
  readonly queue: string;
  readonly job: Job;
  readonly handler: JobHandler;
}

/**
 * Background work for tests that repeat events. Events go through the real outbox and relay to
 * every real handler, one job at a time, and only when a test calls settle, so what a repeat
 * changed can be seen exactly: the database and the fakes are compared before and after it.
 *
 * Each event is delivered to each handler twice in a row, as when a worker dies after its
 * work and before reporting it. replayAll then delivers everything once more, in the original
 * order, as when that job is only given out again after newer events have been handled.
 */
export class RepeatedDelivery implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly repeats: Repeat[] = [];
  /** Handlers that threw, on a first or a repeated delivery. */
  readonly failures: string[] = [];
  readonly #subscribers: readonly BackgroundSubscriber[];
  readonly #relayPool: pg.Pool;
  readonly #reader: pg.Pool;
  readonly #outside: () => Readonly<Record<string, unknown>>;
  readonly #calls: string[];
  readonly #queues = new Set<string>();
  readonly #deliveries: Delivery[] = [];
  readonly #queue: InMemoryJobQueue;
  #relay: OutboxRelay | undefined;
  #tables: string[] = [];

  constructor(options: {
    readonly subscribers: readonly BackgroundSubscriber[];
    readonly relayUrl: string;
    /** Reads every context's tables, whichever company they belong to. */
    readonly superuserUrl: string;
    /** What the other tools hold now, by name. */
    readonly outside: () => Readonly<Record<string, unknown>>;
    /** Filled by the other tools' fakes with each call they get. */
    readonly calls: string[];
  }) {
    this.#subscribers = options.subscribers;
    this.#relayPool = new pg.Pool({ connectionString: options.relayUrl, max: 1 });
    this.#reader = new pg.Pool({ connectionString: options.superuserUrl, max: 1 });
    this.#outside = options.outside;
    this.#calls = options.calls;
    this.#queue = new RepeatingQueue(this, (failure) => this.failures.push(failure));
  }

  async onApplicationBootstrap(): Promise<void> {
    const { rows } = await this.#reader.query<{ name: string }>(
      `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'pgboss', 'public') ORDER BY 1`,
    );
    this.#tables = rows.map((row) => row.name);
    const bus = new EventBus(this.#queue);
    for (const subscriber of this.#subscribers) {
      await subscriber.subscribe({ bus, queue: this.#queue });
    }
    this.#relay = new OutboxRelay(this.#relayPool, bus);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#relayPool.end();
    await this.#reader.end();
  }

  /** Delivers everything saved so far, and whatever that leads to. */
  async settle(): Promise<void> {
    let published: number;
    do {
      published = await this.#relay!.publishBatch();
      await this.#queue.drain();
    } while (published > 0);
  }

  /** Delivers every event handled so far once more, in the order they were first handled. */
  async replayAll(): Promise<Repeat[]> {
    const late: Repeat[] = [];
    for (const delivery of this.#deliveries.slice()) {
      late.push(await this.#repeat(delivery));
      await this.#queue.drain();
    }
    return late;
  }

  /** Each queue of events, and how many events it was given. */
  handled(): ReadonlyMap<string, number> {
    const counts = new Map([...this.#queues].map((queue) => [queue, 0]));
    for (const { queue } of this.#deliveries) {
      counts.set(queue, counts.get(queue)! + 1);
    }
    return counts;
  }

  /** Wraps an event handler so each delivery is made twice. */
  twice(queue: string, handler: JobHandler): JobHandler {
    if (!EVENT_QUEUE.test(queue)) {
      return handler;
    }
    this.#queues.add(queue);
    return async (job, attempt) => {
      await handler(job, attempt);
      const delivery = { queue, job, handler };
      this.#deliveries.push(delivery);
      this.repeats.push(await this.#repeat(delivery));
    };
  }

  async #repeat({ queue, job, handler }: Delivery): Promise<Repeat> {
    const before = await this.#snapshot();
    const calls = this.#calls.length;
    const { eventType } = job.data as DomainEvent;
    const changes: string[] = [];
    try {
      await handler(job, { last: true });
    } catch (error) {
      changes.push(`it threw: ${String(error)}`);
    }
    const after = await this.#snapshot();
    for (const [name, value] of after) {
      const was = before.get(name) ?? [];
      const added = value.filter((row) => !was.includes(row));
      const removed = was.filter((row) => !value.includes(row));
      if (added.length > 0 || removed.length > 0) {
        changes.push(`${name}: ${describeChange(removed, added)}`);
      }
    }
    return { queue, eventType, changes, calls: this.#calls.slice(calls) };
  }

  /**
   * Every row of every table, and everything the other tools hold. When a row was last touched
   * says nothing about what it holds, and the relay marks events as published on its own.
   */
  async #snapshot(): Promise<Map<string, string[]>> {
    const { rows } = await this.#reader.query<{ name: string; row: string }>(
      this.#tables.map((table) => `SELECT '${table}' AS name, (to_jsonb(t) - 'updated_at' - 'published_at')::text AS row FROM ${table} t`).join(' UNION ALL '),
    );
    const snapshot = new Map<string, string[]>(this.#tables.map((table) => [table, []]));
    for (const { name, row } of rows) {
      snapshot.get(name)!.push(row);
    }
    for (const [name, value] of Object.entries(this.#outside())) {
      snapshot.set(name, entriesOf(value));
    }
    return snapshot;
  }
}

/** The in-memory queue, whose event handlers get each job twice. */
class RepeatingQueue extends InMemoryJobQueue {
  readonly #delivery: RepeatedDelivery;

  constructor(delivery: RepeatedDelivery, onFailure: (failure: string) => void) {
    super({ onJobFailed: ({ queue, error }) => onFailure(`${queue}: ${String(error)}`) });
    this.#delivery = delivery;
  }

  override work(queue: string, handler: JobHandler, options?: WorkOptions): Promise<void> {
    return super.work(queue, this.#delivery.twice(queue, handler), options);
  }
}

/** Notes every call to another tool's fake, by name, so repeats that change nothing are seen too. */
export function noting<T extends object>(target: T, name: string, calls: string[]): T {
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property, object);
      if (typeof value !== 'function') {
        return value;
      }
      return (...parameters: unknown[]) => {
        calls.push(`${name}.${String(property)}`);
        return (value as (...parameters: unknown[]) => unknown).apply(object, parameters);
      };
    },
    set: (object, property, value) => Reflect.set(object, property, value, object),
  });
}

/** What changed, down to the fields when one entry became another, and shortened to stay readable. */
function describeChange(removed: readonly string[], added: readonly string[]): string {
  const short = (value: string | undefined) => (value === undefined ? '(nothing)' : value.length > 160 ? `${value.slice(0, 160)}...` : value);
  if (removed.length !== 1 || added.length !== 1) {
    return [...removed.map((row) => `lost ${short(row)}`), ...added.map((row) => `gained ${short(row)}`)].join('; ');
  }
  const [was, is] = [fieldsOf(removed[0]!), fieldsOf(added[0]!)];
  return [...new Set([...was.keys(), ...is.keys()])]
    .filter((path) => was.get(path) !== is.get(path))
    .map((path) => `${path} ${short(was.get(path))} became ${short(is.get(path))}`)
    .join('; ');
}

/** Every value in an entry, by its path. */
function fieldsOf(entry: string): Map<string, string> {
  const fields = new Map<string, string>();
  const visit = (value: unknown, path: string) => {
    if (typeof value === 'object' && value !== null) {
      Object.entries(value).forEach(([key, inner]) => visit(inner, path === '' ? key : `${path} > ${key}`));
    } else {
      fields.set(path, String(value));
    }
  };
  // An entry of a fake starts with its key and "=", and a row of a table is only its values.
  visit(JSON.parse(entry.slice(entry.startsWith('{') ? 0 : entry.indexOf('=') + 1)), '');
  return fields;
}

/** One line per entry, so a difference names just the entries that changed. */
function entriesOf(value: unknown): string[] {
  if (value instanceof Map) {
    return [...value].map(([key, entry]) => `${String(key)}=${text(entry)}`);
  }
  return Array.isArray(value) ? value.map((entry, index) => `${index}=${text(entry)}`) : [text(value)];
}

function text(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry instanceof Map ? Object.fromEntries(entry) : entry instanceof Set ? [...entry] : entry,
  );
}

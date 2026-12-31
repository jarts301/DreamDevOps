import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openPool } from '../src/postgres/index.ts';
import { startTestDatabase, type TestDatabase } from './test-database.ts';

/** An error nobody listens for fails the whole test run, so these also show that none is left. */
describe('a pool whose connections are lost', () => {
  let database: TestDatabase;
  let pool: pg.Pool;
  const onError = vi.fn<(error: Error) => void>();

  /** Closes a connection from the database's side, as a restart does. */
  const terminate = async (pid: number) => {
    const { exitCode, output } = await database.container.exec([
      'psql', '-U', database.container.getUsername(), '-d', 'postgres', '-c', `SELECT pg_terminate_backend(${pid})`,
    ]);
    expect(exitCode, output).toBe(0);
  };
  const pidOf = async (client: Pick<pg.PoolClient, 'query'>) =>
    (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;

  beforeAll(async () => {
    database = await startTestDatabase();
    pool = openPool({ connectionString: database.urlFor('app'), max: 1 }, onError);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await database?.stop();
  });

  it('reports one lost while idle, and opens another', async () => {
    const lost = await pidOf(pool);
    await terminate(lost);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    expect(await pidOf(pool)).not.toBe(lost);
  });

  it('fails the next query of one lost while in use, and opens another', async () => {
    const client = await pool.connect();
    const lost = await pidOf(client);
    const ended = new Promise((resolve) => client.once('end', resolve));
    await terminate(lost);
    await ended;

    await expect(client.query('SELECT 1')).rejects.toThrow();
    client.release();
    expect(await pidOf(pool)).not.toBe(lost);
  });
});

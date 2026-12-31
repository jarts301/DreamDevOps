import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { openPool } from '../src/postgres/index.ts';

/** An emitter throws an error nobody listens for, which is how one stops the process. */
describe('a pool of database connections', () => {
  it('reports an error of an idle connection, instead of throwing it', async () => {
    const onError = vi.fn<(error: Error) => void>();
    const pool = openPool({}, onError);
    const lost = new Error('terminating connection due to administrator command');

    pool.emit('error', lost, new EventEmitter());

    expect(onError.mock.calls[0]?.[0]).toBe(lost);
    await pool.end();
  });

  it('leaves an error of a connection in use to whoever uses it, whose next query fails', async () => {
    const onError = vi.fn<(error: Error) => void>();
    const pool = openPool({}, onError);
    const connection = new EventEmitter();

    pool.emit('connect', connection);

    expect(() => connection.emit('error', new Error('lost'))).not.toThrow();
    expect(onError).not.toHaveBeenCalled();
    await pool.end();
  });
});

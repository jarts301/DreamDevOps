import pg from 'pg';

/**
 * Opens a pool whose lost connections, such as when PostgreSQL restarts, are reported instead
 * of stopping the process, which is what Node does with an error nobody listens for. The pool
 * replaces a lost connection the next time one is needed.
 */
export function openPool(config: pg.PoolConfig, onError: (error: Error) => void): pg.Pool {
  const pool = new pg.Pool(config);
  pool.on('error', onError);
  // The pool stops listening to a connection while it's in use. Whoever uses it sees their next
  // query fail, so there's nothing to report here.
  pool.on('connect', (client) => client.on('error', () => {}));
  return pool;
}

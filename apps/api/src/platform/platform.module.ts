import { type DynamicModule, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { describeError } from '@dreamdevops/shared-kernel';
import { openPool, TenantDatabase } from '@dreamdevops/shared-kernel/postgres';
import type pg from 'pg';
import { APP_CONFIG, DATABASE_POOL } from '../tokens.ts';
import { type ModuleSettings, withOverrides } from './module-settings.ts';

/** How long a request waits for a free database connection before it fails. */
const DATABASE_CONNECT_TIMEOUT_MS = 10_000;

/**
 * What every module shares: the settings and the database. It's global, so modules use
 * it without importing it, and Nest shuts it down last, after every module that uses
 * the database has stopped.
 */
@Module({})
export class PlatformModule implements OnApplicationShutdown {
  readonly #pool: pg.Pool;

  constructor(@Inject(DATABASE_POOL) pool: pg.Pool) {
    this.#pool = pool;
  }

  static register({ config, overrides }: ModuleSettings): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      providers: withOverrides(
        [
          { provide: APP_CONFIG, useValue: config },
          {
            provide: DATABASE_POOL,
            useFactory: () =>
              openPool(
                {
                  connectionString: config.databaseUrl,
                  max: config.databasePoolSize,
                  // A request that can't get a connection in time fails, rather than waiting forever.
                  connectionTimeoutMillis: DATABASE_CONNECT_TIMEOUT_MS,
                },
                (error) => new Logger(PlatformModule.name).warn(`Lost a database connection: ${describeError(error)}`),
              ),
          },
          { provide: TenantDatabase, useFactory: (pool: pg.Pool) => new TenantDatabase(pool), inject: [DATABASE_POOL] },
        ],
        overrides,
      ),
      exports: [APP_CONFIG, DATABASE_POOL, TenantDatabase],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#pool.end();
  }
}

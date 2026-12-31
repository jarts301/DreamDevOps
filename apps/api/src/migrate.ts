// Brings a database up to this version: node apps/api/dist/migrate.js, in the API's image.
//
// It runs apart from the API, so no API process holds the owner's password, and from the same
// image, so the migrations always match the code. Run it before starting a new version. The
// database and its roles must exist: infra/local/postgres/init-platform-database.sql makes them.
import { migrateSharedKernel } from '@dreamdevops/shared-kernel/postgres';
import { migrateApi } from './database/migrate.ts';

const connectionString = process.env.OWNER_DATABASE_URL;
if (!connectionString) {
  throw new Error('OWNER_DATABASE_URL must be set, to a connection as the dreamdevops_owner role.');
}

// The kernel's tables first, as in npm run db:migrate: the API's migrations use them.
const applied = [...(await migrateSharedKernel(connectionString)), ...(await migrateApi(connectionString))];
console.log(applied.length === 0 ? 'Migrations are up to date.' : `Applied ${applied.length} migrations: ${applied.join(', ')}`);

import { buildApp } from './app.ts';
import { config } from './config.ts';
import { asSystem, pool } from './db.ts';
import { migrate } from './migrate.ts';

if (config.runMigrations) await migrate();
const app = await buildApp({ logger: true });
await app.listen({ port: config.port, host: config.host });

const [{ is_new: isNew }] = await asSystem(async (db) => (await db.query('SELECT NOT EXISTS (SELECT 1 FROM account) AS is_new')).rows);
if (isNew && !config.allowSignup) console.log(`\n  Your setup code is: ${config.setupCode}\n  Enter it on the first page to create the administrator.\n`);
const [{ rolsuper }] = (await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user')).rows;
if (rolsuper) app.log.warn('Connected to PostgreSQL as a superuser. See "Limit the database sign-in" in the README before going online.');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}

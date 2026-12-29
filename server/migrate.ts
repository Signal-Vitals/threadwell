import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { config } from './config.ts';
import { asOwner, pool, type Db } from './db.ts';

const dir = new URL('./migrations/', import.meta.url);

export async function migrate() {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await asOwner(async (db) => {
    // Stops two servers starting together from running the same migration.
    await db.query('SELECT pg_advisory_xact_lock(727274)');
    await db.query('CREATE TABLE IF NOT EXISTS migration (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await db.query('SELECT name FROM migration')).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await db.query(await readFile(new URL(file, dir), 'utf8'));
      await db.query('INSERT INTO migration (name) VALUES ($1)', [file]);
      console.log(`Applied ${file}`);
    }
    if (config.appDbPassword) await saveAppSignIn(db, config.appDbUser, config.appDbPassword);
  });
}

/** The web server's own database sign-in. It owns nothing, and can only become the two limited roles. */
async function saveAppSignIn(db: Db, user: string, password: string) {
  const name = pg.escapeIdentifier(user);
  const { rows: [me] } = await db.query('SELECT current_user = $1 AS same', [user]);
  if (me.same) throw new Error('APP_DB_USER must not be the database owner.');
  if (!(await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user])).rowCount) await db.query(`CREATE ROLE ${name}`);
  await db.query(`ALTER ROLE ${name} LOGIN NOINHERIT NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40 PASSWORD ${pg.escapeLiteral(password)}`);
  await db.query(`GRANT crm_app, crm_auth TO ${name}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await migrate();
  await pool.end();
}

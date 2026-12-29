import pg from 'pg';
import { config } from './config.ts';

// Return DATE columns as plain YYYY-MM-DD text. Parsing them to Date shifts the day by time zone.
pg.types.setTypeParser(1082, (value) => value);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl, max: 10,
  // Fail with a clear message instead of leaving people waiting when every connection is busy.
  connectionTimeoutMillis: 10_000, idle_in_transaction_session_timeout: 60_000,
});
// Without this, PostgreSQL restarting would crash the server.
pool.on('error', (error) => console.error('Lost a database connection:', error.message));
export type Db = pg.PoolClient;

async function transaction<T>(setup: (db: Db) => Promise<unknown>, work: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let broken: Error | undefined;
  try {
    await db.query('BEGIN');
    await setup(db);
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch((e: Error) => { broken = e; });
    throw error;
  } finally {
    db.release(broken);
  }
}

/** Runs with whatever rights the database sign-in has. Only for migrations. */
export const asOwner = <T>(work: (db: Db) => Promise<T>) => transaction(async () => {}, work);

/** Runs with access to sign-ins and sessions across accounts, but to no records. For signing in and first-time setup. */
export const asSystem = <T>(work: (db: Db) => Promise<T>) => transaction((db) => limit(db, 'crm_auth'), work);

const limit = async (db: Db, role: 'crm_app' | 'crm_auth') => {
  await db.query(`SET LOCAL ROLE ${role}`);
  await db.query(`SET LOCAL statement_timeout = '30s'`);
};

/** Runs with access to one account only. The database enforces it, not just this code. */
export const asAccount = <T>(accountId: string, work: (db: Db) => Promise<T>) =>
  transaction(async (db) => {
    await db.query(`SELECT set_config('app.account_id', $1, true)`, [accountId]);
    await limit(db, 'crm_app');
  }, work);

export const isUniqueViolation = (error: unknown) => (error as { code?: string })?.code === '23505';

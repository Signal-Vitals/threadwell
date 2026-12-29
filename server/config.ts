import { randomBytes } from 'node:crypto';

const { env } = process;

export const config = {
  /** Without DATABASE_URL, the standard PGHOST, PGUSER, PGPASSWORD and PGDATABASE variables are used. */
  databaseUrl: env.DATABASE_URL ?? (env.PGHOST ? undefined : 'postgres://localhost/commonbook'),
  /** Docker runs migrations separately, so that the web server never holds the database owner's password. */
  runMigrations: env.RUN_MIGRATIONS !== 'false',
  /** When set, migrating also creates this limited sign-in for the web server to use. */
  appDbUser: env.APP_DB_USER ?? 'commonbook_app',
  appDbPassword: env.APP_DB_PASSWORD,
  port: Number(env.PORT ?? 3000),
  host: env.HOST ?? '127.0.0.1',
  /** Set when the app is served over HTTPS, so browsers never send the cookie in the clear. */
  secureCookies: env.SECURE_COOKIES === 'true',
  /** Off by default: whoever has the setup code creates the only account. */
  allowSignup: env.ALLOW_SIGNUP === 'true',
  /** Proves that the first visitor runs the server. Printed in the server's log until the first account exists. */
  setupCode: env.SETUP_CODE || randomBytes(9).toString('base64url'),
  /**
   * How many reverse proxies sit in front of the app. Only addresses added by those are believed:
   * anything further left in X-Forwarded-For was written by the visitor.
   */
  trustProxy: env.TRUST_PROXY === 'true' ? 1 : /^[1-9]$/.test(env.TRUST_PROXY ?? '') ? Number(env.TRUST_PROXY) : 0,
  sessionDays: 14,
};

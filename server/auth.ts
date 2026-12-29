import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';
import { asAccount, asSystem, isUniqueViolation, type Db } from './db.ts';
import { createDefaults } from './defaults.ts';
import { badRequest, conflict, forbidden, HttpError } from './errors.ts';
import { Limiter, tooMany, visitorKey } from './limits.ts';
import { checkPassword, decoyHash, hashPassword, hashToken, isCommonPassword, newToken } from './passwords.ts';
import type { Context } from './permissions.ts';
import { cleanCode, findStep, isSecret, newRecoveryCodes, newSecret } from './totp.ts';

// Browsers only accept a __Host- cookie over HTTPS and from this exact address, so a sibling site cannot plant one.
const cookieName = config.secureCookies ? '__Host-threadwell_session' : 'threadwell_session';

export function readNewUser(body: any) {
  const email = String(body?.email ?? '').trim().toLowerCase();
  const name = String(body?.name ?? '').trim();
  const password = String(body?.password ?? '');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Enter a valid email address.');
  if (!name || name.length > 100) throw badRequest('Enter a name of up to 100 characters.');
  checkNewPassword(password);
  return { email, name, password };
}
export function checkNewPassword(password: string) {
  if (password.length < 10 || password.length > 200) throw badRequest('Use a password of 10 to 200 characters.');
  if (isCommonPassword(password)) throw badRequest('That password is too easy to guess. Try three or four unrelated words.');
}

export interface Visitor { ip: string; agent: string }
export const visitor = (request: FastifyRequest): Visitor => ({ ip: request.ip, agent: String(request.headers['user-agent'] ?? '').slice(0, 200) });

type SignInKind = 'signed_in' | 'wrong_password' | 'wrong_code' | 'blocked' | 'recovery_code_used' | 'password_changed' | 'password_reset' | 'two_step_on' | 'two_step_off';
export const logSignIn = (db: Db, user: { id: string; account_id: string }, kind: SignInKind, from: Visitor) =>
  db.query('INSERT INTO sign_in_event (account_id, user_id, kind, ip, agent) VALUES ($1, $2, $3, $4, $5)', [user.account_id, user.id, kind, from.ip, from.agent]);

async function startSession(db: Db, reply: FastifyReply, userId: string) {
  const token = newToken();
  await db.query('DELETE FROM session WHERE expires_at < now()');
  await db.query(`DELETE FROM sign_in_event WHERE at < now() - interval '180 days'`);
  await db.query('INSERT INTO session (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))',
    [hashToken(token), userId, config.sessionDays]);
  reply.setCookie(cookieName, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: config.sessionDays * 86400,
  });
}

/** Creates an account with its administrator. Shared by first-time setup and the demo data script. Runs inside asSystem. */
export async function createAccount(db: Db, input: { company: string; currency: string; email: string; name: string; password: string }) {
  const accountId = (await db.query('INSERT INTO account (name, currency) VALUES ($1, $2) RETURNING id',
    [input.company, input.currency])).rows[0].id as string;
  await db.query(`SELECT set_config('app.account_id', $1, true)`, [accountId]);
  await db.query('SET LOCAL ROLE crm_app');
  const roleId = await createDefaults(db);
  const userId = (await db.query('INSERT INTO app_user (email, name, password_hash, role_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [input.email, input.name, await hashPassword(input.password), roleId])).rows[0].id as string;
  await db.query('SET LOCAL ROLE crm_auth');
  return { accountId, userId };
}

// Nothing locks an email for everyone, because then anyone could keep its owner out.
const perEmail = new Limiter(8);
const perVisitor = new Limiter(40);
/** Counts across all addresses: reaching this step already takes the right password. */
const perCode = new Limiter(10);
const perSetup = new Limiter(10);
/** Password checks by someone already signed in. */
const perUser = new Limiter(8);

interface SignInUser { id: string; account_id: string; password_hash: string; active: boolean; totp_secret: string | null }

/** Uses up a six-digit or recovery code. Each works once, even if sent twice at the same moment. */
async function useCode(db: Db, user: SignInUser, input: unknown): Promise<'app' | 'recovery' | null> {
  const code = cleanCode(input);
  const step = findStep(user.totp_secret!, code);
  if (step !== null) {
    const used = await db.query('UPDATE app_user SET totp_step = $2 WHERE id = $1 AND (totp_step IS NULL OR totp_step < $2)', [user.id, step]);
    return used.rowCount ? 'app' : null;
  }
  if (code.length !== 16) return null;
  const hash = hashToken(code);
  const used = await db.query('UPDATE app_user SET recovery_hashes = array_remove(recovery_hashes, $2) WHERE id = $1 AND $2 = ANY(recovery_hashes)', [user.id, hash]);
  return used.rowCount ? 'recovery' : null;
}

/** For changes to someone's own sign-in: a stolen session alone must not be enough. */
async function confirmPassword(session: { userId: string }, password: unknown): Promise<SignInUser> {
  if (!perUser.take(session.userId).allowed) throw tooMany();
  const user = await asSystem(async (db) => (await db.query('SELECT id, account_id, password_hash, active, totp_secret FROM app_user WHERE id = $1', [session.userId])).rows[0]);
  if (!(await checkPassword(String(password ?? '').slice(0, 200), user.password_hash))) throw badRequest('Your current password is not right.');
  perUser.refund(session.userId);
  return user;
}

const endOtherSessions = (db: Db, request: FastifyRequest, userId: string) =>
  db.query('DELETE FROM session WHERE user_id = $1 AND token_hash <> $2', [userId, hashToken(request.cookies[cookieName]!)]);

export function authRoutes(app: FastifyInstance) {
  const isNew = async (db: Db) => (await db.query('SELECT 1 FROM account LIMIT 1')).rowCount === 0;
  const signupOpen = async (db: Db) => config.allowSignup || isNew(db);

  app.get('/api/auth/status', async () => {
    const open = await asSystem(signupOpen);
    return { signupOpen: open, needsSetupCode: open && !config.allowSignup };
  });

  app.post('/api/auth/setup', async (request, reply) => {
    const body = request.body as any;
    if (!perSetup.take(visitorKey(request.ip)).allowed) throw tooMany();
    if (!(await asSystem(signupOpen))) throw forbidden('This install is already set up. Ask an administrator to add you.');
    if (!config.allowSignup) {
      const [given, wanted] = [hashToken(String(body?.setupCode ?? '').trim()), hashToken(config.setupCode)];
      if (!timingSafeEqual(Buffer.from(given), Buffer.from(wanted))) {
        throw forbidden('That setup code is not right. It is printed in the server\'s log: run "docker compose logs app" to see it.');
      }
    }
    const user = readNewUser(body);
    const company = String(body.company ?? '').trim();
    const currency = String(body.currency ?? 'USD').toUpperCase();
    if (!company || company.length > 100) throw badRequest('Enter your company name, up to 100 characters.');
    if (!Intl.supportedValuesOf('currency').includes(currency)) throw badRequest('Choose a currency from the list.');
    try {
      await asSystem(async (db) => {
        // Two people finishing setup at once must not both become the first account.
        await db.query('SELECT pg_advisory_xact_lock(727275)');
        if (!(await signupOpen(db))) throw forbidden('This install is already set up. Ask an administrator to add you.');
        const { accountId, userId } = await createAccount(db, { ...user, company, currency });
        await logSignIn(db, { id: userId, account_id: accountId }, 'signed_in', visitor(request));
        await startSession(db, reply, userId);
      });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict('That email address already has a sign-in.') : error;
    }
    return { ok: true };
  });

  app.post('/api/auth/login', async (request, reply) => {
    const body = request.body as any;
    const from = visitor(request);
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!email || email.length > 254) throw badRequest('Enter a valid email address.');
    const place = visitorKey(request.ip);
    const pair = `${place} ${email}`;
    const find = async (db: Db) => (await db.query('SELECT id, account_id, password_hash, active, totp_secret FROM app_user WHERE email = $1', [email])).rows[0] as SignInUser | undefined;
    const note = (user: SignInUser | undefined, kind: SignInKind) => {
      request.log.warn({ kind, ip: from.ip, user: user?.id ?? 'unknown email' }, 'Sign-in refused');
      return user && asSystem((db) => logSignIn(db, user, kind, from));
    };

    const [byVisitor, byEmail] = [perVisitor.take(place), perEmail.take(pair)];
    if (!byVisitor.allowed || !byEmail.allowed) {
      // Logged once per block, so an attacker cannot fill the disk with it.
      if (byEmail.justBlocked) await note(await asSystem(find), 'blocked');
      else if (byVisitor.justBlocked) await note(undefined, 'blocked');
      throw tooMany();
    }
    // The slow password check runs outside a transaction, so it never holds a database connection.
    const user = await asSystem(find);
    let matches = false;
    try {
      matches = await checkPassword(String(body?.password ?? '').slice(0, 200), user?.password_hash ?? decoyHash);
    } catch (error) {
      perVisitor.refund(place); perEmail.refund(pair);
      throw error;
    }
    if (!user?.active || !matches) {
      await note(user, 'wrong_password');
      throw new HttpError(401, 'That email and password do not match.');
    }
    perVisitor.refund(place);
    perEmail.refund(pair);

    if (user.totp_secret && !body.code) throw new HttpError(401, 'Enter the code from your authenticator app.', { needsCode: true });
    if (user.totp_secret) {
      const tries = perCode.take(user.id);
      if (!tries.allowed) {
        if (tries.justBlocked) await note(user, 'blocked');
        throw tooMany();
      }
    }
    const signedIn = await asSystem(async (db) => {
      // Read again, in case the password was changed or the person was removed during the check.
      const now = await find(db);
      if (!now?.active || now.password_hash !== user.password_hash || now.totp_secret !== user.totp_secret) return false;
      if (now.totp_secret) {
        const used = await useCode(db, now, body.code);
        if (!used) return false;
        if (used === 'recovery') await logSignIn(db, now, 'recovery_code_used', from);
      }
      await logSignIn(db, now, 'signed_in', from);
      await startSession(db, reply, now.id);
      return true;
    });
    if (!signedIn) {
      await note(user, 'wrong_code');
      throw new HttpError(401, 'That code is not right, or was already used. Wait for the next one.', { needsCode: true });
    }
    perCode.clear(user.id);
    perEmail.clear(pair);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies[cookieName];
    if (token) await asSystem((db) => db.query('DELETE FROM session WHERE token_hash = $1', [hashToken(token)]));
    reply.clearCookie(cookieName, { path: '/', secure: config.secureCookies });
    return { ok: true };
  });

  app.post('/api/auth/password', async (request) => {
    const body = request.body as any;
    const session = await findSession(request);
    checkNewPassword(String(body?.password ?? ''));
    const user = await confirmPassword(session, body?.current);
    const hash = await hashPassword(body.password);
    await asSystem(async (db) => {
      await db.query('UPDATE app_user SET password_hash = $1 WHERE id = $2', [hash, session.userId]);
      await endOtherSessions(db, request, session.userId);
      await logSignIn(db, user, 'password_changed', visitor(request));
    });
    return { ok: true };
  });

  app.post('/api/auth/two-step/start', async (request) => {
    const session = await findSession(request);
    const user = await confirmPassword(session, (request.body as any)?.current);
    if (user.totp_secret) throw conflict('Two-step sign-in is already on.');
    return { secret: newSecret() };
  });

  // The secret comes back from the browser that was just shown it, so an unfinished setup leaves nothing behind.
  app.post('/api/auth/two-step/on', async (request) => {
    const body = request.body as any;
    const session = await findSession(request);
    const user = await confirmPassword(session, body?.current);
    if (!isSecret(body?.secret)) throw badRequest('Start again to get a new key.');
    const step = findStep(body.secret, cleanCode(body.code));
    if (step === null) throw badRequest('That code is not right. Check that your phone\'s clock is set automatically, then enter the newest code.');
    const codes = newRecoveryCodes();
    await asSystem(async (db) => {
      const saved = await db.query('UPDATE app_user SET totp_secret = $2, totp_step = $3, recovery_hashes = $4 WHERE id = $1 AND totp_secret IS NULL',
        [user.id, body.secret, step, codes.map((code) => hashToken(cleanCode(code)))]);
      if (!saved.rowCount) throw conflict('Two-step sign-in is already on.');
      await endOtherSessions(db, request, user.id);
      await logSignIn(db, user, 'two_step_on', visitor(request));
    });
    return { recoveryCodes: codes };
  });

  app.post('/api/auth/two-step/off', async (request) => {
    const body = request.body as any;
    const session = await findSession(request);
    const user = await confirmPassword(session, body?.current);
    if (!user.totp_secret) return { ok: true };
    if (!perCode.take(user.id).allowed) throw tooMany();
    await asSystem(async (db) => {
      if (!(await useCode(db, user, body?.code))) throw badRequest('That code is not right, or was already used. Wait for the next one.');
      await db.query(`UPDATE app_user SET totp_secret = NULL, totp_step = NULL, recovery_hashes = '{}' WHERE id = $1`, [user.id]);
      await logSignIn(db, user, 'two_step_off', visitor(request));
    });
    perCode.clear(user.id);
    return { ok: true };
  });
}

async function findSession(request: FastifyRequest) {
  const token = request.cookies[cookieName];
  const row = token && (await asSystem((db) => db.query(
    `SELECT u.id, u.account_id FROM session s JOIN app_user u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [hashToken(token)]))).rows[0];
  if (!row) throw new HttpError(401, 'Please sign in.');
  return { userId: row.id as string, accountId: row.account_id as string };
}

/** Opens a transaction limited to the signed-in person's account and loads their role. */
export async function withContext<T>(request: FastifyRequest, work: (ctx: Context) => Promise<T>): Promise<T> {
  const { userId, accountId } = await findSession(request);
  return asAccount(accountId, async (db) => work(await loadContext(db, accountId, userId)));
}

export async function loadContext(db: Db, accountId: string, userId: string): Promise<Context> {
  const row = (await db.query(
    'SELECT u.team_id, r.is_admin, r.permissions FROM app_user u JOIN role r ON r.id = u.role_id WHERE u.id = $1', [userId])).rows[0];
  return { db, accountId, userId, teamId: row.team_id, isAdmin: row.is_admin, permissions: row.permissions };
}

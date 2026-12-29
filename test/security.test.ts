// Attacks that must keep failing. Empties the same test database as api.test.ts, so the two must not run at once.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://localhost/commonbook_test';
if (!new URL(url).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must point at a database ending in _test.');
process.env.DATABASE_URL = url;
Object.assign(process.env, { ALLOW_SIGNUP: 'false', SETUP_CODE: 'let-me-set-up', TRUST_PROXY: 'true', SECURE_COOKIES: 'true', APP_DB_USER: 'commonbook_test_app', APP_DB_PASSWORD: "it's \"quoted\"" });

const { default: pg } = await import('pg');
const { pool, asAccount, asSystem } = await import('../server/db.ts');
const { migrate } = await import('../server/migrate.ts');
const { buildApp } = await import('../server/app.ts');
const { codeAt, currentStep, findStep } = await import('../server/totp.ts');
const { visitorKey } = await import('../server/limits.ts');
const { isCommonPassword } = await import('../server/passwords.ts');
const app = await buildApp();

let next = 1;
class Client {
  cookie = '';
  ip = `198.51.100.${next++}`;
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.inject({
      method: method as 'GET', url: `/api${path}`, headers: { cookie: this.cookie, 'x-forwarded-for': this.ip, ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    const set = response.cookies.find((c) => c.name.endsWith('threadwell_session'));
    if (set) this.cookie = `${set.name}=${set.value}`;
    return { status: response.statusCode, headers: response.headers, set, body: response.headers['content-type']?.toString().includes('json') ? response.json() : response.body } as { status: number; headers: any; set: any; body: any };
  }
  async ok(method: string, path: string, body?: unknown) {
    const result = await this.call(method, path, body);
    assert.equal(result.status, 200, `${method} ${path}: ${JSON.stringify(result.body)}`);
    return result.body;
  }
}
const password = 'orbit lantern maple';
const admin = new Client();
let meta: any;
const addUser = async (name: string) => {
  const { id } = await admin.ok('POST', '/settings/users', { name, email: `${name}@acme.test`, password, roleId: meta.roles.find((r: any) => r.name === 'Member').id });
  const client = new Client();
  await client.ok('POST', '/auth/login', { email: `${name}@acme.test`, password });
  return { id, client };
};
const login = (client: Client, email: string, pass: string, code?: string) => client.call('POST', '/auth/login', { email, password: pass, code });

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await migrate(); // Running it again must be harmless: Docker does so at every start.
});
after(async () => { await app.close(); await pool.end(); });

test('only someone with the setup code can create the first administrator', async () => {
  const setup = { company: 'Acme', currency: 'AUD', name: 'Ada', email: 'ada@acme.test', password };
  assert.deepEqual((await admin.call('GET', '/auth/status')).body, { signupOpen: true, needsSetupCode: true });
  assert.equal((await new Client().call('POST', '/auth/setup', setup)).status, 403);
  assert.equal((await new Client().call('POST', '/auth/setup', { ...setup, setupCode: 'guess' })).status, 403);
  const made = await admin.call('POST', '/auth/setup', { ...setup, setupCode: 'let-me-set-up' });
  assert.equal(made.status, 200);
  assert.equal(made.set.name, '__Host-threadwell_session');
  assert.ok(made.set.secure && made.set.httpOnly);
  assert.match(made.headers['strict-transport-security'], /max-age/);
  assert.equal((await new Client().call('POST', '/auth/setup', { ...setup, email: 'b@acme.test', setupCode: 'let-me-set-up' })).status, 403);
  meta = await admin.ok('GET', '/meta');
});

test('sign-in limits hold against many emails, bursts, made-up addresses and IPv6 hopping', async () => {
  const statuses = async (tries: (() => Promise<{ status: number }>)[]) => (await Promise.all(tries.map((t) => t()))).map((r) => r.status);
  const tried = (list: number[]) => list.filter((s) => s === 401).length;
  const many = new Client();
  let checked = 0;
  for (let i = 0; i < 45; i++) checked += Number((await login(many, `person${i}@acme.test`, 'wrong')).status === 401);
  assert.equal(checked, 40, 'one address, many emails');
  const burst = new Client();
  assert.equal(tried(await statuses(Array.from({ length: 20 }, () => () => login(burst, 'ada@acme.test', 'wrong')))), 8, 'all at once');
  checked = 0;
  for (let i = 0; i < 10; i++) { const c = new Client(); c.ip = `203.0.113.${i}, 192.0.2.7`; checked += Number((await login(c, 'ada@acme.test', 'wrong')).status === 401); }
  assert.equal(checked, 8, 'made-up addresses');
  checked = 0;
  for (let i = 0; i < 10; i++) { const c = new Client(); c.ip = `2001:db8:0:1::${i + 1}`; checked += Number((await login(c, 'ada@acme.test', 'wrong')).status === 401); }
  assert.equal(checked, 8, 'one IPv6 network');
  assert.equal((await login(new Client(), 'ada@acme.test', password)).status, 200, 'the real person elsewhere is not locked out');
  assert.equal((await login(new Client(), 'x'.repeat(5000), 'wrong')).status, 400);
});

test('addresses are grouped by network', () => {
  assert.equal(visitorKey('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(visitorKey('2001:db8::1'), visitorKey('2001:0db8:0:0:ffff::2'));
  assert.notEqual(visitorKey('2001:db8:0:1::1'), visitorKey('2001:db8:0:2::1'));
});

test('two-step codes match the published standard', () => {
  // RFC 6238 appendix B, cut to six digits.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) assert.equal(codeAt(secret, Math.floor(seconds / 30)), code);
  assert.equal(findStep(secret, codeAt(secret, currentStep() - 5)), null);
});

test('two-step sign-in: needs the password to set up, a fresh code to sign in, and recovery codes work once', async () => {
  const { id, client } = await addUser('tess');
  const elsewhere = new Client();
  await elsewhere.ok('POST', '/auth/login', { email: 'tess@acme.test', password });
  assert.equal((await client.call('POST', '/auth/two-step/start', { current: 'wrong' })).status, 400);
  const { secret } = await client.ok('POST', '/auth/two-step/start', { current: password });
  assert.equal((await client.call('POST', '/auth/two-step/on', { current: password, secret, code: '000000' })).status, 400);
  const first = codeAt(secret, currentStep());
  const { recoveryCodes } = await client.ok('POST', '/auth/two-step/on', { current: password, secret, code: first });
  assert.equal(recoveryCodes.length, 10);
  assert.equal((await elsewhere.call('GET', '/meta')).status, 401, 'other devices are signed out');

  const asked = await login(new Client(), 'tess@acme.test', password);
  assert.equal(asked.status, 401);
  assert.equal(asked.body.needsCode, true);
  assert.equal(asked.set, undefined);
  assert.equal((await login(new Client(), 'tess@acme.test', 'wrong')).body.needsCode, undefined, 'a wrong password must not reveal two-step sign-in');
  assert.equal((await login(new Client(), 'tess@acme.test', password, first)).status, 401, 'a code cannot be used again');
  const later = codeAt(secret, currentStep() + 1);
  const twice = await Promise.all([login(new Client(), 'tess@acme.test', password, later), login(new Client(), 'tess@acme.test', password, later)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 401], 'the same code sent twice at once');
  assert.equal((await login(new Client(), 'tess@acme.test', password, recoveryCodes[0].toLowerCase())).status, 200);
  assert.equal((await login(new Client(), 'tess@acme.test', password, recoveryCodes[0])).status, 401);

  assert.equal((await admin.ok('GET', '/meta')).users.find((u: any) => u.id === id).two_step, true);
  const { client: nosy } = await addUser('nosy');
  assert.equal((await nosy.ok('GET', '/meta')).users.find((u: any) => u.id === id).two_step, undefined);
  assert.ok(!JSON.stringify(await admin.ok('GET', '/meta')).includes(secret));

  // Guessing codes with a stolen password is limited across all addresses.
  let checked = 0;
  for (let i = 0; i < 15; i++) checked += Number((await login(new Client(), 'tess@acme.test', password, '000000')).status === 401);
  assert.ok(checked <= 10, `${checked} codes were checked`);
  // An administrator can turn it off for someone who lost their phone, but not for themselves this way.
  await admin.ok('PATCH', `/settings/users/${id}`, { twoStep: false });
  assert.equal((await login(new Client(), 'tess@acme.test', password)).status, 200);
  assert.equal((await admin.call('PATCH', `/settings/users/${meta.me.id}`, { twoStep: false })).status, 400);
});

test('sign-ins are logged for administrators only, without passwords', async () => {
  const { id, client } = await addUser('lou');
  await login(new Client(), 'lou@acme.test', 'my wrong guess');
  assert.equal((await client.call('GET', '/settings/sign-ins')).status, 403);
  const events = (await admin.ok('GET', '/settings/sign-ins')).filter((e: any) => e.user_id === id);
  assert.deepEqual(events.map((e: any) => e.kind), ['wrong_password', 'signed_in']);
  assert.match(events[0].ip, /^198\.51\.100\./);
  assert.ok(!JSON.stringify(events).includes('guess'));
});

test('a stolen session cannot guess the current password', async () => {
  const { client } = await addUser('sam');
  let checked = 0;
  for (let i = 0; i < 12; i++) checked += Number((await client.call('POST', '/auth/password', { current: `wrong ${i}`, password: 'a new long phrase' })).status === 400);
  assert.equal(checked, 8);
});

test('easily guessed passwords are refused, and unusual ones are not', () => {
  for (const bad of ['Password123!', 'password2026', '1234567890', 'aaaaaaaaaaaa', 'qwertyuiop', 'Threadwell1!', '1q2w3e4r5t']) assert.equal(isCommonPassword(bad), true, bad);
  for (const good of ['orbit lantern maple', 'correct horse battery', 'Tr0ub4dor&3x', 'пароль-очень-длинный', '山川湖海風雲雷電星月']) assert.equal(isCommonPassword(good), false, good);
});

test('awkward input is refused instead of crashing', async () => {
  const { client } = await addUser('max');
  const contact = (await client.ok('POST', '/records/contact', { properties: { first_name: 'Ok' } })).id;
  assert.equal((await client.call('POST', '/records/deal', { properties: { name: 'Huge', amount: '1e308' } })).status, 400);
  assert.equal((await client.call('POST', '/records/contact', { properties: { first_name: 'a\u0000b' } })).status, 400);
  assert.equal((await client.call('POST', `/records/contact/${contact}/activities`, { kind: 'task', subject: 'x', dueOn: '0000-01-01' })).status, 400);
  assert.equal((await client.call('GET', '/records/contact?search=a&search=Ok')).status, 200);
  assert.equal((await client.call('POST', '/import/contact/preview', { text: `${','.repeat(1000)}\nx` })).status, 400);
  assert.equal((await client.call('POST', '/records/contact', { properties: { first_name: 'x' } }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  await admin.ok('GET', '/home');
});

test('one import runs at a time per account', async () => {
  const text = `First name\n${Array.from({ length: 150 }, (_, i) => `P${i}`).join('\n')}`;
  const results = await Promise.all(Array.from({ length: 5 }, () => admin.call('POST', '/import/contact', { text, mapping: ['first_name'] })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
  assert.equal((await admin.call('POST', '/import/contact', { text, mapping: ['first_name'] })).status, 200);
});

test('the web server\'s database sign-in cannot do more than the app needs', async () => {
  const address = new URL(url);
  const limited = new pg.Client({ host: address.hostname, port: Number(address.port) || 5432, database: address.pathname.slice(1), user: 'commonbook_test_app', password: process.env.APP_DB_PASSWORD });
  await limited.connect();
  const refused = (sql: string) => assert.rejects(limited.query(sql), /permission denied|must be|not allowed|does not exist|no schema has been selected/, sql);
  try {
    assert.equal((await limited.query('SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls AS powerful FROM pg_roles WHERE rolname = current_user')).rows[0].powerful, false);
    for (const sql of ['SELECT * FROM record', 'SELECT * FROM app_user', 'DROP TABLE record', 'CREATE TABLE x (a int)', `COPY (SELECT 1) TO PROGRAM 'id'`, `SELECT pg_read_file('/etc/passwd')`, 'CREATE ROLE evil SUPERUSER']) await refused(sql);
    await limited.query('SET ROLE crm_auth');
    for (const sql of ['SELECT * FROM record', 'SELECT * FROM history', 'DELETE FROM app_user', `UPDATE app_user SET email = 'x@x.test'`, 'DELETE FROM account']) await refused(sql);
    await limited.query('SET ROLE crm_app');
    assert.equal((await limited.query('SELECT 1 FROM record')).rowCount, 0, 'no account chosen, so nothing is visible');
    for (const sql of ['SELECT totp_secret FROM app_user', 'SELECT password_hash FROM app_user', 'SELECT recovery_hashes FROM app_user', 'SELECT * FROM session', 'DELETE FROM sign_in_event', 'UPDATE history SET field = field']) await refused(sql);
  } finally { await limited.end(); }
  await assert.rejects(asSystem((db) => db.query('SELECT * FROM record')), /permission denied/);
  const other = '00000000-0000-0000-0000-000000000000';
  assert.equal((await asAccount(other, (db) => db.query('SELECT 1 FROM sign_in_event'))).rowCount, 0);
});

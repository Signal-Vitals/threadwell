// Runs against a real PostgreSQL database, which it empties first.
// TEST_DATABASE_URL must name a database whose name ends in _test.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://localhost/commonbook_test';
if (!new URL(url).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must point at a database ending in _test.');
process.env.DATABASE_URL = url;
process.env.ALLOW_SIGNUP = 'true';

const { pool, asAccount } = await import('../server/db.ts');
const { migrate } = await import('../server/migrate.ts');
const { buildApp } = await import('../server/app.ts');
const app = await buildApp();

class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.inject({
      method: method as 'GET', url: `/api${path}`, headers: { cookie: this.cookie, ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    const set = response.cookies.find((c) => c.name === 'threadwell_session');
    if (set) this.cookie = `${set.name}=${set.value}`;
    const json = response.headers['content-type']?.toString().includes('json');
    return { status: response.statusCode, body: json ? response.json() : response.body } as { status: number; body: any };
  }
  async ok(method: string, path: string, body?: unknown) {
    const result = await this.call(method, path, body);
    assert.equal(result.status, 200, `${method} ${path}: ${JSON.stringify(result.body)}`);
    return result.body;
  }
  create = async (type: string, properties: object, rest: object = {}) =>
    (await this.ok('POST', `/records/${type}`, { properties, ...rest })).id as string;
}

const password = 'correct horse battery';
const admin = new Client();
const other = new Client();
let meta: any;

before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await admin.ok('POST', '/auth/setup', { company: 'Acme', currency: 'AUD', name: 'Ada', email: 'ada@acme.test', password });
  await other.ok('POST', '/auth/setup', { company: 'Rival', currency: 'USD', name: 'Rex', email: 'rex@rival.test', password });
  meta = await admin.ok('GET', '/meta');
});
after(async () => { await app.close(); await pool.end(); });

const roleId = (name: string) => meta.roles.find((r: any) => r.name === name).id;
const addUser = async (name: string, role: string, teamId?: string) => {
  const email = `${name.toLowerCase()}@acme.test`;
  const { id } = await admin.ok('POST', '/settings/users', { name, email, password, roleId: role, teamId });
  const client = new Client();
  await client.ok('POST', '/auth/login', { email, password });
  return { id, client };
};

test('signing in: wrong passwords fail, repeated failures are limited, signed-out requests are refused', async () => {
  const guest = new Client();
  assert.equal((await guest.call('GET', '/meta')).status, 401);
  for (let i = 0; i < 8; i++) assert.equal((await guest.call('POST', '/auth/login', { email: 'nobody@acme.test', password: 'x' })).status, 401);
  assert.equal((await guest.call('POST', '/auth/login', { email: 'nobody@acme.test', password: 'x' })).status, 429);
});

test('writes from another website are refused', async () => {
  const result = await admin.call('POST', '/records/contact', { properties: { first_name: 'X' } }, { origin: 'https://evil.test' });
  assert.equal(result.status, 403);
});

test('a contact is cleaned, named, and its full history is kept', async () => {
  const id = await admin.create('contact', { first_name: ' Mia ', last_name: 'Wong', email: 'MIA@Example.com', lifecycle: 'Lead' });
  await admin.ok('PATCH', `/records/contact/${id}`, { properties: { lifecycle: 'customer', last_name: null } });
  const record = await admin.ok('GET', `/records/contact/${id}`);
  assert.equal(record.name, 'Mia');
  assert.deepEqual(record.properties, { first_name: 'Mia', email: 'mia@example.com', lifecycle: 'customer' });
  const { changes } = await admin.ok('GET', `/records/contact/${id}/timeline`);
  const change = changes.find((c: any) => c.field === 'lifecycle');
  assert.deepEqual([change.old_value, change.new_value], ['lead', 'customer']);
  assert.equal(changes.find((c: any) => c.field === 'last_name').new_value, null);
  assert.equal((await admin.ok('PATCH', `/records/contact/${id}`, { properties: { lifecycle: 'customer' } })).changed, false);
});

test('bad values are refused with the field named', async () => {
  for (const [properties, field] of [
    [{ email: 'nope' }, 'email'], [{ lifecycle: 'Wizard' }, 'lifecycle'],
  ] as const) {
    const result = await admin.call('POST', '/records/contact', { properties });
    assert.equal(result.status, 400);
    assert.equal(result.body.field, field);
  }
  assert.equal((await admin.call('POST', '/records/company', { properties: { name: 'A', website: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await admin.call('POST', '/records/deal', { properties: { name: 'A', close_date: '2026-02-31' } })).status, 400);
  assert.equal((await admin.call('POST', '/records/deal', { properties: { amount: 5 } })).status, 400);
  assert.equal((await admin.call('GET', '/records/contact/not-an-id')).status, 404);
});

test('two requests at once cannot create the same contact twice', async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => admin.call('POST', '/records/contact', { properties: { email: 'race@example.com' } })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  assert.ok(results.find((r) => r.status === 409)!.body.existing.id);
});

test('archiving frees the email, and restoring fails if it was reused', async () => {
  const first = await admin.create('contact', { email: 'reuse@example.com' });
  await admin.ok('DELETE', `/records/contact/${first}`);
  assert.equal((await admin.call('PATCH', `/records/contact/${first}`, { properties: { city: 'Perth' } })).status, 409);
  const second = await admin.create('contact', { email: 'reuse@example.com' });
  assert.equal((await admin.call('POST', `/records/contact/${first}/restore`)).status, 409);
  await admin.ok('DELETE', `/records/contact/${second}`);
  await admin.ok('POST', `/records/contact/${first}/restore`);
});

test('moving a deal records time in stage, sets the close date and updates the board', async () => {
  const pipeline = meta.pipelines[0];
  const won = pipeline.stages.find((s: any) => s.state === 'won');
  const id = await admin.create('deal', { name: 'Website', amount: '1,200' });
  let board = await admin.ok('GET', `/board/deal/${pipeline.id}?search=Website`);
  assert.equal(board.cards[0].stage_id, pipeline.stages[0].id);
  assert.deepEqual(board.totals[pipeline.stages[0].id], { count: 1, amount: 1200 });
  await admin.ok('PATCH', `/records/deal/${id}`, { stageId: won.id });
  board = await admin.ok('GET', `/board/deal/${pipeline.id}?search=Website`);
  assert.equal(board.cards[0].stage_id, won.id);
  const record = await admin.ok('GET', `/records/deal/${id}`);
  assert.equal(record.properties.close_date, new Date().toISOString().slice(0, 10));
  assert.equal(record.stage_times.length, 2);
  const { changes } = await admin.ok('GET', `/records/deal/${id}/timeline`);
  const move = changes.find((c: any) => c.field === '_stage');
  assert.deepEqual([move.old_value, move.new_value], ['New', 'Won']);
});

test('a deal is marked slow at 20% past its owner\'s usual time for won deals', async () => {
  const [first, , , , won] = meta.pipelines[0].stages;
  const { id: ownerId } = await addUser('Pace', roleId('Member'));
  const done = await admin.create('deal', { name: 'Pace won' }, { ownerId });
  await admin.ok('PATCH', `/records/deal/${done}`, { stageId: won.id });
  await pool.query(`UPDATE stage_history SET entered_at = exited_at - interval '10 days' WHERE record_id = $1 AND stage_id = $2`, [done, first.id]);
  const slow = await admin.create('deal', { name: 'Pace slow' }, { ownerId });
  const fine = await admin.create('deal', { name: 'Pace fine' }, { ownerId });
  await pool.query(`UPDATE stage_history SET entered_at = now() - interval '13 days' WHERE record_id = $1`, [slow]);
  await pool.query(`UPDATE stage_history SET entered_at = now() - interval '11 days' WHERE record_id = $1`, [fine]);
  const { cards } = await admin.ok('GET', `/board/deal/${meta.pipelines[0].id}?search=Pace`);
  const flags = Object.fromEntries(cards.map((c: any) => [c.name, c.slow]));
  assert.deepEqual(flags, { 'Pace won': false, 'Pace slow': true, 'Pace fine': false });

  // A deal won within seconds must not make every later deal look slow.
  await pool.query(`UPDATE stage_history SET entered_at = exited_at - interval '5 seconds' WHERE record_id = $1 AND stage_id = $2`, [done, first.id]);
  await pool.query(`UPDATE stage_history SET entered_at = now() - interval '3 hours' WHERE record_id = $1`, [fine]);
  const again = await admin.ok('GET', `/board/deal/${meta.pipelines[0].id}?search=Pace`);
  assert.equal(again.cards.find((c: any) => c.name === 'Pace fine').slow, false);
});

test('links work both ways and always keep one main company', async () => {
  const person = await admin.create('contact', { first_name: 'Lin' });
  const [a, b] = [await admin.create('company', { name: 'A Co' }), await admin.create('company', { name: 'B Co' })];
  const worksAt = meta.linkTypes.find((l: any) => l.label === 'Works at').id;
  await admin.ok('POST', `/records/contact/${person}/links`, { linkTypeId: worksAt, otherId: a });
  await admin.ok('POST', `/records/company/${b}/links`, { linkTypeId: worksAt, otherId: person, outgoing: false });
  let links = await admin.ok('GET', `/records/contact/${person}/links`);
  assert.deepEqual(links.map((l: any) => [l.name, l.is_primary]), [['A Co', true], ['B Co', false]]);
  await admin.ok('POST', `/records/contact/${person}/links/${links[1].link_id}/primary`);
  await admin.ok('DELETE', `/records/contact/${person}/links/${links[1].link_id}`);
  links = await admin.ok('GET', `/records/contact/${person}/links`);
  assert.deepEqual(links.map((l: any) => [l.name, l.is_primary]), [['A Co', true]]);
  assert.equal((await admin.ok('GET', `/records/company/${a}/links`))[0].name, 'Lin');
  assert.equal((await admin.call('POST', `/records/company/${a}/links`, { linkTypeId: worksAt, otherId: b })).status, 400);
});

test('filters, search and sorting', async () => {
  await admin.create('company', { name: 'Filter 100%', employees: 9 });
  await admin.create('company', { name: 'Filter big', employees: 100 });
  await admin.create('company', { name: 'Filter none' });
  const list = async (query: Record<string, string>) =>
    (await admin.ok('GET', `/records/company?${new URLSearchParams(query)}`)).rows.map((r: any) => r.name);
  assert.deepEqual(await list({ search: 'Filter', sort: '-employees' }), ['Filter big', 'Filter 100%', 'Filter none']);
  assert.deepEqual(await list({ search: '100%' }), ['Filter 100%']);
  const filters = (...f: object[]) => JSON.stringify([{ field: 'name', op: 'contains', value: 'filter' }, ...f]);
  assert.deepEqual(await list({ filters: filters({ field: 'employees', op: 'more', value: 50 }) }), ['Filter big']);
  assert.deepEqual(await list({ filters: filters({ field: 'employees', op: 'empty' }) }), ['Filter none']);
  assert.equal((await admin.call('GET', `/records/company?filters=${encodeURIComponent('[{"field":"x\' OR 1=1","op":"is","value":"1"}]')}`)).status, 400);
  assert.equal((await admin.call('GET', '/records/company?sort=nope')).status, 400);
});

test('roles limit what people see, change and link to', async () => {
  await admin.ok('POST', '/settings/teams', { name: 'North' });
  const own = { view: 'own', edit: 'own', delete: 'none', create: true, unassigned: false };
  const team = { view: 'team', edit: 'own', delete: 'none', create: true, unassigned: true };
  await admin.ok('POST', '/settings/roles', { name: 'Solo', permissions: { contact: own } });
  await admin.ok('POST', '/settings/roles', { name: 'Teamwork', permissions: { contact: team } });
  meta = await admin.ok('GET', '/meta');
  const north = meta.teams[0].id;
  const solo = await addUser('Sol', roleId('Solo'), north);
  const mate = await addUser('Tam', roleId('Teamwork'), north);

  const mine = await solo.client.create('contact', { first_name: 'Scoped', last_name: 'Sol', email: 'scoped@example.com' });
  const adminOwned = await admin.create('contact', { first_name: 'Scoped', last_name: 'Ada', email: 'hidden@example.com' });
  const nobodys = await admin.create('contact', { first_name: 'Scoped', last_name: 'Nobody' }, { ownerId: null });
  const seen = async (client: Client) => (await client.ok('GET', '/records/contact?search=Scoped&sort=_name')).rows.map((r: any) => r.id);
  assert.deepEqual(await seen(solo.client), [mine]);
  assert.deepEqual(await seen(mate.client), [nobodys, mine]);

  for (const path of ['', '/timeline', '/links']) assert.equal((await solo.client.call('GET', `/records/contact/${adminOwned}${path}`)).status, 404);
  assert.equal((await mate.client.call('PATCH', `/records/contact/${mine}`, { properties: { city: 'Perth' } })).status, 403);
  assert.equal((await solo.client.call('DELETE', `/records/contact/${mine}`)).status, 403);
  assert.equal((await solo.client.call('GET', '/records/deal')).body.total, 0);
  assert.equal((await solo.client.call('POST', '/settings/teams', { name: 'Mine' })).status, 403);
  const clash = await solo.client.call('POST', '/records/contact', { properties: { email: 'hidden@example.com' } });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.existing, undefined, 'a hidden record must not be named');

  const company = await admin.create('company', { name: 'Secret Co' });
  await admin.ok('POST', `/records/contact/${mine}/links`, { linkTypeId: meta.linkTypes.find((l: any) => l.label === 'Works at').id, otherId: company });
  assert.deepEqual(await solo.client.ok('GET', `/records/contact/${mine}/links`), []);
  assert.deepEqual((await solo.client.ok('GET', '/records/contact?search=Scoped')).rows[0].primary, []);
});

test('a team can be renamed and removed, which only ever narrows what its people reach', async () => {
  const find = async (name: string) => (await admin.ok('GET', '/meta')).teams.find((t: any) => t.name === name);
  await admin.ok('POST', '/settings/teams', { name: 'South' });
  await admin.ok('POST', '/settings/teams', { name: 'West' });
  const south = (await find('South')).id;
  const west = (await find('West')).id;
  const scope = { view: 'team', edit: 'team', delete: 'team', create: true, unassigned: false };
  await admin.ok('POST', '/settings/roles', { name: 'Southerner', permissions: { contact: scope } });
  meta = await admin.ok('GET', '/meta');
  const uma = await addUser('Uma', roleId('Southerner'), south);
  const vic = await addUser('Vic', roleId('Southerner'), south);
  const wes = await addUser('Wes', roleId('Southerner'), west);
  const umas = await uma.client.create('contact', { first_name: 'Teamed', last_name: 'A' });
  const vics = await vic.client.create('contact', { first_name: 'Teamed', last_name: 'B' });
  const wess = await wes.client.create('contact', { first_name: 'Teamed', last_name: 'C' });
  await admin.create('contact', { first_name: 'Teamed', last_name: 'D' }, { ownerId: null });
  const seen = async (client: Client) => (await client.ok('GET', '/records/contact?search=Teamed&sort=_name')).rows.map((r: any) => r.id);

  for (const client of [uma.client, other]) {
    const refused = client === other ? 404 : 403;
    assert.equal((await client.call('PATCH', `/settings/teams/${south}`, { name: 'Mine' })).status, refused);
    assert.equal((await client.call('DELETE', `/settings/teams/${south}`)).status, refused);
  }
  assert.equal((await new Client().call('DELETE', `/settings/teams/${south}`)).status, 401);
  assert.equal((await admin.call('DELETE', `/settings/teams/${south}`, undefined, { origin: 'https://evil.test' })).status, 403);

  assert.equal((await admin.call('PATCH', `/settings/teams/${south}`, { name: 'West' })).status, 409);
  assert.equal((await admin.call('PATCH', `/settings/teams/${south}`, { name: '  ' })).status, 400);
  assert.equal((await admin.call('PATCH', '/settings/teams/nope', { name: 'X' })).status, 404);
  await admin.ok('PATCH', `/settings/teams/${south}`, { name: ' Deep South ' });
  assert.equal((await find('Deep South')).id, south);
  assert.deepEqual(await seen(uma.client), [umas, vics]);

  await admin.ok('DELETE', `/settings/teams/${south}`);
  assert.equal(await find('Deep South'), undefined);
  assert.equal((await admin.call('DELETE', `/settings/teams/${south}`)).status, 404);
  assert.deepEqual(await seen(uma.client), [umas]);
  assert.deepEqual(await seen(vic.client), [vics]);
  assert.deepEqual(await seen(wes.client), [wess]);
  assert.equal((await uma.client.call('GET', `/records/contact/${vics}`)).status, 404);
  assert.equal((await seen(admin)).length, 4, 'no records are deleted');
  const people = (await admin.ok('GET', '/meta')).users;
  for (const { id } of [uma, vic]) assert.deepEqual([people.find((u: any) => u.id === id).team_id, people.find((u: any) => u.id === id).active], [null, true]);
  assert.equal(people.find((u: any) => u.id === wes.id).team_id, west);
  assert.equal((await admin.call('PATCH', `/settings/users/${uma.id}`, { teamId: south })).status, 400);
});

test('removing a team while people are joining it never fails or leaves anyone in it', async () => {
  for (let i = 0; i < 5; i++) {
    await admin.ok('POST', '/settings/teams', { name: `Race ${i}` });
    meta = await admin.ok('GET', '/meta');
    const team = meta.teams.find((t: any) => t.name === `Race ${i}`).id;
    const user = meta.users.find((u: any) => u.name === 'Uma').id;
    const results = await Promise.all([
      admin.call('PATCH', `/settings/users/${user}`, { teamId: team }),
      admin.call('DELETE', `/settings/teams/${team}`),
      admin.call('POST', '/settings/users', { name: `Racer ${i}`, email: `racer${i}@acme.test`, password, roleId: roleId('Member'), teamId: team }),
    ]);
    assert.equal(results[1].status, 200);
    for (const { status } of results) assert.ok([200, 400].includes(status), `unexpected ${status}`);
    assert.ok((await admin.ok('GET', '/meta')).users.every((u: any) => u.team_id !== team));
  }
});

test('accounts cannot reach each other, even when the query forgets to check', async () => {
  const id = await admin.create('contact', { first_name: 'Private' });
  assert.equal((await other.call('GET', `/records/contact/${id}`)).status, 404);
  assert.equal((await other.call('PATCH', `/records/contact/${id}`, { properties: { city: 'X' } })).status, 404);
  assert.equal((await other.ok('GET', '/records/contact')).total, 0);
  const rival = (await other.ok('GET', '/meta')).account.id;
  await asAccount(rival, async (db) => {
    assert.equal((await db.query('SELECT 1 FROM record')).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM app_user')).rowCount, 1);
  });
  await assert.rejects(asAccount(rival, (db) => db.query('SELECT password_hash FROM app_user')), /permission denied/);
  await assert.rejects(asAccount(rival, (db) => db.query('DELETE FROM history')), /permission denied/);
  await assert.rejects(asAccount(rival, (db) => db.query('SELECT * FROM session')), /permission denied/);
});

test('tasks and notes', async () => {
  const id = await admin.create('contact', { first_name: 'Tasky' });
  const { id: task } = await admin.ok('POST', `/records/contact/${id}/activities`, { kind: 'task', subject: 'Call back', dueOn: '2026-01-31' });
  await admin.ok('POST', `/records/contact/${id}/activities`, { kind: 'note', body: 'Met at the fair' });
  const open = await admin.ok('GET', '/tasks');
  assert.deepEqual(open.map((t: any) => [t.subject, t.due_on, t.record_name]), [['Call back', '2026-01-31', 'Tasky']]);
  await admin.ok('PATCH', `/activities/${task}`, { done: true });
  assert.equal((await admin.ok('GET', '/tasks')).length, 0);
  assert.equal((await admin.ok('GET', `/records/contact/${id}/timeline`)).activities.length, 2);
  assert.equal((await other.call('PATCH', `/activities/${task}`, { done: false })).status, 404);
});

test('custom fields and pipelines protect data in use', async () => {
  await admin.ok('POST', '/settings/properties/contact', { label: 'Favourite colour', type: 'select', options: ['Red', 'Blue'] });
  const id = await admin.create('contact', { first_name: 'Hue', favourite_colour: 'Red' });
  meta = await admin.ok('GET', '/meta');
  const field = meta.types.find((t: any) => t.key === 'contact').properties.find((p: any) => p.key === 'favourite_colour');
  assert.equal((await admin.call('PATCH', `/settings/property/${field.id}`, { options: [{ value: 'blue', label: 'Blue' }] })).status, 409);
  await admin.ok('PATCH', `/settings/property/${field.id}`, { options: [{ value: 'red', label: 'Crimson' }] });
  assert.equal((await admin.ok('GET', `/records/contact/${id}`)).properties.favourite_colour, 'red');

  const { id: pipelineId } = await admin.ok('POST', '/settings/pipelines/deal', { name: 'Renewals' });
  const load = async () => (await admin.ok('GET', '/meta')).pipelines.find((p: any) => p.id === pipelineId);
  const pipeline = await load();
  await admin.create('deal', { name: 'Renew' }, { stageId: pipeline.stages[0].id });
  const extra = { name: 'Review', state: 'open', probability: 40 };
  assert.equal((await admin.call('PUT', `/settings/pipeline/${pipelineId}`, { name: 'Renewals', stages: [extra, ...pipeline.stages.slice(1)] })).status, 409);
  await admin.ok('PUT', `/settings/pipeline/${pipelineId}`, { name: 'Renewals', stages: [pipeline.stages[0], extra, pipeline.stages[1]] });
  assert.deepEqual((await load()).stages.map((s: any) => s.name), ['New', 'Review', 'Won']);
});

test('importing a CSV creates, updates, links and reports bad rows', async () => {
  const text = '\uFEFFFirst Name;Email Address;Company;Relationship;Shoe size\nIvy;ivy@example.com;Import Co;Customer;7\nBad;not-an-email;Import Co;;\n"Jo ""J""";jo@example.com;import co;Lead;9\n';
  const preview = await admin.ok('POST', '/import/contact/preview', { text });
  assert.deepEqual(preview.mapping, ['first_name', 'email', '_company', 'lifecycle', null]);
  assert.equal(preview.rows, 3);
  const first = await admin.ok('POST', '/import/contact', { text, mapping: preview.mapping });
  assert.deepEqual({ ...first, errors: first.errors.map((e: any) => e.row) }, { created: 2, updated: 0, unchanged: 0, companiesCreated: 1, failed: 1, errors: [3] });
  const again = await admin.ok('POST', '/import/contact', { text: text.replace('Customer', 'Advocate'), mapping: preview.mapping });
  assert.deepEqual([again.created, again.updated, again.unchanged, again.companiesCreated], [0, 1, 1, 0]);
  const list = await admin.ok('GET', '/records/contact?search=ivy%40example.com');
  assert.equal(list.rows[0].properties.lifecycle, 'advocate');
  assert.equal(list.rows[0].primary[0].name, 'Import Co');
});

test('importing dates follows the chosen order', async () => {
  const body = { text: 'Deal name,Close date\nD1,03/04/2026', mapping: ['name', 'close_date'] };
  assert.equal((await admin.ok('POST', '/import/deal', body)).failed, 1);
  await admin.ok('POST', '/import/deal', { ...body, dateOrder: 'dmy' });
  assert.equal((await admin.ok('GET', '/records/deal?search=D1')).rows[0].properties.close_date, '2026-04-03');
});

test('export neutralises formulas and respects filters', async () => {
  await admin.create('contact', { first_name: '=HYPERLINK("x")', last_name: 'Exporty', phone: '+61 400 000 000' });
  const { body } = await admin.call('GET', '/export/contact?search=Exporty');
  assert.match(body, /"'=HYPERLINK\(""x""\)"/);
  assert.match(body, /,\+61 400 000 000,/);
  assert.equal(body.trim().split('\r\n').length, 2);
});

test('the last administrator stays, and deactivated people are signed out', async () => {
  const me = meta.users.find((u: any) => u.name === 'Ada').id;
  assert.equal((await admin.call('PATCH', `/settings/users/${me}`, { active: false })).status, 409);
  const { id, client } = await addUser('Gone', roleId('Member'));
  await admin.ok('PATCH', `/settings/users/${id}`, { active: false });
  assert.equal((await client.call('GET', '/meta')).status, 401);
  assert.equal((await client.call('POST', '/auth/login', { email: 'gone@acme.test', password })).status, 401);
});

test('the ledger lists open deals with their contact, next task and last contact, and respects roles', async () => {
  const pipeline = meta.pipelines[0];
  const link = (type: string) => meta.linkTypes.find((l: any) => l.to_type_id === meta.types.find((t: any) => t.key === type).id
    && l.from_type_id === meta.types.find((t: any) => t.key === 'deal').id).id;
  const id = await admin.create('deal', { name: 'Ledger one', amount: '5000', close_date: '2027-02-01' });
  const company = await admin.create('company', { name: 'Ledger Co' });
  const contact = await admin.create('contact', { first_name: 'Lee', last_name: 'Ledger' });
  await admin.ok('POST', `/records/deal/${id}/links`, { linkTypeId: link('company'), otherId: company });
  await admin.ok('POST', `/records/deal/${id}/links`, { linkTypeId: link('contact'), otherId: contact });
  await admin.ok('POST', `/records/deal/${id}/activities`, { kind: 'task', subject: 'Later', dueOn: '2027-03-01' });
  await admin.ok('POST', `/records/deal/${id}/activities`, { kind: 'task', subject: 'Sooner', dueOn: '2027-01-05' });
  await admin.ok('POST', `/records/deal/${id}/activities`, { kind: 'call', subject: 'Hello', at: '2026-01-02T03:04:05Z' });
  await admin.ok('POST', `/records/deal/${id}/activities`, { kind: 'note', body: 'Notes are not contact' });
  const closed = await admin.create('deal', { name: 'Ledger closed', amount: '1' });
  await admin.ok('PATCH', `/records/deal/${closed}`, { stageId: pipeline.stages.find((s: any) => s.state === 'lost').id });

  const path = `/ledger/deal/${pipeline.id}?search=Ledger`;
  const { rows, total } = await admin.ok('GET', path);
  assert.equal(total, 1, 'closed deals are left out');
  assert.equal(rows[0].id, id);
  assert.equal(rows[0].primary[0].name, 'Ledger Co');
  assert.deepEqual(rows[0].contact, { id: contact, name: 'Lee Ledger' });
  assert.deepEqual(rows[0].next_task, { subject: 'Sooner', due_on: '2027-01-05' });
  assert.equal(rows[0].last_contact, '2026-01-02T03:04:05.000Z');
  assert.equal(rows[0].can_edit, true);

  // Someone who may see every deal but change only their own, and see no contacts.
  const deal = { view: 'all', edit: 'own', delete: 'none', create: true, unassigned: false };
  await admin.ok('POST', '/settings/roles', { name: 'Deals only', permissions: { deal } });
  meta = await admin.ok('GET', '/meta');
  const { client } = await addUser('Dee', roleId('Deals only'));
  const own = await client.create('deal', { name: 'Ledger two' });
  const theirs = (await client.ok('GET', path)).rows;
  assert.deepEqual(theirs.map((r: any) => [r.id, r.can_edit]), [[id, false], [own, true]]);
  assert.deepEqual([theirs[0].contact, theirs[0].primary], [null, []], 'hidden contacts and companies must not be named');
  const listed = (await client.ok('GET', '/records/deal?search=Ledger&sort=_name')).rows;
  assert.equal(listed.find((r: any) => r.id === id).can_edit, false);
  assert.equal(listed.find((r: any) => r.id === own).can_edit, true);
  assert.equal((await client.call('GET', '/ledger/deal/not-an-id')).status, 404);
  assert.equal((await other.ok('GET', path)).total, 0, 'another account sees nothing');
});

test('home adds up open deals', async () => {
  const home = await admin.ok('GET', '/home');
  assert.ok(home.stages.length >= 4);
  assert.ok(home.won.amount >= 1200);
});

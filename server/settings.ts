import { asSystem, isUniqueViolation } from './db.ts';
import { checkNewPassword, logSignIn, readNewUser, type Visitor } from './auth.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import { hashPassword } from './passwords.ts';
import { parsePermissions, permissionFor, requireAdmin, type Context } from './permissions.ts';
import { isId, loadType, loadTypes } from './records.ts';
import { parseOptions, propertyTypes, type PropertyType } from './properties.ts';

const required = (value: unknown, what: string, max = 100) => {
  const text = String(value ?? '').trim();
  if (!text || text.length > max) throw badRequest(`Enter ${what} of up to ${max} characters.`);
  return text;
};
async function unique<T>(message: string, work: () => Promise<T>) {
  try { return await work(); } catch (error) { throw isUniqueViolation(error) ? conflict(message) : error; }
}

export async function meta(ctx: Context) {
  const [account, users, teams, roles, pipelines, stages, linkTypes] = [
    (await ctx.db.query('SELECT id, name, currency FROM account')).rows[0],
    (await ctx.db.query('SELECT id, name, email, role_id, team_id, active, two_step FROM app_user ORDER BY lower(name)')).rows
      // Who has two-step sign-in is for administrators: to anyone else it would point out the easier targets.
      .map(({ two_step, ...user }) => (ctx.isAdmin || user.id === ctx.userId ? { ...user, two_step } : user)),
    (await ctx.db.query('SELECT id, name FROM team ORDER BY lower(name)')).rows,
    (await ctx.db.query('SELECT id, name, is_admin, permissions FROM role ORDER BY is_admin DESC, lower(name)')).rows,
    (await ctx.db.query('SELECT id, object_type_id, name FROM pipeline ORDER BY position, name')).rows,
    (await ctx.db.query('SELECT id, pipeline_id, name, probability, state FROM stage ORDER BY position, id')).rows,
    (await ctx.db.query('SELECT id, from_type_id, to_type_id, label, inverse_label, has_primary FROM link_type ORDER BY label')).rows,
  ];
  const types = await loadTypes(ctx);
  return {
    account, users, teams, roles, linkTypes, types,
    pipelines: pipelines.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id) })),
    me: { id: ctx.userId, isAdmin: ctx.isAdmin },
    can: Object.fromEntries(types.map((t) => [t.key, permissionFor(ctx, t.key)])),
  };
}

export async function createProperty(ctx: Context, typeKey: string, body: any) {
  requireAdmin(ctx);
  const type = await loadType(ctx, typeKey);
  const label = required(body?.label, 'a field name');
  if (!propertyTypes.includes(body.type)) throw badRequest('Choose a field type.');
  const kind = body.type as PropertyType;
  const key = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 50) || `field_${type.properties.length + 1}`;
  const options = kind === 'select' || kind === 'multiselect' ? parseOptions(body.options) : [];
  await unique('A field with that name already exists. It may be archived.', () => ctx.db.query(
    `INSERT INTO property (object_type_id, key, label, type, options, position) VALUES ($1, $2, $3, $4, $5, $6)`,
    [type.id, key, label, kind, JSON.stringify(options), type.properties.length]));
  return { key };
}

/** The type of a field never changes, because stored values depend on it. */
export async function updateProperty(ctx: Context, id: string, body: any) {
  requireAdmin(ctx);
  const property = isId(id) && (await ctx.db.query('SELECT * FROM property WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!property) throw notFound('That field');
  const label = body?.label === undefined ? property.label : required(body.label, 'a field name');
  const archived = body?.archived === undefined ? property.archived : body.archived === true;
  if (archived && property.is_builtin) throw badRequest('Built-in fields cannot be archived.');
  let options = property.options;
  if (body?.options !== undefined && ['select', 'multiselect'].includes(property.type)) {
    options = parseOptions(body.options);
    const kept = new Set(options.map((o: { value: string }) => o.value));
    for (const option of property.options.filter((o: { value: string }) => !kept.has(o.value))) {
      const used = await ctx.db.query(
        `SELECT 1 FROM record WHERE object_type_id = $1 AND (properties->>$2 = $3 OR properties->$2 @> to_jsonb(ARRAY[$3::text])) LIMIT 1`,
        [property.object_type_id, property.key, option.value]);
      if (used.rowCount) throw conflict(`"${option.label}" is still used by some records, so it cannot be removed.`);
    }
  }
  await ctx.db.query('UPDATE property SET label = $2, archived = $3, options = $4 WHERE id = $1', [id, label, archived, JSON.stringify(options)]);
}

export async function createPipeline(ctx: Context, typeKey: string, body: any) {
  requireAdmin(ctx);
  const type = await loadType(ctx, typeKey);
  if (!type.has_pipeline) throw badRequest(`${type.plural} do not use pipelines.`);
  const id = (await ctx.db.query(
    `INSERT INTO pipeline (object_type_id, name, position) SELECT $1, $2, count(*) FROM pipeline WHERE object_type_id = $1 RETURNING id`,
    [type.id, required(body?.name, 'a pipeline name')])).rows[0].id;
  const first: [string, number, string][] = [['New', 10, 'open'], ['Won', 100, 'won'], ['Lost', 0, 'lost']];
  for (const [position, stage] of first.entries()) {
    await ctx.db.query('INSERT INTO stage (pipeline_id, name, probability, state, position) VALUES ($1, $2, $3, $4, $5)', [id, ...stage, position]);
  }
  return { id };
}

/** Saves a pipeline's whole stage list at once: order, names, chances, additions and removals. */
export async function savePipeline(ctx: Context, id: string, body: any) {
  requireAdmin(ctx);
  if (!isId(id) || !(await ctx.db.query('SELECT 1 FROM pipeline WHERE id = $1 FOR UPDATE', [id])).rowCount) throw notFound('That pipeline');
  if (!Array.isArray(body?.stages) || body.stages.length > 30) throw badRequest('Use up to 30 stages.');
  const stages = body.stages.map((stage: any) => {
    const state = stage?.state;
    if (!['open', 'won', 'lost'].includes(state)) throw badRequest('Each stage must be open, won or lost.');
    const probability = state === 'won' ? 100 : state === 'lost' ? 0 : Math.round(Number(stage.probability));
    if (!(probability >= 0 && probability <= 100)) throw badRequest('The chance of winning must be 0 to 100.');
    return { id: stage.id as string | undefined, name: required(stage.name, 'a stage name', 60), state, probability };
  });
  if (stages[0]?.state !== 'open') throw badRequest('The first stage must be an open one, because new deals start there.');
  const existing: string[] = (await ctx.db.query('SELECT id FROM stage WHERE pipeline_id = $1', [id])).rows.map((r) => r.id);
  for (const gone of existing.filter((e) => !stages.some((s: { id?: string }) => s.id === e))) {
    const used = await ctx.db.query('SELECT s.name FROM stage s WHERE s.id = $1 AND EXISTS (SELECT 1 FROM record WHERE stage_id = s.id)', [gone]);
    if (used.rowCount) throw conflict(`Move every deal out of "${used.rows[0].name}" first, including archived ones.`);
    await ctx.db.query('DELETE FROM stage WHERE id = $1', [gone]);
  }
  await ctx.db.query('UPDATE pipeline SET name = $2 WHERE id = $1', [id, required(body.name, 'a pipeline name')]);
  for (const [position, stage] of stages.entries()) {
    if (stage.id) {
      if (!existing.includes(stage.id)) throw badRequest('That stage belongs to another pipeline.');
      await ctx.db.query('UPDATE stage SET name = $2, probability = $3, state = $4, position = $5 WHERE id = $1',
        [stage.id, stage.name, stage.probability, stage.state, position]);
    } else {
      await ctx.db.query('INSERT INTO stage (pipeline_id, name, probability, state, position) VALUES ($1, $2, $3, $4, $5)',
        [id, stage.name, stage.probability, stage.state, position]);
    }
  }
}

/** Locks every administrator row, so changes to people and their teams happen one at a time. */
const lockAdmins = (ctx: Context) =>
  ctx.db.query('SELECT 1 FROM app_user u JOIN role r ON r.id = u.role_id WHERE r.is_admin ORDER BY u.id FOR UPDATE OF u');

async function checkRoleAndTeam(ctx: Context, roleId: unknown, teamId: unknown) {
  if (!isId(roleId) || !(await ctx.db.query('SELECT 1 FROM role WHERE id = $1', [roleId])).rowCount) throw badRequest('Choose a role.');
  // The lock makes a removal of this team wait, or this wait for the removal, so nobody joins a team that is going.
  if (teamId && (!isId(teamId) || !(await ctx.db.query('SELECT 1 FROM team WHERE id = $1 FOR KEY SHARE', [teamId])).rowCount)) throw badRequest('Choose a team from the list.');
}

export async function createUser(ctx: Context, body: any) {
  requireAdmin(ctx);
  const user = readNewUser(body);
  await checkRoleAndTeam(ctx, body.roleId, body.teamId);
  const hash = await hashPassword(user.password);
  return unique('That email address already has a sign-in.', async () => (await ctx.db.query(
    'INSERT INTO app_user (email, name, password_hash, role_id, team_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [user.email, user.name, hash, body.roleId, body.teamId || null])).rows[0]);
}

export async function updateUser(ctx: Context, id: string, body: any, from: Visitor) {
  requireAdmin(ctx);
  await lockAdmins(ctx); // So two administrators cannot remove each other at the same moment.
  const user = isId(id) && (await ctx.db.query('SELECT id, name, role_id, team_id, active FROM app_user WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!user) throw notFound('That user');
  const roleId = body?.roleId ?? user.role_id;
  const teamId = body?.teamId === undefined ? user.team_id : body.teamId || null;
  const active = body?.active === undefined ? user.active : body.active === true;
  await checkRoleAndTeam(ctx, roleId, teamId);
  await ctx.db.query('UPDATE app_user SET name = $2, role_id = $3, team_id = $4, active = $5 WHERE id = $1',
    [id, body?.name === undefined ? user.name : required(body.name, 'a name'), roleId, teamId, active]);
  const admins = await ctx.db.query('SELECT 1 FROM app_user u JOIN role r ON r.id = u.role_id WHERE r.is_admin AND u.active LIMIT 1');
  if (!admins.rowCount) throw conflict('Keep at least one active administrator.');
  if (body?.password !== undefined) {
    checkNewPassword(String(body.password));
    await ctx.db.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [id, await hashPassword(String(body.password))]);
    await logSignIn(ctx.db, { id, account_id: ctx.accountId }, 'password_reset', from);
  }
  // Only ever turned off here, for someone who lost their phone. Turning it on needs the person's own phone.
  if (body?.twoStep === false) {
    if (id === ctx.userId) throw badRequest('Turn off your own two-step sign-in under Your sign-in.');
    await ctx.db.query(`UPDATE app_user SET totp_secret = NULL, totp_step = NULL, recovery_hashes = '{}' WHERE id = $1`, [id]);
    await logSignIn(ctx.db, { id, account_id: ctx.accountId }, 'two_step_off', from);
  }
  return { signOut: !active || body?.password !== undefined };
}

export async function signIns(ctx: Context) {
  requireAdmin(ctx);
  return (await ctx.db.query('SELECT id, user_id, kind, ip, agent, at FROM sign_in_event ORDER BY id DESC LIMIT 200')).rows;
}

/** Sessions sit outside the account-limited role, so they are ended in a separate step. */
export const endSessions = (userId: string) => asSystem((db) => db.query('DELETE FROM session WHERE user_id = $1', [userId]));

export async function saveRole(ctx: Context, id: string | null, body: any) {
  requireAdmin(ctx);
  const permissions = parsePermissions(body?.permissions, (await loadTypes(ctx)).map((t) => t.key));
  const name = required(body?.name, 'a role name');
  await unique('A role with that name already exists.', async () => {
    if (!id) return ctx.db.query('INSERT INTO role (name, permissions) VALUES ($1, $2)', [name, permissions]);
    const saved = isId(id) && await ctx.db.query('UPDATE role SET name = $2, permissions = $3 WHERE id = $1 AND NOT is_admin', [id, name, permissions]);
    if (!saved || !saved.rowCount) throw badRequest('That role cannot be changed.');
  });
}

export async function createTeam(ctx: Context, body: any) {
  requireAdmin(ctx);
  await unique('A team with that name already exists.', () => ctx.db.query('INSERT INTO team (name) VALUES ($1)', [required(body?.name, 'a team name')]));
}

export async function renameTeam(ctx: Context, id: string, body: any) {
  requireAdmin(ctx);
  const name = required(body?.name, 'a team name');
  const saved = isId(id) && await unique('A team with that name already exists.', () => ctx.db.query('UPDATE team SET name = $2 WHERE id = $1', [id, name]));
  if (!saved || !saved.rowCount) throw notFound('That team');
}

/** Its people stay, in no team. That can only narrow what they reach: without a team, a "team" permission covers their own records. */
export async function removeTeam(ctx: Context, id: string) {
  requireAdmin(ctx);
  await lockAdmins(ctx);
  if (!isId(id) || !(await ctx.db.query('SELECT 1 FROM team WHERE id = $1 FOR UPDATE', [id])).rowCount) throw notFound('That team');
  await ctx.db.query('UPDATE app_user SET team_id = NULL WHERE team_id = $1', [id]);
  await ctx.db.query('DELETE FROM team WHERE id = $1', [id]);
}

export async function updateAccount(ctx: Context, body: any) {
  requireAdmin(ctx);
  const currency = String(body?.currency ?? '').toUpperCase();
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw badRequest('Choose a currency from the list.');
  await ctx.db.query('UPDATE account SET name = $1, currency = $2', [required(body?.name, 'a company name'), currency]);
}

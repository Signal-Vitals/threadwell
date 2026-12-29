import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import { permissionFor, scopeSql, viewAnySql, type Context } from './permissions.ts';
import { isNumeric, parseValue, type Property, type Value } from './properties.ts';

export interface ObjectType {
  id: string; key: string; singular: string; plural: string; name_properties: string[]; has_pipeline: boolean;
}
export interface TypeInfo extends ObjectType { properties: Property[] }
export interface RecordInput { properties?: Record<string, unknown>; ownerId?: string | null; stageId?: string }
export type Source = 'app' | 'import' | 'demo';

export const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export async function loadTypes(ctx: Context): Promise<TypeInfo[]> {
  const types = (await ctx.db.query('SELECT * FROM object_type ORDER BY position')).rows;
  const properties = (await ctx.db.query('SELECT * FROM property ORDER BY position, label')).rows;
  return types.map((t) => ({ ...t, properties: properties.filter((p) => p.object_type_id === t.id) }));
}
export async function loadType(ctx: Context, key: string): Promise<TypeInfo> {
  const type = (await loadTypes(ctx)).find((t) => t.key === key);
  if (!type) throw notFound('That kind of record');
  return type;
}

function displayName(type: TypeInfo, properties: Record<string, Value>) {
  const main = type.name_properties.map((key) => properties[key]).filter(Boolean).join(' ');
  return main || String(properties.email ?? properties.domain ?? properties.phone ?? `Unnamed ${type.singular.toLowerCase()}`);
}

function parseProperties(type: TypeInfo, input: Record<string, unknown>) {
  const values: Record<string, Value> = {};
  for (const [key, raw] of Object.entries(input)) {
    const property = type.properties.find((p) => p.key === key && !p.archived);
    if (!property) throw badRequest(`${type.plural} have no field called "${key}".`);
    values[key] = parseValue(property, raw);
  }
  return values;
}

function checkRequired(type: TypeInfo, properties: Record<string, Value>, keys?: string[]) {
  for (const p of type.properties) {
    if (p.is_required && !p.archived && (!keys || keys.includes(p.key)) && (properties[p.key] ?? null) === null) {
      throw badRequest(`${p.label} is required.`, { field: p.key });
    }
  }
}

async function checkOwner(ctx: Context, ownerId: string | null) {
  if (ownerId === null) return;
  const found = isId(ownerId) && (await ctx.db.query('SELECT 1 FROM app_user WHERE id = $1 AND active', [ownerId])).rowCount;
  if (!found) throw badRequest('Choose an active user as the owner.');
}

async function getStage(ctx: Context, type: TypeInfo, stageId: string) {
  const stage = isId(stageId) && (await ctx.db.query(
    `SELECT s.id, s.name, s.state FROM stage s JOIN pipeline p ON p.id = s.pipeline_id WHERE s.id = $1 AND p.object_type_id = $2`,
    [stageId, type.id])).rows[0];
  if (!stage) throw badRequest('That stage does not exist.');
  return stage as { id: string; name: string; state: 'open' | 'won' | 'lost' };
}

async function saveUnique(ctx: Context, type: TypeInfo, recordId: string, values: Record<string, Value>) {
  for (const property of type.properties.filter((p) => p.is_unique && p.key in values)) {
    await ctx.db.query('DELETE FROM unique_value WHERE record_id = $1 AND property_key = $2', [recordId, property.key]);
    const value = values[property.key];
    if (value === null) continue;
    const text = String(value).toLowerCase();
    const added = await ctx.db.query(
      `INSERT INTO unique_value (object_type_id, property_key, value, record_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [type.id, property.key, text, recordId]);
    if (added.rowCount) continue;
    const params: unknown[] = [type.id, property.key, text];
    const visible = scopeSql(ctx, type.key, 'view', params);
    const existing = (await ctx.db.query(
      `SELECT r.id, r.name FROM unique_value u JOIN record r ON r.id = u.record_id
       WHERE u.object_type_id = $1 AND u.property_key = $2 AND u.value = $3 AND ${visible}`, params)).rows[0];
    throw conflict(`Another ${type.singular.toLowerCase()} already uses this ${property.label.toLowerCase()}.`,
      { field: property.key, existing });
  }
}

interface Change { field: string; old: unknown; new: unknown }
async function saveHistory(ctx: Context, recordId: string, changes: Change[], source: Source) {
  if (!changes.length) return;
  await ctx.db.query(
    `INSERT INTO history (record_id, field, old_value, new_value, source, user_id)
     SELECT $1, c->>'field', nullif(c->'old', 'null'), nullif(c->'new', 'null'), $3, $4 FROM jsonb_array_elements($2::jsonb) c`,
    [recordId, JSON.stringify(changes), source, ctx.userId]);
}

const today = () => new Date().toISOString().slice(0, 10);

export async function createRecord(ctx: Context, type: TypeInfo, input: RecordInput, source: Source = 'app') {
  if (!permissionFor(ctx, type.key).create) throw forbidden();
  const values = Object.fromEntries(Object.entries(parseProperties(type, input.properties ?? {})).filter(([, v]) => v !== null));
  checkRequired(type, values);
  if (!Object.keys(values).length) throw badRequest('Fill in at least one field.');
  const ownerId = input.ownerId === undefined ? ctx.userId : input.ownerId;
  await checkOwner(ctx, ownerId);

  let stageId: string | null = null;
  if (type.has_pipeline) {
    if (input.stageId) stageId = (await getStage(ctx, type, input.stageId)).id;
    else {
      stageId = (await ctx.db.query(
        `SELECT s.id FROM stage s JOIN pipeline p ON p.id = s.pipeline_id WHERE p.object_type_id = $1
         ORDER BY p.position, s.position LIMIT 1`, [type.id])).rows[0]?.id;
      if (!stageId) throw badRequest('Add a pipeline with at least one stage first.');
    }
  }
  const id = (await ctx.db.query(
    `INSERT INTO record (object_type_id, name, owner_id, stage_id, properties, source, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [type.id, displayName(type, values), ownerId, stageId, values, source, ctx.userId])).rows[0].id as string;
  await saveUnique(ctx, type, id, values);
  if (stageId) await ctx.db.query('INSERT INTO stage_history (record_id, stage_id) VALUES ($1, $2)', [id, stageId]);
  await saveHistory(ctx, id, [
    { field: '_created', old: null, new: displayName(type, values) },
    ...Object.entries(values).map(([field, value]) => ({ field, old: null, new: value })),
  ], source);
  return id;
}

/** Locks and returns a record, or fails if this person may not perform the action on it. */
export async function lockRecord(ctx: Context, type: TypeInfo, id: string, action: 'edit' | 'delete' | 'view') {
  if (!isId(id)) throw notFound();
  const params: unknown[] = [id, type.id];
  const view = scopeSql(ctx, type.key, 'view', params);
  const allowed = scopeSql(ctx, type.key, action, params);
  const row = (await ctx.db.query(
    `SELECT r.*, ${allowed} AS allowed FROM record r WHERE r.id = $1 AND r.object_type_id = $2 AND ${view} FOR UPDATE OF r`, params)).rows[0];
  if (!row) throw notFound();
  if (!row.allowed) throw forbidden(`Your role does not let you ${action} this ${type.singular.toLowerCase()}.`);
  return row;
}

export async function updateRecord(ctx: Context, type: TypeInfo, id: string, input: RecordInput, source: Source = 'app') {
  const before = await lockRecord(ctx, type, id, 'edit');
  if (before.archived_at) throw conflict('Restore this record before editing it.');
  const changes: Change[] = [];
  const parsed = parseProperties(type, input.properties ?? {});
  let { owner_id: ownerId, stage_id: stageId } = before;

  if (input.stageId !== undefined && input.stageId !== stageId) {
    if (!type.has_pipeline) throw badRequest(`${type.plural} do not have stages.`);
    const [from, to] = [await getStage(ctx, type, stageId), await getStage(ctx, type, input.stageId)];
    changes.push({ field: '_stage', old: from.name, new: to.name });
    stageId = to.id;
    await ctx.db.query('UPDATE stage_history SET exited_at = now() WHERE record_id = $1 AND exited_at IS NULL', [id]);
    await ctx.db.query('INSERT INTO stage_history (record_id, stage_id) VALUES ($1, $2)', [id, stageId]);
    // A closed deal's close date is the day it closed, unless the same request sets another one.
    const hasCloseDate = type.properties.some((p) => p.key === 'close_date' && !p.archived);
    if (to.state !== 'open' && from.state === 'open' && hasCloseDate && !('close_date' in parsed)) parsed.close_date = today();
  }
  if (input.ownerId !== undefined && input.ownerId !== ownerId) {
    await checkOwner(ctx, input.ownerId);
    const nameOf = async (userId: string | null) =>
      userId && (await ctx.db.query('SELECT name FROM app_user WHERE id = $1', [userId])).rows[0].name;
    changes.push({ field: '_owner', old: await nameOf(ownerId), new: await nameOf(input.ownerId) });
    ownerId = input.ownerId;
  }
  const properties: Record<string, Value> = { ...before.properties };
  const changed: Record<string, Value> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const old = before.properties[key] ?? null;
    if (JSON.stringify(old) === JSON.stringify(value)) continue;
    changes.push({ field: key, old, new: value });
    changed[key] = value;
    if (value === null) delete properties[key];
    else properties[key] = value;
  }
  if (!changes.length) return false;
  checkRequired(type, properties, Object.keys(changed));
  await saveUnique(ctx, type, id, changed);
  await ctx.db.query('UPDATE record SET name = $2, owner_id = $3, stage_id = $4, properties = $5, updated_at = now() WHERE id = $1',
    [id, displayName(type, properties), ownerId, stageId, properties]);
  await saveHistory(ctx, id, changes, source);
  return true;
}

/** Archived records keep their data and history, but give up unique values so those can be reused. */
export async function archiveRecord(ctx: Context, type: TypeInfo, id: string) {
  const record = await lockRecord(ctx, type, id, 'delete');
  if (record.archived_at) return;
  await ctx.db.query('UPDATE record SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
  await ctx.db.query('DELETE FROM unique_value WHERE record_id = $1', [id]);
  await saveHistory(ctx, id, [{ field: '_archived', old: null, new: true }], 'app');
}
export async function restoreRecord(ctx: Context, type: TypeInfo, id: string) {
  const record = await lockRecord(ctx, type, id, 'delete');
  if (!record.archived_at) return;
  await saveUnique(ctx, type, id, record.properties);
  await ctx.db.query('UPDATE record SET archived_at = NULL, updated_at = now() WHERE id = $1', [id]);
  await saveHistory(ctx, id, [{ field: '_archived', old: true, new: null }], 'app');
}

export interface ListQuery {
  search?: string; sort?: string; page?: string; archived?: string;
  /** JSON array of { field, op, value } */
  filters?: string;
}
const pageSize = 50;
const likeText = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

function filterSql(type: TypeInfo, filter: any, params: unknown[]): string {
  const { field, op, value } = filter ?? {};
  const add = (v: unknown) => `$${params.push(v)}`;
  if (field === 'owner' || field === 'stage') {
    const column = field === 'owner' ? 'r.owner_id' : 'r.stage_id';
    if (op === 'empty') return `${column} IS NULL`;
    if (op === 'filled') return `${column} IS NOT NULL`;
    if (!isId(value)) throw badRequest('Choose a value for the filter.');
    if (op === 'is') return `${column} = ${add(value)}`;
    if (op === 'is_not') return `${column} IS DISTINCT FROM ${add(value)}`;
    throw badRequest('That filter is not supported.');
  }
  const property = type.properties.find((p) => p.key === field && !p.archived);
  if (!property) throw badRequest(`There is no field called "${field}" to filter on.`);
  const text = `(r.properties->>${add(property.key)})`;
  if (op === 'empty') return `${text} IS NULL`;
  if (op === 'filled') return `${text} IS NOT NULL`;
  if (op === 'contains') return `${text} ILIKE ${add(likeText(String(value ?? '')))}`;

  const parsed = parseValue(property, value);
  if (parsed === null) throw badRequest('Enter a value for the filter.');
  if (property.type === 'multiselect') {
    const has = `coalesce(r.properties->${add(property.key)} @> ${add(JSON.stringify(parsed))}::jsonb, false)`;
    if (op === 'is') return has;
    if (op === 'is_not') return `NOT ${has}`;
    throw badRequest('That filter is not supported.');
  }
  const left = isNumeric(property.type) ? `${text}::numeric` : text;
  const right = isNumeric(property.type) ? `${add(parsed)}::numeric` : `${add(String(parsed))}::text`;
  if (op === 'is') return property.type === 'text' ? `lower(${left}) = lower(${right})` : `${left} = ${right}`;
  if (op === 'is_not') return property.type === 'text' ? `lower(${left}) IS DISTINCT FROM lower(${right})` : `${left} IS DISTINCT FROM ${right}`;
  if ((op === 'more' || op === 'less') && (isNumeric(property.type) || property.type === 'date')) {
    return `${left} ${op === 'more' ? '>' : '<'} ${right}`;
  }
  throw badRequest('That filter is not supported.');
}

/** Builds the WHERE clause shared by lists, the board and export, so all three show the same records. */
export function whereSql(ctx: Context, type: TypeInfo, query: ListQuery, params: unknown[]) {
  const where = [`r.object_type_id = $${params.push(type.id)}`, scopeSql(ctx, type.key, 'view', params),
    query.archived === 'true' ? 'r.archived_at IS NOT NULL' : 'r.archived_at IS NULL'];
  if (query.search?.trim()) {
    const p = `$${params.push(likeText(query.search.trim()))}`;
    where.push(`concat_ws(' ', r.name, r.properties->>'email', r.properties->>'domain', r.properties->>'phone') ILIKE ${p}`);
  }
  let filters: unknown = [];
  try { filters = JSON.parse(query.filters || '[]'); } catch { throw badRequest('The filters could not be read.'); }
  if (!Array.isArray(filters) || filters.length > 20) throw badRequest('Use up to 20 filters.');
  for (const filter of filters) where.push(filterSql(type, filter, params));
  return where.join(' AND ');
}

export function orderSql(type: TypeInfo, sort: string | undefined, params: unknown[]) {
  const descending = sort?.startsWith('-');
  const key = sort?.replace(/^-/, '') || '';
  const direction = descending ? 'DESC' : 'ASC';
  if (!key) return 'r.updated_at DESC, r.id';
  if (key === '_name') return `lower(r.name) ${direction}, r.id`;
  if (key === '_updated') return `r.updated_at ${direction}, r.id`;
  if (key === '_created') return `r.created_at ${direction}, r.id`;
  const property = type.properties.find((p) => p.key === key && !p.archived);
  if (!property) throw badRequest('That column cannot be sorted.');
  const text = `r.properties->>$${params.push(key)}`;
  return `${isNumeric(property.type) ? `(${text})::numeric` : `lower(${text})`} ${direction} NULLS LAST, r.id`;
}

export async function listRecords(ctx: Context, type: TypeInfo, query: ListQuery) {
  const params: unknown[] = [];
  const where = whereSql(ctx, type, query, params);
  const total = Number((await ctx.db.query(`SELECT count(*) FROM record r WHERE ${where}`, params)).rows[0].count);
  const page = Math.max(1, Math.min(100_000, Math.trunc(Number(query.page)) || 1));
  const order = orderSql(type, query.sort, params);
  const canEdit = scopeSql(ctx, type.key, 'edit', params);
  const rows = (await ctx.db.query(
    `SELECT r.id, r.name, r.owner_id, r.stage_id, r.properties, r.created_at, r.updated_at,
       (r.archived_at IS NULL AND ${canEdit}) AS can_edit
     FROM record r WHERE ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params)).rows;
  await addPrimaryLinks(ctx, rows);
  return { rows, total, page, pageSize };
}

/** Adds each record's primary linked record (a contact's company, say), if this person may see it. */
export async function addPrimaryLinks(ctx: Context, rows: any[]) {
  if (!rows.length) return;
  const params: unknown[] = [rows.map((r) => r.id)];
  const visible = viewAnySql(ctx, await loadTypes(ctx), params);
  const links = (await ctx.db.query(
    `SELECT l.from_id, r.id, r.name, t.key AS type FROM link l JOIN record r ON r.id = l.to_id JOIN object_type t ON t.id = r.object_type_id
     WHERE l.from_id = ANY($1) AND l.is_primary AND r.archived_at IS NULL AND ${visible}`, params)).rows;
  for (const row of rows) row.primary = links.filter((l) => l.from_id === row.id).map(({ id, name, type }) => ({ id, name, type }));
}

export async function board(ctx: Context, type: TypeInfo, pipelineId: string, query: ListQuery) {
  if (!isId(pipelineId)) throw notFound('That pipeline');
  const params: unknown[] = [];
  const where = whereSql(ctx, type, query, params);
  params.push(pipelineId);
  // A deal is slow when it has sat in its stage 20%, and at least a day, longer than its owner's won deals did on average.
  const rows = (await ctx.db.query(
    `WITH pace AS (
       SELECT w.owner_id, h.stage_id, avg(h.exited_at - h.entered_at) AS typical
       FROM stage_history h JOIN record w ON w.id = h.record_id JOIN stage ws ON ws.id = w.stage_id AND ws.state = 'won'
       WHERE h.exited_at IS NOT NULL GROUP BY 1, 2)
     SELECT * FROM (
       SELECT r.id, r.name, r.owner_id, r.stage_id, r.properties, h.entered_at,
         (s.state = 'open' AND now() - h.entered_at > greatest(pace.typical * 1.2, pace.typical + interval '1 day')) IS TRUE AS slow,
         count(*) OVER stage AS stage_count,
         sum((r.properties->>'amount')::numeric) OVER stage AS stage_amount,
         row_number() OVER (PARTITION BY r.stage_id ORDER BY h.entered_at DESC, r.id) AS place
       FROM record r JOIN stage s ON s.id = r.stage_id
       LEFT JOIN stage_history h ON h.record_id = r.id AND h.exited_at IS NULL
       LEFT JOIN pace ON pace.owner_id = r.owner_id AND pace.stage_id = r.stage_id
       WHERE ${where} AND s.pipeline_id = $${params.length}
       WINDOW stage AS (PARTITION BY r.stage_id)) x
     WHERE place <= 100 ORDER BY place`, params)).rows;
  await addPrimaryLinks(ctx, rows);
  const totals: Record<string, { count: number; amount: number }> = {};
  for (const row of rows) totals[row.stage_id] = { count: Number(row.stage_count), amount: Number(row.stage_amount ?? 0) };
  return { cards: rows.map(({ stage_count, stage_amount, place, ...card }) => card), totals };
}

export async function getRecord(ctx: Context, type: TypeInfo, id: string) {
  if (!isId(id)) throw notFound();
  const params: unknown[] = [id, type.id];
  const view = scopeSql(ctx, type.key, 'view', params);
  const canEdit = scopeSql(ctx, type.key, 'edit', params);
  const canDelete = scopeSql(ctx, type.key, 'delete', params);
  const record = (await ctx.db.query(
    `SELECT r.id, r.name, r.owner_id, r.stage_id, r.properties, r.source, r.created_by, r.created_at, r.updated_at, r.archived_at,
       ${canEdit} AS can_edit, ${canDelete} AS can_delete
     FROM record r WHERE r.id = $1 AND r.object_type_id = $2 AND ${view}`, params)).rows[0];
  if (!record) throw notFound();
  const stageTimes = (await ctx.db.query(
    `SELECT stage_id, sum(extract(epoch FROM coalesce(exited_at, now()) - entered_at))::float AS seconds
     FROM stage_history WHERE record_id = $1 GROUP BY stage_id`, [id])).rows;
  return { ...record, type: type.key, stage_times: stageTimes };
}

export async function timeline(ctx: Context, type: TypeInfo, id: string) {
  await getRecord(ctx, type, id);
  const activities = (await ctx.db.query(
    `SELECT id, kind, subject, body, at, due_on, done_at, author_id, assignee_id FROM activity WHERE record_id = $1 ORDER BY at DESC LIMIT 300`, [id])).rows;
  const changes = (await ctx.db.query(
    `SELECT id, field, old_value, new_value, source, user_id, at FROM history WHERE record_id = $1 ORDER BY id DESC LIMIT 500`, [id])).rows;
  return { activities, changes };
}


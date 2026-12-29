import { badRequest, forbidden, notFound } from './errors.ts';
import { viewAnySql, type Context } from './permissions.ts';
import { getRecord, isId, loadTypes, type TypeInfo } from './records.ts';

const kinds = ['note', 'call', 'email', 'meeting', 'task'];
const text = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);

function readDue(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const date = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw badRequest('Enter a real due date.');
  }
  return date;
}
async function readAssignee(ctx: Context, value: unknown) {
  if (value === null || value === '') return null;
  if (!isId(value) || !(await ctx.db.query('SELECT 1 FROM app_user WHERE id = $1 AND active', [value])).rowCount) {
    throw badRequest('Choose an active user for the task.');
  }
  return value;
}

/** Anyone who can see a record can log activity on it. Changing the record's fields needs edit rights. */
export async function addActivity(ctx: Context, type: TypeInfo, recordId: string, body: any) {
  const record = await getRecord(ctx, type, recordId);
  if (record.archived_at) throw badRequest('Restore this record before adding to it.');
  if (!kinds.includes(body?.kind)) throw badRequest('Choose what to log.');
  const subject = text(body.subject, 300);
  const note = text(body.body, 50_000);
  if (!subject && !note) throw badRequest('Write something first.');
  const isTask = body.kind === 'task';
  if (isTask && !subject) throw badRequest('Give the task a title.');
  const at = body.at ? new Date(body.at) : new Date();
  if (Number.isNaN(at.getTime())) throw badRequest('Enter a real date and time.');
  return (await ctx.db.query(
    `INSERT INTO activity (record_id, kind, subject, body, at, due_on, author_id, assignee_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [recordId, body.kind, subject, note, at, isTask ? readDue(body.dueOn) : null, ctx.userId,
      isTask ? await readAssignee(ctx, body.assigneeId === undefined ? ctx.userId : body.assigneeId) : null])).rows[0].id;
}

async function findActivity(ctx: Context, id: string) {
  if (!isId(id)) throw notFound('That activity');
  const params: unknown[] = [id];
  const visible = viewAnySql(ctx, await loadTypes(ctx), params);
  const row = (await ctx.db.query(
    `SELECT a.* FROM activity a JOIN record r ON r.id = a.record_id WHERE a.id = $1 AND ${visible} FOR UPDATE OF a`, params)).rows[0];
  if (!row) throw notFound('That activity');
  if (!ctx.isAdmin && row.author_id !== ctx.userId && row.assignee_id !== ctx.userId) {
    throw forbidden('Only the author, the assignee or an administrator can change this.');
  }
  return row;
}

export async function updateActivity(ctx: Context, id: string, body: any) {
  const row = await findActivity(ctx, id);
  const isTask = row.kind === 'task';
  const next = {
    subject: body?.subject === undefined ? row.subject : text(body.subject, 300),
    body: body?.body === undefined ? row.body : text(body.body, 50_000),
    due_on: isTask && body?.dueOn !== undefined ? readDue(body.dueOn) : row.due_on,
    assignee_id: isTask && body?.assigneeId !== undefined ? await readAssignee(ctx, body.assigneeId) : row.assignee_id,
    done_at: isTask && body?.done !== undefined ? (body.done ? row.done_at ?? new Date() : null) : row.done_at,
  };
  if (!next.subject && (isTask || !next.body)) throw badRequest('This cannot be left blank.');
  await ctx.db.query('UPDATE activity SET subject = $2, body = $3, due_on = $4, assignee_id = $5, done_at = $6 WHERE id = $1',
    [id, next.subject, next.body, next.due_on, next.assignee_id, next.done_at]);
}

export async function deleteActivity(ctx: Context, id: string) {
  const row = await findActivity(ctx, id);
  if (!ctx.isAdmin && row.author_id !== ctx.userId) throw forbidden('Only the author or an administrator can delete this.');
  await ctx.db.query('DELETE FROM activity WHERE id = $1', [id]);
}

export async function listTasks(ctx: Context, query: { done?: string; everyone?: string }) {
  const params: unknown[] = [];
  const visible = viewAnySql(ctx, await loadTypes(ctx), params);
  const mine = query.everyone === 'true' ? '' : `AND a.assignee_id = $${params.push(ctx.userId)}`;
  const done = query.done === 'true';
  return (await ctx.db.query(
    `SELECT a.id, a.subject, a.body, a.due_on, a.done_at, a.assignee_id, r.id AS record_id, r.name AS record_name, t.key AS type
     FROM activity a JOIN record r ON r.id = a.record_id JOIN object_type t ON t.id = r.object_type_id
     WHERE a.kind = 'task' AND a.done_at IS ${done ? 'NOT NULL' : 'NULL'} AND r.archived_at IS NULL AND ${visible} ${mine}
     ORDER BY ${done ? 'a.done_at DESC' : 'a.due_on NULLS LAST, a.created_at'} LIMIT 300`, params)).rows;
}

/** Deals won in the last 30 days. */
export async function recentlyWon(ctx: Context, deal: TypeInfo[]) {
  const wonParams: unknown[] = [];
  const wonVisible = viewAnySql(ctx, deal, wonParams);
  return (await ctx.db.query(
    `SELECT count(*)::int AS count, coalesce(sum((r.properties->>'amount')::numeric), 0)::float AS amount
     FROM record r JOIN stage s ON s.id = r.stage_id JOIN stage_history h ON h.record_id = r.id AND h.exited_at IS NULL
     WHERE s.state = 'won' AND r.archived_at IS NULL AND h.entered_at > now() - interval '30 days' AND ${wonVisible}`, wonParams)).rows[0];
}

export async function home(ctx: Context) {
  const types = await loadTypes(ctx);
  const deal = types.filter((t) => t.key === 'deal');
  const dealParams: unknown[] = [];
  const dealsVisible = viewAnySql(ctx, deal, dealParams);
  const stages = (await ctx.db.query(
    `SELECT s.id, count(r.id)::int AS count, coalesce(sum((r.properties->>'amount')::numeric), 0)::float AS amount,
       (coalesce(sum((r.properties->>'amount')::numeric), 0) * s.probability / 100)::float AS weighted
     FROM stage s JOIN pipeline p ON p.id = s.pipeline_id
     LEFT JOIN record r ON r.stage_id = s.id AND r.archived_at IS NULL AND ${dealsVisible}
     WHERE s.state = 'open' GROUP BY s.id, p.position, s.position ORDER BY p.position, s.position`, dealParams)).rows;
  const won = await recentlyWon(ctx, deal);
  const recentParams: unknown[] = [];
  const recentVisible = viewAnySql(ctx, types, recentParams);
  const recent = (await ctx.db.query(
    `SELECT r.id, r.name, r.updated_at, t.key AS type FROM record r JOIN object_type t ON t.id = r.object_type_id
     WHERE r.archived_at IS NULL AND ${recentVisible} ORDER BY r.updated_at DESC LIMIT 8`, recentParams)).rows;
  return { stages, won, recent, tasks: (await listTasks(ctx, {})).slice(0, 8) };
}

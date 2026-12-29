import { recentlyWon } from './activities.ts';
import { notFound } from './errors.ts';
import { scopeSql, viewAnySql, type Context } from './permissions.ts';
import { addPrimaryLinks, isId, loadTypes, whereSql, type ListQuery, type TypeInfo } from './records.ts';

const limit = 1000;

/** Every open deal in a pipeline with what the ledger shows beside it: its contact, next task and last contact. */
export async function ledger(ctx: Context, type: TypeInfo, pipelineId: string, query: ListQuery) {
  if (!isId(pipelineId)) throw notFound('That pipeline');
  const params: unknown[] = [];
  const where = whereSql(ctx, type, { search: query.search, filters: query.filters }, params);
  const canEdit = scopeSql(ctx, type.key, 'edit', params);
  params.push(pipelineId);
  const rows = (await ctx.db.query(
    `SELECT r.id, r.name, r.owner_id, r.stage_id, r.properties, r.updated_at, ${canEdit} AS can_edit,
       task.subject AS task_subject, task.due_on AS task_due_on,
       (SELECT max(a.at) FROM activity a WHERE a.record_id = r.id AND a.kind IN ('call', 'email', 'meeting') AND a.at <= now()) AS last_contact,
       count(*) OVER ()::int AS total
     FROM record r JOIN stage s ON s.id = r.stage_id
     LEFT JOIN LATERAL (
       SELECT a.subject, a.due_on FROM activity a WHERE a.record_id = r.id AND a.kind = 'task' AND a.done_at IS NULL
       ORDER BY a.due_on NULLS LAST, a.created_at LIMIT 1) task ON true
     WHERE ${where} AND s.state = 'open' AND s.pipeline_id = $${params.length}
     ORDER BY r.properties->>'close_date' NULLS LAST, lower(r.name), r.id LIMIT ${limit}`, params)).rows;
  await addPrimaryLinks(ctx, rows);
  await addFirstContact(ctx, rows);
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map(({ total, task_subject, task_due_on, ...row }) => ({
      ...row, next_task: task_subject === null ? null : { subject: task_subject, due_on: task_due_on },
    })),
    won: await recentlyWon(ctx, [type]),
  };
}

/** The first contact linked to each deal, if this person may see them. */
async function addFirstContact(ctx: Context, rows: any[]) {
  if (!rows.length) return;
  const params: unknown[] = [rows.map((r) => r.id)];
  const visible = viewAnySql(ctx, (await loadTypes(ctx)).filter((t) => t.key === 'contact'), params);
  const found = (await ctx.db.query(
    `SELECT DISTINCT ON (l.from_id) l.from_id, r.id, r.name FROM link l JOIN record r ON r.id = l.to_id
     WHERE l.from_id = ANY($1) AND r.archived_at IS NULL AND ${visible}
     ORDER BY l.from_id, l.is_primary DESC, l.created_at, l.id`, params)).rows;
  const byDeal = new Map(found.map((l) => [l.from_id, { id: l.id, name: l.name }]));
  for (const row of rows) row.contact = byDeal.get(row.id) ?? null;
}

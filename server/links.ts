import { badRequest, notFound } from './errors.ts';
import { viewAnySql, type Context } from './permissions.ts';
import { getRecord, isId, loadTypes, lockRecord, type TypeInfo } from './records.ts';

export async function listLinks(ctx: Context, type: TypeInfo, id: string) {
  await getRecord(ctx, type, id);
  const params: unknown[] = [id];
  const visible = viewAnySql(ctx, await loadTypes(ctx), params);
  return (await ctx.db.query(
    `SELECT l.id AS link_id, l.link_type_id, l.is_primary, l.from_id = $1 AS outgoing,
       r.id, r.name, r.properties, r.stage_id, r.owner_id, t.key AS type
     FROM link l JOIN record r ON r.id = CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
     JOIN object_type t ON t.id = r.object_type_id
     WHERE (l.from_id = $1 OR l.to_id = $1) AND r.archived_at IS NULL AND ${visible}
     ORDER BY l.is_primary DESC, lower(r.name)`, params)).rows;
}

async function findLinkType(ctx: Context, id: unknown) {
  const row = isId(id) && (await ctx.db.query('SELECT * FROM link_type WHERE id = $1', [id])).rows[0];
  if (!row) throw badRequest('That kind of link does not exist.');
  return row;
}

/** Links two records. Needs edit rights on the record being changed and view rights on the other. */
export async function addLink(ctx: Context, type: TypeInfo, id: string, body: any) {
  const linkType = await findLinkType(ctx, body?.linkTypeId);
  const outgoing = body.outgoing !== false;
  const [own, other] = outgoing ? [linkType.from_type_id, linkType.to_type_id] : [linkType.to_type_id, linkType.from_type_id];
  if (own !== type.id) throw badRequest('That link does not apply to this record.');
  const otherType = (await loadTypes(ctx)).find((t) => t.id === other)!;
  // Always lock in the same order, so two people linking the same pair cannot block each other forever.
  const locks = [
    { id, run: () => lockRecord(ctx, type, id, 'edit') },
    { id: String(body.otherId), run: () => lockRecord(ctx, otherType, String(body.otherId), 'view') },
  ].sort((a, b) => a.id.localeCompare(b.id));
  if (locks[0].id === locks[1].id) throw badRequest('A record cannot be linked to itself.');
  for (const lock of locks) if ((await lock.run()).archived_at) throw badRequest('Archived records cannot be linked.');

  const [from, to] = outgoing ? [id, body.otherId] : [body.otherId, id];
  await insertLink(ctx, linkType, from, to);
}

export async function insertLink(ctx: Context, linkType: { id: string; has_primary: boolean }, from: string, to: string) {
  // The first link of a kind that has a primary becomes the primary.
  await ctx.db.query(
    `INSERT INTO link (link_type_id, from_id, to_id, is_primary)
     SELECT $1, $2, $3, $4 AND NOT EXISTS (SELECT 1 FROM link WHERE link_type_id = $1 AND from_id = $2 AND is_primary)
     ON CONFLICT (link_type_id, from_id, to_id) DO NOTHING`, [linkType.id, from, to, linkType.has_primary]);
}

async function findLink(ctx: Context, type: TypeInfo, id: string, linkId: string) {
  await lockRecord(ctx, type, id, 'edit');
  const link = isId(linkId) && (await ctx.db.query(
    `SELECT l.*, t.has_primary FROM link l JOIN link_type t ON t.id = l.link_type_id
     WHERE l.id = $1 AND (l.from_id = $2 OR l.to_id = $2)`, [linkId, id])).rows[0];
  if (!link) throw notFound('That link');
  return link;
}

export async function removeLink(ctx: Context, type: TypeInfo, id: string, linkId: string) {
  const link = await findLink(ctx, type, id, linkId);
  await ctx.db.query('DELETE FROM link WHERE id = $1', [link.id]);
  if (link.is_primary) {
    await ctx.db.query(
      `UPDATE link SET is_primary = true WHERE id =
         (SELECT id FROM link WHERE link_type_id = $1 AND from_id = $2 ORDER BY created_at, id LIMIT 1)`, [link.link_type_id, link.from_id]);
  }
}

export async function makePrimary(ctx: Context, type: TypeInfo, id: string, linkId: string) {
  const link = await findLink(ctx, type, id, linkId);
  if (!link.has_primary || link.from_id !== id) throw badRequest('This link cannot be the main one.');
  await ctx.db.query('UPDATE link SET is_primary = false WHERE link_type_id = $1 AND from_id = $2 AND is_primary', [link.link_type_id, id]);
  await ctx.db.query('UPDATE link SET is_primary = true WHERE id = $1', [link.id]);
}

import { badRequest, forbidden } from './errors.ts';
import type { Db } from './db.ts';

export type Scope = 'all' | 'team' | 'own' | 'none';
export type Action = 'view' | 'edit' | 'delete';
export interface ObjectPermission {
  view: Scope;
  edit: Scope;
  delete: Scope;
  create: boolean;
  /** Extends team and own scopes to records nobody owns. */
  unassigned: boolean;
}
export interface Context {
  db: Db;
  accountId: string;
  userId: string;
  teamId: string | null;
  isAdmin: boolean;
  permissions: Record<string, ObjectPermission>;
}

const none: ObjectPermission = { view: 'none', edit: 'none', delete: 'none', create: false, unassigned: false };
const full: ObjectPermission = { view: 'all', edit: 'all', delete: 'all', create: true, unassigned: true };
const width: Record<Scope, number> = { none: 0, own: 1, team: 2, all: 3 };

export const permissionFor = (ctx: Context, type: string) => (ctx.isAdmin ? full : ctx.permissions[type] ?? none);

export function requireAdmin(ctx: Context) {
  if (!ctx.isAdmin) throw forbidden('Only an administrator can do this.');
}

/** SQL condition limiting `record` rows (aliased) to what this person may act on. */
export function scopeSql(ctx: Context, type: string, action: Action, params: unknown[], alias = 'r'): string {
  const permission = permissionFor(ctx, type);
  const scope = permission[action];
  if (scope === 'all') return 'true';
  if (scope === 'none') return 'false';
  const orUnassigned = permission.unassigned ? ` OR ${alias}.owner_id IS NULL` : '';
  if (scope === 'team' && ctx.teamId) {
    params.push(ctx.teamId, ctx.userId);
    return `(${alias}.owner_id = $${params.length} OR ${alias}.owner_id IN (SELECT id FROM app_user WHERE team_id = $${params.length - 1})${orUnassigned})`;
  }
  params.push(ctx.userId);
  return `(${alias}.owner_id = $${params.length}${orUnassigned})`;
}

/** View condition across several object types at once, for links and tasks. */
export function viewAnySql(ctx: Context, types: { id: string; key: string }[], params: unknown[], alias = 'r') {
  const parts = types.map((type) => {
    const scope = scopeSql(ctx, type.key, 'view', params, alias);
    params.push(type.id);
    return `(${alias}.object_type_id = $${params.length} AND ${scope})`;
  });
  return parts.length ? `(${parts.join(' OR ')})` : 'false';
}

export function parsePermissions(input: unknown, typeKeys: string[]) {
  const source = (input ?? {}) as Record<string, Partial<ObjectPermission>>;
  const result: Record<string, ObjectPermission> = {};
  for (const key of typeKeys) {
    const given = source[key] ?? {};
    const value = { ...none };
    for (const action of ['view', 'edit', 'delete'] as const) {
      const scope = given[action] ?? 'none';
      if (!(scope in width)) throw badRequest(`"${scope}" is not a permission level.`);
      value[action] = scope;
    }
    if (width[value.edit] > width[value.view] || width[value.delete] > width[value.view]) {
      throw badRequest('A role cannot edit or delete records it cannot view.');
    }
    value.create = given.create === true;
    value.unassigned = given.unassigned === true;
    result[key] = value;
  }
  return result;
}

import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ObjectPermission } from '../../server/permissions.ts';
import type { Property, Value } from '../../server/properties.ts';

export type { ObjectPermission, Property, Value };
export interface Stage { id: string; pipeline_id: string; name: string; probability: number; state: 'open' | 'won' | 'lost' }
export interface Pipeline { id: string; object_type_id: string; name: string; stages: Stage[] }
export interface TypeInfo { id: string; key: string; singular: string; plural: string; has_pipeline: boolean; properties: Property[] }
export interface Team { id: string; name: string }
export interface User { id: string; name: string; email: string; role_id: string; team_id: string | null; active: boolean; two_step?: boolean }
export interface Role { id: string; name: string; is_admin: boolean; permissions: Record<string, ObjectPermission> }
export interface LinkType { id: string; from_type_id: string; to_type_id: string; label: string; inverse_label: string; has_primary: boolean }
export interface Meta {
  account: { id: string; name: string; currency: string };
  users: User[];
  teams: Team[];
  roles: Role[];
  linkTypes: LinkType[];
  types: TypeInfo[];
  pipelines: Pipeline[];
  me: { id: string; isAdmin: boolean };
  can: Record<string, ObjectPermission>;
}

export const MetaContext = createContext<{ meta: Meta; reload: () => Promise<void> }>(null!);
export const useMeta = () => useContext(MetaContext).meta;
export const useReloadMeta = () => useContext(MetaContext).reload;

export function useFormat() {
  const meta = useMeta();
  const money = (value: number, whole = true) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency: meta.account.currency, maximumFractionDigits: whole && Number.isInteger(value) ? 0 : 2 }).format(value);
  const user = (id: string | null) => (id ? meta.users.find((u) => u.id === id)?.name ?? 'Unknown user' : 'Nobody');
  const stage = (id: string | null) => meta.pipelines.flatMap((p) => p.stages).find((s) => s.id === id);
  const value = (property: Property, raw: Value | undefined): string => {
    if (raw === null || raw === undefined) return '';
    const label = (v: string) => property.options.find((o) => o.value === v)?.label ?? v;
    if (Array.isArray(raw)) return raw.map(label).join(', ');
    switch (property.type) {
      case 'boolean': return raw ? 'Yes' : 'No';
      case 'currency': return money(Number(raw));
      case 'number': return Number(raw).toLocaleString();
      case 'date': return day(String(raw));
      case 'select': return label(String(raw));
      default: return String(raw);
    }
  };
  return { money, user, stage, value };
}

/** Formats YYYY-MM-DD without shifting it by time zone. */
export const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** A date for tight spaces: leaves out the year unless it is more than about six months away. */
export const shortDay = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  const far = Math.abs(date.getTime() - Date.now()) > 180 * 86400_000;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(far ? { year: 'numeric' } : {}), timeZone: 'UTC' });
};
/** When something changed, for lists: the time if it was today, otherwise the date. */
export const lately = (iso: string) => {
  const date = new Date(iso);
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shortDay(local.toISOString().slice(0, 10));
};
/** How long ago a contact was, in days. Older than a month shows the date instead. */
export const ago = (iso: string) => {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(new Date(iso))) / 86400_000);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days <= 30 ? `${days} days ago` : lately(iso);
};
/** Whole days past a YYYY-MM-DD date. Zero or less means it is not late. */
export const daysLate = (iso: string | null | undefined) => (iso ? Math.round((Date.parse(today()) - Date.parse(iso)) / 86400_000) : 0);
/** Turns YYYY-MM into a month's name. */
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const moment = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
export function duration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
  const hours = Math.floor(seconds / 3600);
  return hours >= 1 ? `${hours} hour${hours === 1 ? '' : 's'}` : 'under an hour';
}

const phone = matchMedia('(max-width: 699px)');
const watchPhone = (changed: () => void) => { phone.addEventListener('change', changed); return () => phone.removeEventListener('change', changed); };
/** True on phone widths, where a whole row opens its record instead of each cell being editable. */
export const useNarrow = () => useSyncExternalStore(watchPhone, () => phone.matches);

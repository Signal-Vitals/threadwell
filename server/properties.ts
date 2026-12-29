import { badRequest } from './errors.ts';

export type PropertyType =
  | 'text' | 'longtext' | 'number' | 'currency' | 'date' | 'boolean'
  | 'select' | 'multiselect' | 'email' | 'phone' | 'url';
export const propertyTypes: PropertyType[] = [
  'text', 'longtext', 'number', 'currency', 'date', 'boolean', 'select', 'multiselect', 'email', 'phone', 'url'];
export interface Option { value: string; label: string }
export interface Property {
  id: string;
  key: string;
  label: string;
  type: PropertyType;
  options: Option[];
  is_unique: boolean;
  is_required: boolean;
  is_builtin: boolean;
  archived: boolean;
}
export type Value = string | number | boolean | string[] | null;
export type DateOrder = 'ymd' | 'dmy' | 'mdy';

export const isNumeric = (type: PropertyType) => type === 'number' || type === 'currency';

function parseDate(text: string, order: DateOrder) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/.exec(text);
  const slashed = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  let parts: number[] | null = null;
  if (iso) parts = [+iso[1], +iso[2], +iso[3]];
  else if (slashed && order === 'dmy') parts = [+slashed[3], +slashed[2], +slashed[1]];
  else if (slashed && order === 'mdy') parts = [+slashed[3], +slashed[1], +slashed[2]];
  if (!parts) return null;
  const [year, month, day] = parts;
  const date = new Date(Date.UTC(year, month - 1, day));
  // Rejects dates such as 31 February, which Date would roll forward.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Checks one value and returns the form it is stored in. Empty input becomes null. */
export function parseValue(property: Property, input: unknown, dateOrder: DateOrder = 'ymd'): Value {
  const fail = (problem: string) => badRequest(`${property.label} ${problem}.`, { field: property.key });
  if (input === null || input === undefined || input === '') return null;

  if (property.type === 'boolean') {
    if (typeof input === 'boolean') return input;
    const text = String(input).trim().toLowerCase();
    if (['true', 'yes', '1', 'y'].includes(text)) return true;
    if (['false', 'no', '0', 'n'].includes(text)) return false;
    throw fail('must be yes or no');
  }
  if (isNumeric(property.type)) {
    const number = typeof input === 'number' ? input : Number(String(input).replace(/[\s,$€£]/g, '') || NaN);
    if (!Number.isFinite(number)) throw fail('must be a number');
    // Totals of larger numbers would lose their cents, and at the extreme would not fit at all.
    if (Math.abs(number) > 1e13) throw fail('is too large');
    return number;
  }
  const match = (raw: unknown) => {
    const text = String(raw).trim().toLowerCase();
    const option = property.options.find((o) => o.value.toLowerCase() === text || o.label.toLowerCase() === text);
    if (!option) throw fail(`has no option called "${String(raw).trim()}"`);
    return option.value;
  };
  if (property.type === 'multiselect') {
    const list = (Array.isArray(input) ? input : String(input).split(';')).filter((v) => String(v).trim() !== '');
    return list.length ? [...new Set(list.map(match))] : null;
  }
  if (typeof input === 'object') throw fail('must be a single value');
  const text = String(input).trim();
  if (text === '') return null;
  if (text.length > (property.type === 'longtext' ? 50_000 : 1_000)) throw fail('is too long');

  switch (property.type) {
    case 'select':
      return match(text);
    case 'date': {
      const date = parseDate(text, dateOrder);
      if (!date) throw fail('must be a real date, such as 2026-03-31');
      return date;
    }
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw fail('must be an email address');
      return text.toLowerCase();
    case 'url': {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
      // Only web addresses: a stored javascript: link would run when someone clicked it.
      if (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) throw fail('must be a web address');
      return url;
    }
    default:
      return property.key === 'domain'
        ? text.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')
        : text;
  }
}

export function parseOptions(input: unknown): Option[] {
  if (!Array.isArray(input) || input.length === 0) throw badRequest('Add at least one option.');
  const options: Option[] = input.map((item) => {
    const label = String((item as Option)?.label ?? item ?? '').trim();
    if (!label) throw badRequest('Options cannot be blank.');
    const value = String((item as Option)?.value ?? '') || label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '') || label;
    return { value, label };
  });
  if (new Set(options.map((o) => o.value)).size !== options.length) throw badRequest('Two options have the same name.');
  return options;
}

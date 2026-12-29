import { parse } from 'csv-parse/sync';
import { badRequest, conflict, forbidden, HttpError } from './errors.ts';
import { insertLink } from './links.ts';
import { permissionFor, scopeSql, type Context } from './permissions.ts';
import { parseValue, type DateOrder, type Property, type Value } from './properties.ts';
import { createRecord, loadType, orderSql, updateRecord, whereSql, type ListQuery, type TypeInfo } from './records.ts';

const maxRows = 10_000;
const maxColumns = 300;
const tooWide = () => badRequest(`Import up to ${maxColumns} columns at a time.`);
// Each import holds a database connection for its whole run, so a few must not use them all up.
const maxImports = 3;
let importing = 0;
/** Import target that finds or creates a company by name and links the contact or deal to it. */
const companyTarget = '_company';

export function readCsv(text: unknown) {
  if (typeof text !== 'string' || !text.trim()) throw badRequest('The file is empty.');
  let rows: string[][];
  const firstLine = text.split(/\r?\n/, 1)[0];
  const count = (mark: string) => firstLine.split(mark).length;
  const delimiter = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
  if (count(delimiter) > maxColumns) throw tooWide();
  try {
    rows = parse(text, { bom: true, delimiter, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch (error) {
    throw badRequest(`The file could not be read as CSV: ${(error as Error).message}`);
  }
  const [headers, ...data] = rows;
  if (!headers || !data.length) throw badRequest('The file needs a header row and at least one row of data.');
  if (headers.length > maxColumns) throw tooWide();
  if (data.length > maxRows) throw badRequest(`Import up to ${maxRows.toLocaleString('en')} rows at a time. This file has ${data.length.toLocaleString('en')}.`);
  return { headers, data };
}

const simplify = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const aliases: Record<string, string[]> = {
  first_name: ['firstname', 'givenname'], last_name: ['lastname', 'surname', 'familyname'],
  email: ['emailaddress', 'mail'], phone: ['phonenumber', 'telephone', 'mobile'], job_title: ['title', 'position', 'role'],
  domain: ['companydomainname', 'companydomain'], close_date: ['closedate', 'expectedclosedate'], amount: ['value', 'dealvalue', 'dealamount'],
  employees: ['numberofemployees'], country: ['countryregion'], name: ['companyname', 'dealname'],
  website: ['websiteurl', 'url'],
};

export function previewImport(type: TypeInfo, text: unknown) {
  const { headers, data } = readCsv(text);
  const taken = new Set<string>();
  const mapping = headers.map((header) => {
    const plain = simplify(header);
    const property = type.properties.find((p) => !p.archived && !taken.has(p.key) &&
      (simplify(p.label) === plain || simplify(p.key) === plain || aliases[p.key]?.includes(plain)));
    const target = property?.key
      ?? (type.key !== 'company' && !taken.has(companyTarget) && ['company', 'companyname', 'organisation', 'organization', 'associatedcompany'].includes(plain) ? companyTarget : null);
    if (target) taken.add(target);
    return target;
  });
  return { headers, mapping, sample: data.slice(0, 5), rows: data.length };
}

export async function runImport(ctx: Context, type: TypeInfo, body: any) {
  if (!permissionFor(ctx, type.key).create) throw forbidden();
  const free = (await ctx.db.query('SELECT pg_try_advisory_xact_lock(727276, hashtext($1)) AS free', [ctx.accountId])).rows[0].free;
  if (!free || importing >= maxImports) throw conflict('Another import is still running. Try again when it finishes.');
  importing++;
  try { return await importRows(ctx, type, body); } finally { importing--; }
}

async function importRows(ctx: Context, type: TypeInfo, body: any) {
  const { headers, data } = readCsv(body?.text);
  const mapping: (string | null)[] = Array.isArray(body.mapping) ? body.mapping : [];
  if (mapping.length !== headers.length) throw badRequest('Match the columns to fields first.');
  const used = mapping.filter(Boolean);
  if (!used.length) throw badRequest('Match at least one column to a field.');
  if (new Set(used).size !== used.length) throw badRequest('Two columns are matched to the same field.');
  const dateOrder: DateOrder = ['ymd', 'dmy', 'mdy'].includes(body.dateOrder) ? body.dateOrder : 'ymd';
  const targets = mapping.map((key): Property | typeof companyTarget | null => {
    if (!key || (key === companyTarget && type.key !== 'company')) return key as typeof companyTarget | null;
    const property = type.properties.find((p) => p.key === key && !p.archived);
    if (!property) throw badRequest(`There is no field called "${key}".`);
    return property;
  });
  const uniqueKeys = type.properties.filter((p) => p.is_unique && used.includes(p.key)).map((p) => p.key);

  const result = { created: 0, updated: 0, unchanged: 0, companiesCreated: 0, errors: [] as { row: number; message: string }[], failed: 0 };
  for (const [index, cells] of data.entries()) {
    // Each row succeeds or fails alone, so one bad row does not lose the rest.
    await ctx.db.query('SAVEPOINT import_row');
    try {
      const values: Record<string, Value> = {};
      let companyName = '';
      targets.forEach((target, column) => {
        const cell = cells[column] ?? '';
        if (!target || cell === '') return;
        if (target === companyTarget) companyName = cell.slice(0, 1000);
        else values[target.key] = parseValue(target, cell, dateOrder);
      });
      const existing = await findExisting(ctx, type, uniqueKeys, values);
      let id = existing;
      let changed = false;
      if (existing) changed = await updateRecord(ctx, type, existing, { properties: values }, 'import');
      else id = await createRecord(ctx, type, { properties: values }, 'import');
      const madeCompany = companyName ? await linkCompany(ctx, type, id!, companyName) : false;
      await ctx.db.query('RELEASE SAVEPOINT import_row');
      if (!existing) result.created++;
      else if (changed) result.updated++;
      else result.unchanged++;
      if (madeCompany) result.companiesCreated++;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      await ctx.db.query('ROLLBACK TO SAVEPOINT import_row');
      result.failed++;
      // Row 1 is the header, so the first data row is 2, as a spreadsheet shows it.
      if (result.errors.length < 200) result.errors.push({ row: index + 2, message: error.message });
    }
  }
  return result;
}

async function findExisting(ctx: Context, type: TypeInfo, keys: string[], values: Record<string, Value>) {
  for (const key of keys) {
    if (!values[key]) continue;
    const params: unknown[] = [type.id, key, String(values[key]).toLowerCase()];
    const visible = scopeSql(ctx, type.key, 'view', params);
    const found = (await ctx.db.query(
      `SELECT r.id FROM unique_value u JOIN record r ON r.id = u.record_id
       WHERE u.object_type_id = $1 AND u.property_key = $2 AND u.value = $3 AND ${visible}`, params)).rows[0];
    if (found) return found.id as string;
  }
  return null;
}

async function linkCompany(ctx: Context, type: TypeInfo, recordId: string, name: string) {
  const company = await loadType(ctx, 'company');
  const params: unknown[] = [company.id, name];
  const visible = scopeSql(ctx, 'company', 'view', params);
  let id = (await ctx.db.query(
    `SELECT r.id FROM record r WHERE r.object_type_id = $1 AND lower(r.name) = lower($2) AND r.archived_at IS NULL AND ${visible}
     ORDER BY r.created_at LIMIT 1`, params)).rows[0]?.id as string | undefined;
  const created = !id;
  id ??= await createRecord(ctx, company, { properties: { name } }, 'import');
  const linkType = (await ctx.db.query('SELECT id, has_primary FROM link_type WHERE from_type_id = $1 AND to_type_id = $2 LIMIT 1',
    [type.id, company.id])).rows[0];
  await insertLink(ctx, linkType, recordId, id);
  return created;
}

function csvCell(value: unknown) {
  let text = value === null || value === undefined ? '' : String(value);
  // Spreadsheets run cells starting with these marks as formulas. Plain numbers and phone numbers are safe.
  if (/^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && !/^[+-][\d\s().-]*$/.test(text))) text = `'${text}`;
  return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function exportCsv(ctx: Context, type: TypeInfo, query: ListQuery) {
  const params: unknown[] = [];
  const where = whereSql(ctx, type, query, params);
  const order = orderSql(type, query.sort, params);
  const rows = (await ctx.db.query(
    `SELECT r.id, r.properties, r.created_at, u.name AS owner, s.name AS stage FROM record r
     LEFT JOIN app_user u ON u.id = r.owner_id LEFT JOIN stage s ON s.id = r.stage_id
     WHERE ${where} ORDER BY ${order} LIMIT 100000`, params)).rows;
  const properties = type.properties.filter((p) => !p.archived);
  const show = (p: Property, value: Value | undefined) => {
    const label = (v: string) => p.options.find((o) => o.value === v)?.label ?? v;
    if (Array.isArray(value)) return value.map(label).join(';');
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    return p.type === 'select' && value ? label(String(value)) : value;
  };
  const lines = [
    ['Record ID', ...properties.map((p) => p.label), ...(type.has_pipeline ? ['Stage'] : []), 'Owner', 'Created'],
    ...rows.map((r) => [r.id, ...properties.map((p) => show(p, r.properties[p.key])), ...(type.has_pipeline ? [r.stage] : []),
      r.owner, r.created_at.toISOString()]),
  ];
  return '\uFEFF' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

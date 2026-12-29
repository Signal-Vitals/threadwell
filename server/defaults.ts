import type { Db } from './db.ts';
import type { ObjectPermission } from './permissions.ts';
import type { PropertyType } from './properties.ts';

interface Field { key: string; label: string; type: PropertyType; options?: string[]; unique?: true; required?: true }

const lifecycle: Field = {
  key: 'lifecycle', label: 'Relationship', type: 'select',
  options: ['Subscriber', 'Lead', 'Qualified lead', 'In a deal', 'Customer', 'Advocate', 'Other'],
};

const types: { key: string; singular: string; plural: string; name: string[]; pipeline?: true; fields: Field[] }[] = [
  {
    key: 'contact', singular: 'Contact', plural: 'Contacts', name: ['first_name', 'last_name'],
    fields: [
      { key: 'first_name', label: 'First name', type: 'text' },
      { key: 'last_name', label: 'Last name', type: 'text' },
      { key: 'email', label: 'Email', type: 'email', unique: true },
      { key: 'phone', label: 'Phone', type: 'phone' },
      { key: 'job_title', label: 'Job title', type: 'text' },
      lifecycle,
      { key: 'outreach', label: 'Outreach status', type: 'select', options: ['Not started', 'Trying to reach', 'Talking', 'Not now', 'Not a fit'] },
      { key: 'came_from', label: 'Came from', type: 'select', options: ['Search', 'AI assistant', 'Ads', 'Social', 'Referral', 'Email', 'Event', 'Direct', 'Other'] },
      { key: 'city', label: 'City', type: 'text' },
      { key: 'country', label: 'Country', type: 'text' },
    ],
  },
  {
    key: 'company', singular: 'Company', plural: 'Companies', name: ['name'],
    fields: [
      { key: 'name', label: 'Company name', type: 'text', required: true },
      { key: 'domain', label: 'Domain', type: 'text', unique: true },
      { key: 'website', label: 'Website', type: 'url' },
      { key: 'phone', label: 'Phone', type: 'phone' },
      { key: 'industry', label: 'Industry', type: 'text' },
      lifecycle,
      { key: 'employees', label: 'Employees', type: 'number' },
      { key: 'annual_revenue', label: 'Annual revenue', type: 'currency' },
      { key: 'city', label: 'City', type: 'text' },
      { key: 'country', label: 'Country', type: 'text' },
    ],
  },
  {
    key: 'deal', singular: 'Deal', plural: 'Deals', name: ['name'], pipeline: true,
    fields: [
      { key: 'name', label: 'Deal name', type: 'text', required: true },
      { key: 'amount', label: 'Amount', type: 'currency' },
      { key: 'close_date', label: 'Close date', type: 'date' },
      { key: 'kind', label: 'Business type', type: 'select', options: ['New business', 'Existing customer'] },
      { key: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High'] },
      { key: 'next_step', label: 'Next step', type: 'text' },
      { key: 'outcome_reason', label: 'Reason won or lost', type: 'longtext' },
      { key: 'description', label: 'Description', type: 'longtext' },
    ],
  },
];

const stages: [string, number, 'open' | 'won' | 'lost'][] = [
  ['New', 10, 'open'], ['Discovery', 25, 'open'], ['Proposal', 50, 'open'], ['Negotiation', 75, 'open'],
  ['Won', 100, 'won'], ['Lost', 0, 'lost'],
];

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
const everyType = (permission: ObjectPermission) => Object.fromEntries(types.map((t) => [t.key, permission]));

/** Fills a new account. Expects app.account_id to be set already. Returns the administrator role. */
export async function createDefaults(db: Db): Promise<string> {
  const role = async (name: string, isAdmin: boolean, permission: ObjectPermission) =>
    (await db.query('INSERT INTO role (name, is_admin, permissions) VALUES ($1, $2, $3) RETURNING id',
      [name, isAdmin, everyType(permission)])).rows[0].id as string;
  const adminRole = await role('Administrator', true, { view: 'all', edit: 'all', delete: 'all', create: true, unassigned: true });
  await role('Member', false, { view: 'all', edit: 'team', delete: 'own', create: true, unassigned: true });
  await role('Read only', false, { view: 'all', edit: 'none', delete: 'none', create: false, unassigned: true });

  const ids: Record<string, string> = {};
  for (const [position, type] of types.entries()) {
    ids[type.key] = (await db.query(
      `INSERT INTO object_type (key, singular, plural, name_properties, has_pipeline, position)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [type.key, type.singular, type.plural, type.name, type.pipeline ?? false, position])).rows[0].id;
    for (const [index, field] of type.fields.entries()) {
      await db.query(
        `INSERT INTO property (object_type_id, key, label, type, options, is_unique, is_required, is_builtin, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8)`,
        [ids[type.key], field.key, field.label, field.type,
          JSON.stringify((field.options ?? []).map((label) => ({ value: slug(label), label }))),
          field.unique ?? false, field.required ?? false, index]);
    }
  }
  const links: [string, string, string, string, boolean][] = [
    ['contact', 'company', 'Works at', 'People', true],
    ['deal', 'company', 'Company', 'Deals', true],
    ['deal', 'contact', 'People', 'Deals', false],
    ['company', 'company', 'Parent company', 'Subsidiaries', true],
  ];
  for (const [from, to, label, inverse, primary] of links) {
    await db.query(
      'INSERT INTO link_type (from_type_id, to_type_id, label, inverse_label, has_primary) VALUES ($1, $2, $3, $4, $5)',
      [ids[from], ids[to], label, inverse, primary]);
  }
  const pipeline = (await db.query(`INSERT INTO pipeline (object_type_id, name) VALUES ($1, 'Sales') RETURNING id`, [ids.deal])).rows[0].id;
  for (const [position, [name, probability, state]] of stages.entries()) {
    await db.query('INSERT INTO stage (pipeline_id, name, probability, state, position) VALUES ($1, $2, $3, $4, $5)',
      [pipeline, name, probability, state, position]);
  }
  return adminRole;
}

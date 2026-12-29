// Creates a demo account with made-up people and companies. Refuses to touch an install already in use.
import { randomBytes } from 'node:crypto';
import { createAccount, loadContext } from './auth.ts';
import { addActivity } from './activities.ts';
import { asAccount, asSystem, pool } from './db.ts';
import { insertLink } from './links.ts';
import { migrate } from './migrate.ts';
import { createRecord, loadType, updateRecord } from './records.ts';

await migrate();
const password = process.env.DEMO_PASSWORD ?? randomBytes(9).toString('base64url');
const email = 'demo@example.com';
const { accountId, userId } = await asSystem(async (db) => {
  if ((await db.query('SELECT 1 FROM account LIMIT 1')).rowCount) throw new Error('This database already has an account, so no demo data was added.');
  return createAccount(db, { company: 'Harbour Studio', currency: 'AUD', email, name: 'Demo Admin', password });
});

const companies = [
  ['Blue Gum Dental', 'bluegumdental.example', 'Health', 'Brisbane'], ['Kestrel Freight', 'kestrelfreight.example', 'Logistics', 'Perth'],
  ['Saltbush Kitchen', 'saltbushkitchen.example', 'Hospitality', 'Adelaide'], ['Tern & Tide Surf', 'ternandtide.example', 'Retail', 'Byron Bay'],
  ['Wattle Legal', 'wattlelegal.example', 'Legal', 'Sydney'], ['Ironbark Joinery', 'ironbarkjoinery.example', 'Construction', 'Hobart'],
];
const people = [
  ['Priya', 'Nair', 'Practice manager'], ['Tom', 'Okafor', 'Operations lead'], ['Elena', 'Rossi', 'Owner'], ['Kai', 'Tanaka', 'Marketing lead'],
  ['Grace', 'Whitlock', 'Partner'], ['Sam', 'Petrov', 'Director'],
];
// Title, amount, how many stages in, which company, days until it closes, days since the last call, next step and when it is due.
const deals: [string, number, number, number, number, number, string, number][] = [
  ['Website rebuild', 18500, 2, 0, 9, 3, 'Send proposal', -1], ['Booking system', 32000, 3, 1, 22, 0, 'Follow up on quote', 2],
  ['Menu and ordering', 9400, 1, 2, 27, 5, 'Book a workshop', 1], ['Online store', 24800, 0, 3, 36, 4, 'First call', 3],
  ['Client portal', 41000, 1, 4, 45, 12, 'Check in', 4], ['Quote calculator', 7600, 4, 5, 0, 8, '', 0],
  ['Loyalty cards', 8700, 3, 3, 14, 1, 'Send contract', 1], ['Intake forms', 12300, 2, 4, 30, 2, 'Wait for reply', 5],
  ['Showroom site', 15900, 2, 5, 50, 9, 'Check in', 6], ['Driver app', 56000, 1, 1, 62, 6, 'Book a workshop', 7],
  ['Gift vouchers', 5400, 0, 2, 55, 2, 'First call', 8],
];

await asAccount(accountId, async (db) => {
  const ctx = await loadContext(db, accountId, userId);
  const [contact, company, deal] = [await loadType(ctx, 'contact'), await loadType(ctx, 'company'), await loadType(ctx, 'deal')];
  const linkTypes = (await db.query('SELECT id, from_type_id, to_type_id, has_primary FROM link_type')).rows;
  const kind = (from: string, to: string) => linkTypes.find((l) => l.from_type_id === from && l.to_type_id === to);
  const stages = (await db.query('SELECT id FROM stage ORDER BY position')).rows.map((r) => r.id as string);
  const soon = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  const clients: { companyId: string; contactId: string; first: string }[] = [];
  for (const [i, [name, domain, industry, city]] of companies.entries()) {
    const [first, last, job] = people[i];
    const lifecycle = i === 5 ? 'customer' : 'in_a_deal';
    const companyId = await createRecord(ctx, company, { properties: { name, domain, industry, city, country: 'Australia', lifecycle } }, 'demo');
    const contactId = await createRecord(ctx, contact, {
      properties: { first_name: first, last_name: last, job_title: job, email: `${first.toLowerCase()}@${domain}`, lifecycle, came_from: ['search', 'referral', 'ai_assistant'][i % 3] },
    }, 'demo');
    await insertLink(ctx, kind(contact.id, company.id), contactId, companyId);
    clients.push({ companyId, contactId, first });
  }
  for (const [title, amount, stage, client, closes, called, next, due] of deals) {
    const { companyId, contactId, first } = clients[client];
    const dealId = await createRecord(ctx, deal, { properties: { name: title, amount, close_date: soon(closes), kind: 'new_business' } }, 'demo');
    for (let s = 1; s <= stage; s++) await updateRecord(ctx, deal, dealId, { stageId: stages[s] }, 'demo');
    await insertLink(ctx, kind(deal.id, company.id), dealId, companyId);
    await insertLink(ctx, kind(deal.id, contact.id), dealId, contactId);
    await addActivity(ctx, deal, dealId, {
      kind: 'call', subject: 'First call', body: `${first} wants to be live within the quarter and asked for a fixed price.`, at: new Date(Date.now() - called * 86400_000),
    });
    if (next) await addActivity(ctx, deal, dealId, { kind: 'task', subject: next, dueOn: soon(due) });
  }
});
console.log(`Demo account ready. Sign in as ${email} with the password ${password}`);
await pool.end();

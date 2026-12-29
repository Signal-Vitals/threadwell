// Opens every screen of the demo account at four sizes. Fails if a page scrolls sideways, or a control is too small to tap.
//   Run "npm run seed" with DEMO_PASSWORD set, start the server, then run this with the same DEMO_PASSWORD.
//   Also uses BASE_URL, CHROME_PATH and SCREENSHOTS, like smoke.ts.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const shots = process.env.SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const sizes = [
  { name: 'desktop', width: 1680, height: 950 }, { name: 'laptop', width: 1280, height: 720 },
  { name: 'tablet', width: 820, height: 1180, touch: true }, { name: 'phone', width: 375, height: 760, touch: true },
  { name: 'small-phone', width: 320, height: 640, touch: true },
];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : 'chrome', args: ['--no-sandbox'] });
const first = await browser.newContext();
const signIn = await first.request.post(`${base}/api/auth/login`, { data: { email: 'demo@example.com', password: process.env.DEMO_PASSWORD }, headers: { origin: base } });
assert.ok(signIn.ok(), 'Could not sign in to the demo account. Is DEMO_PASSWORD set?');
const storageState = await first.storageState();
const firstId = async (type: string) => (await (await first.request.get(`${base}/api/records/${type}`)).json()).rows[0].id;
const paths: [string, string][] = [
  ['home', '/home'], ['contacts', '/contact'], ['companies', '/company'], ['deals', '/deal'], ['deals-by-month', '/deal?by=month'], ['deals-by-owner', '/deal?by=owner'], ['all-deals', '/deal?view=all'], ['board', '/deal/board'], ['tasks', '/tasks'],
  ['add-deal', '/deal?new=1'], ['contact', `/contact/${await firstId('contact')}`], ['deal', `/deal/${await firstId('deal')}`], ['import', '/contact/import'],
  ...['fields', 'pipelines', 'people', 'roles', 'account', 'sign-ins', 'password'].map((t): [string, string] => [`settings-${t}`, `/settings/${t}`]),
];
const problems: string[] = [];
await Promise.all(sizes.map(async (size) => {
  const context = await browser.newContext({ viewport: size, hasTouch: size.touch, isMobile: size.touch, storageState, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${size.name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${size.name}: ${m.text()}`); });
  for (const [name, path] of paths) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    const found = await page.evaluate((touch) => {
      const out: string[] = [];
      const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      if (wide > 0) out.push(`scrolls ${wide}px sideways`);
      if (touch) for (const el of document.querySelectorAll<HTMLElement>('button, .button, select, input:not([type=checkbox]), nav a, summary')) {
        const box = el.getBoundingClientRect();
        if (box.width && (box.height < 40 || box.width < 32)) out.push(`"${el.getAttribute('aria-label') ?? el.textContent}" is only ${Math.round(box.width)} by ${Math.round(box.height)}`);
      }
      return out;
    }, !!size.touch);
    problems.push(...found.map((f) => `${size.name}, ${name}: ${f}`));
    if (shots) await page.screenshot({ path: `${shots}/${size.name}-${name}.png` });
  }
}));

// The parts that only exist on a phone have to work by touch.
const phone = await browser.newContext({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true, storageState });
const page = await phone.newPage();
page.setDefaultTimeout(8000);
await page.goto(`${base}/deal`);
await page.getByRole('row').nth(2).tap({ position: { x: 200, y: 30 } });
await page.getByRole('heading', { name: 'Timeline' }).waitFor();
await page.goto(`${base}/deal/board`);
await page.getByRole('button', { name: /^Proposal/ }).tap();
await page.getByRole('button', { name: /^Proposal/, pressed: true }).waitFor();
await page.waitForTimeout(500);
const left = (await page.getByRole('region', { name: 'Proposal' }).boundingBox())!.x;
assert.ok(left >= 0 && left < 40, `Tapping a stage should bring its column into view, but it is at ${left}`);
await page.getByRole('region', { name: 'Proposal' }).getByRole('link').first().tap();
await page.getByRole('button', { name: 'Details' }).tap();
await page.getByRole('button', { name: 'Edit Amount' }).waitFor();
assert.equal(await page.getByRole('heading', { name: 'Timeline' }).isVisible(), false);
await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Contacts' }).tap();
await page.getByLabel('Sort by').selectOption({ label: 'Name' });
await page.waitForURL(/sort=_name/);
await page.getByLabel('Your account').tap();
await page.getByRole('link', { name: 'Settings' }).tap();
await page.getByRole('heading', { name: 'Settings' }).waitFor();
await browser.close();
assert.deepEqual(problems, []);
console.log(`Checked ${paths.length} screens at ${sizes.length} sizes.`);

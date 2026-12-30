import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import serveStatic from '@fastify/static';
import Fastify, { type FastifyRequest } from 'fastify';
import * as activities from './activities.ts';
import { authRoutes, visitor, withContext } from './auth.ts';
import { config } from './config.ts';
import { exportCsv, previewImport, runImport } from './csv.ts';
import { pool } from './db.ts';
import { HttpError } from './errors.ts';
import { ledger } from './ledger.ts';
import * as links from './links.ts';
import type { Context } from './permissions.ts';
import * as records from './records.ts';
import * as settings from './settings.ts';

export async function buildApp(options: { logger?: boolean } = {}) {
  const app = Fastify({
    // Searches can hold people's names and emails, so logs keep the path only.
    logger: options.logger ? { serializers: { req: (r: any) => ({ method: r.method, url: r.url?.split('?')[0], ip: r.ip }) } } : false,
    trustProxy: (_address: string, hop: number) => hop < config.trustProxy, bodyLimit: 1024 * 1024, requestTimeout: 120_000,
    // Keeps one value per name, so code can rely on getting text.
    routerOptions: { querystringParser: (text) => Object.fromEntries(new URLSearchParams(text)) },
  });
  await app.register(cookie);

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      ...(config.secureCookies ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    // Browsers send Origin with cross-site writes. Refusing a mismatch stops other sites acting as the user.
    if (['GET', 'HEAD'].includes(request.method)) return;
    if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'This request came from another site.');
    const origin = request.headers.origin;
    if (origin) {
      const host = URL.canParse(origin) ? new URL(origin).host : '';
      if (host !== request.host) throw new HttpError(403, 'This request came from another site.');
    }
  });

  app.setErrorHandler((error: any, request, reply) => {
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message, ...error.details });
    if (error.statusCode === 413) return reply.code(413).send({ error: 'That is too large to send.' });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: 'That request could not be read.' });
    // PostgreSQL's class 22: a value it cannot hold, such as the year 0 or a null character.
    if (/^22...$/.test(error.code ?? '')) return reply.code(400).send({ error: 'One of those values cannot be saved. Check numbers and dates.' });
    if (error.code === '57014' || /timeout exceeded when trying to connect/.test(error.message)) {
      request.log.warn(error);
      return reply.code(503).send({ error: 'The server is busy. Try again in a minute.' });
    }
    request.log.error(error);
    if (!options.logger) console.error(error);
    return reply.code(500).send({ error: 'Something went wrong on the server. Nothing was saved.' });
  });

  authRoutes(app);

  type Handler = (ctx: Context, request: { params: any; query: any; body: any }) => Promise<unknown>;
  const handle = (handler: Handler) => (request: FastifyRequest) =>
    withContext(request, async (ctx) => (await handler(ctx, request as any)) ?? { ok: true });

  app.get('/api/health', async () => { await pool.query('SELECT 1'); return { ok: true }; });
  app.get('/api/meta', handle(settings.meta));
  app.get('/api/home', handle(activities.home));
  app.get('/api/tasks', handle((ctx, r) => activities.listTasks(ctx, r.query)));

  const type = (ctx: Context, r: { params: any }) => records.loadType(ctx, r.params.type);
  app.get('/api/records/:type', handle(async (ctx, r) => records.listRecords(ctx, await type(ctx, r), r.query)));
  app.post('/api/records/:type', handle(async (ctx, r) => ({ id: await records.createRecord(ctx, await type(ctx, r), r.body ?? {}) })));
  app.get('/api/records/:type/:id', handle(async (ctx, r) => records.getRecord(ctx, await type(ctx, r), r.params.id)));
  app.patch('/api/records/:type/:id', handle(async (ctx, r) => ({ changed: await records.updateRecord(ctx, await type(ctx, r), r.params.id, r.body ?? {}) })));
  app.delete('/api/records/:type/:id', handle(async (ctx, r) => records.archiveRecord(ctx, await type(ctx, r), r.params.id)));
  app.post('/api/records/:type/:id/restore', handle(async (ctx, r) => records.restoreRecord(ctx, await type(ctx, r), r.params.id)));
  app.get('/api/records/:type/:id/timeline', handle(async (ctx, r) => records.timeline(ctx, await type(ctx, r), r.params.id)));
  app.post('/api/records/:type/:id/activities', handle(async (ctx, r) => ({ id: await activities.addActivity(ctx, await type(ctx, r), r.params.id, r.body) })));
  app.get('/api/records/:type/:id/links', handle(async (ctx, r) => links.listLinks(ctx, await type(ctx, r), r.params.id)));
  app.post('/api/records/:type/:id/links', handle(async (ctx, r) => links.addLink(ctx, await type(ctx, r), r.params.id, r.body)));
  app.delete('/api/records/:type/:id/links/:link', handle(async (ctx, r) => links.removeLink(ctx, await type(ctx, r), r.params.id, r.params.link)));
  app.post('/api/records/:type/:id/links/:link/primary', handle(async (ctx, r) => links.makePrimary(ctx, await type(ctx, r), r.params.id, r.params.link)));
  app.get('/api/board/:type/:pipeline', handle(async (ctx, r) => records.board(ctx, await type(ctx, r), r.params.pipeline, r.query)));
  app.get('/api/ledger/:type/:pipeline', handle(async (ctx, r) => ledger(ctx, await type(ctx, r), r.params.pipeline, r.query)));

  app.patch('/api/activities/:id', handle((ctx, r) => activities.updateActivity(ctx, r.params.id, r.body)));
  app.delete('/api/activities/:id', handle((ctx, r) => activities.deleteActivity(ctx, r.params.id)));

  const large = { bodyLimit: 15 * 1024 * 1024 };
  app.post('/api/import/:type/preview', large, handle(async (ctx, r) => previewImport(await type(ctx, r), r.body?.text)));
  app.post('/api/import/:type', large, handle(async (ctx, r) => runImport(ctx, await type(ctx, r), r.body)));
  app.get('/api/export/:type', async (request, reply) => {
    const csv = await withContext(request, async (ctx) => exportCsv(ctx, await type(ctx, request as any), request.query as any));
    const name = (request.params as any).type;
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}-export.csv"`).send(csv);
  });

  app.post('/api/settings/properties/:type', handle((ctx, r) => settings.createProperty(ctx, r.params.type, r.body)));
  app.patch('/api/settings/property/:id', handle((ctx, r) => settings.updateProperty(ctx, r.params.id, r.body)));
  app.post('/api/settings/pipelines/:type', handle((ctx, r) => settings.createPipeline(ctx, r.params.type, r.body)));
  app.put('/api/settings/pipeline/:id', handle((ctx, r) => settings.savePipeline(ctx, r.params.id, r.body)));
  app.post('/api/settings/users', handle((ctx, r) => settings.createUser(ctx, r.body)));
  app.patch('/api/settings/users/:id', async (request) => {
    const { id } = request.params as { id: string };
    const { signOut } = await withContext(request, (ctx) => settings.updateUser(ctx, id, request.body, visitor(request)));
    if (signOut) await settings.endSessions(id);
    return { ok: true };
  });
  app.get('/api/settings/sign-ins', handle(settings.signIns));
  app.post('/api/settings/roles', handle((ctx, r) => settings.saveRole(ctx, null, r.body)));
  app.put('/api/settings/roles/:id', handle((ctx, r) => settings.saveRole(ctx, r.params.id, r.body)));
  app.post('/api/settings/teams', handle((ctx, r) => settings.createTeam(ctx, r.body)));
  app.patch('/api/settings/teams/:id', handle((ctx, r) => settings.renameTeam(ctx, r.params.id, r.body)));
  app.delete('/api/settings/teams/:id', handle((ctx, r) => settings.removeTeam(ctx, r.params.id)));
  app.put('/api/settings/account', handle((ctx, r) => settings.updateAccount(ctx, r.body)));

  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const built = existsSync(dist);
  if (built) await app.register(serveStatic, { root: dist });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'There is nothing at that address.' });
    if (built && request.method === 'GET') return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    return reply.code(404).send(built ? 'Not found' : 'Run "npm run build" to build the web app.');
  });
  return app;
}

// Composition root: builds the context and the HTTP server (design §8).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { PlatformId } from '@pulsegrid/shared';
import { DELEGABLE_SCOPES } from '@pulsegrid/shared';
import type { Config } from './config.ts';
import type { Ctx, Mail } from './context.ts';
import { createDb, migrate } from './db/db.ts';
import { Vault } from './lib/crypto.ts';
import { Queue } from './lib/queue.ts';
import { AppError, unauthorized } from './lib/errors.ts';
import { takeToken } from './lib/ratelimit.ts';
import { createAdapters, type Adapters } from './modules/adapters/index.ts';
import { PlatformError } from './modules/adapters/base.ts';
import type { AdapterEnv } from './modules/adapters/types.ts';
import { createProvider } from './modules/auth/oauth.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { readSession, resolveBearer } from './modules/auth/guard.ts';
import { finishOAuth } from './modules/connections.ts';
import { runPreflight } from './modules/preflight.ts';
import * as growth from './modules/growth.ts';
import { followLink } from './modules/links.ts';
import { checkSignature, createStorage, MAX_UPLOAD, type Storage } from './modules/media.ts';
import { paymentProviders } from './modules/billing.ts';
import { mcpHandler } from './modules/mcp.ts';
import { apiRoutes } from './routes/api.ts';
import { consentRoutes } from './routes/consent.ts';
import { openApiDocument } from './routes/openapi.ts';
import { registerHandlers } from './worker-core.ts';

export interface Services { ctx: Ctx; adapters: Adapters; storage: Storage }
export interface Overrides { fetch?: typeof fetch; now?: () => Date; mail?: (m: Mail) => Promise<void>; adapterEnv?: Partial<AdapterEnv> }

export async function createServices(config: Config, o: Overrides = {}): Promise<Services> {
  const db = await createDb(config.databaseUrl, config.embeddedDbDir);
  await migrate(db, config.databaseUrl);
  const now = o.now ?? (() => new Date());
  let mail = o.mail;
  if (!mail) {
    if (config.smtpUrl) {
      const nodemailer = await import('nodemailer');
      const transport = nodemailer.createTransport(config.smtpUrl);
      mail = async m => { await transport.sendMail({ from: config.mailFrom, ...m }); };
    } else if (config.env !== 'production') {
      // Development: no mail server, so print the message (sign-in codes included).
      mail = async m => console.log(`\n--- email to ${m.to}: ${m.subject} ---\n${m.text}\n---`);
    } else {
      throw new Error('SMTP_URL must be set in production');
    }
  }
  const ctx: Ctx = {
    config, db, now, mail, vault: new Vault(config.masterKey), queue: new Queue(db, now), fetch: o.fetch ?? fetch,
    live: new EventEmitter().setMaxListeners(0),
  };
  const adapters = createAdapters(ctx, o.adapterEnv);
  const storage = await createStorage(ctx);
  registerHandlers(ctx, adapters, storage);
  return { ctx, adapters, storage };
}

export async function buildApp({ ctx, adapters, storage }: Services): Promise<FastifyInstance> {
  const { config } = ctx;
  const app = Fastify({ logger: false, trustProxy: config.env === 'production', bodyLimit: 8 * 1024 * 1024, genReqId: () => Math.random().toString(36).slice(2, 12) });
  const provider = await createProvider(ctx);
  const oauth = provider.callback();
  const origin = new URL(config.baseUrl).origin;

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1 }, throwFileSizeLimit: true });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_r, body, done) => done(null, body));
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => {
    const out: Record<string, string | string[]> = Object.create(null);
    for (const [k, v] of new URLSearchParams(body as string)) out[k] = k in out ? ([] as string[]).concat(out[k]!, v) : v;
    done(null, out);
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id).header('x-content-type-options', 'nosniff').header('referrer-policy', 'strict-origin-when-cross-origin').header('x-frame-options', 'DENY');
    if (config.baseUrl.startsWith('https://')) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    // CSRF: cookie-authenticated writes must come from our own pages.
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const path = req.url.split('?')[0]!;
    const exempt = path.startsWith('/oauth/') || path.startsWith('/webhooks/') || path === '/mcp' || path === '/auth/social/apple/callback';
    if (unsafe && !exempt && !req.headers.authorization && req.headers.origin && req.headers.origin !== origin) {
      throw new AppError(403, 'bad_origin', 'Cross-site request refused');
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    let status = 500, code = 'internal', message = 'Something went wrong', details: unknown;
    if (err instanceof AppError) ({ status, code, message, details } = err);
    else if (err instanceof z.ZodError) { status = 400; code = 'bad_request'; message = err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '); details = err.issues; }
    else if (err instanceof PlatformError) { status = 502; code = 'platform_error'; message = err.message; }
    else if (err.statusCode && err.statusCode < 500) { status = err.statusCode; code = 'bad_request'; message = err.error_description ?? err.message; }
    else console.error(JSON.stringify({ level: 'error', msg: 'request failed', requestId: req.id, path: req.url.split('?')[0], error: err.message, stack: err.stack }));
    reply.status(status).send({ error: { code, message, details, requestId: req.id } });
  });

  app.get('/healthz', async () => { await ctx.db.query('select 1'); return { ok: true }; });
  app.get('/metrics', async (req, reply) => {
    const expected = config.env_.METRICS_TOKEN;
    if (!expected || req.headers.authorization !== `Bearer ${expected}`) return reply.status(404).send();
    const lines: string[] = [];
    const add = async (metric: string, label: string, sql: string) => {
      for (const r of await ctx.db.many(sql)) lines.push(`${metric}{${label}="${r.k}"} ${r.n}`);
    };
    await add('pulsegrid_jobs', 'status', 'select status as k, count(*) as n from jobs group by status');
    await add('pulsegrid_targets', 'status', 'select platform || \':\' || status as k, count(*) as n from post_targets group by 1');
    await add('pulsegrid_accounts', 'status', 'select status as k, count(*) as n from social_accounts group by status');
    reply.header('content-type', 'text/plain; version=0.0.4');
    return lines.join('\n') + '\n';
  });
  app.get('/openapi.json', async () => openApiDocument(config.baseUrl));

  // ---- OAuth authorization server ----
  const forward = (url?: string) => async (req: any, reply: any) => {
    if (!(await takeToken(ctx.db, `oauth-ip:${req.ip}`, 120, 60_000, ctx.now())).ok) return reply.status(429).send({ error: 'slow_down' });
    reply.hijack();
    if (url) req.raw.url = url;
    // Fastify has already consumed the stream; oidc-provider reads req.body when present.
    if (req.body !== undefined) (req.raw as any).body = req.body;
    await oauth(req.raw, reply.raw);
  };
  app.route({ method: ['GET', 'POST', 'OPTIONS', 'DELETE', 'PUT'], url: '/oauth/*', handler: forward() });
  app.get('/.well-known/openid-configuration', forward());
  app.get('/.well-known/oauth-authorization-server', forward('/.well-known/openid-configuration'));
  const resourceMetadata = async () => ({ resource: `${config.baseUrl}/mcp`, authorization_servers: [config.baseUrl], scopes_supported: DELEGABLE_SCOPES, bearer_methods_supported: ['header'] });
  app.get('/.well-known/oauth-protected-resource', resourceMetadata);
  app.get('/.well-known/oauth-protected-resource/mcp', resourceMetadata);
  consentRoutes(app, ctx, provider);

  // ---- MCP ----
  const mcp = mcpHandler(ctx, adapters, storage);
  const allowedOrigins = new Set([origin, ...(config.env_.MCP_ALLOWED_ORIGINS?.split(',') ?? [])]);
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    handler: async (req, reply) => {
      if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return reply.status(403).send({ error: 'origin_not_allowed' });
      let actor;
      try {
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer ')) throw unauthorized();
        actor = await resolveBearer(ctx, provider, header, req.ip);
        if (!actor.grant) throw unauthorized('Use an API key or an agent token');
      } catch (e: any) {
        reply.header('www-authenticate', `Bearer resource_metadata="${config.baseUrl}/.well-known/oauth-protected-resource/mcp"`);
        return reply.status(e.status ?? 401).send({ error: 'invalid_token', error_description: e.message });
      }
      if (!(await takeToken(ctx.db, `mcp:${actor.grant.id}`, 120, 60_000, ctx.now())).ok) return reply.status(429).header('retry-after', 30).send({ error: 'rate_limited' });
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== 'content-length') headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const request = new Request(`${config.baseUrl}/mcp`, { method: req.method, headers, body: req.method === 'POST' ? JSON.stringify(req.body) : undefined });
      const res = await mcp(request, actor, req.body);
      reply.status(res.status);
      res.headers.forEach((v, k) => { reply.header(k, v); });
      return reply.send(res.body ? Readable.fromWeb(res.body as any) : null);
    },
  });

  // ---- Sign-in, platform OAuth callbacks, media ----
  authRoutes(app, ctx);
  app.get('/connections/:platform/callback', async (req, reply) => {
    const { platform } = req.params as { platform: PlatformId };
    const q = req.query as { code?: string; state?: string; error?: string };
    const back = (params: Record<string, string>) => reply.redirect(`/connections?${new URLSearchParams(params)}`);
    const session = await readSession(ctx, req);
    if (!session) return reply.redirect('/login');
    if (q.error || !q.code || !q.state) return back({ error: q.error ?? 'Connection was cancelled' });
    try {
      const saved = await finishOAuth(ctx, adapters, session.userId, platform, q.code, q.state);
      for (const a of saved) {
        const row = await ctx.db.one('select workspace_id from social_accounts where id = $1', [a.id]);
        await runPreflight(ctx, adapters, row!.workspace_id, a.id).catch(() => null);
      }
      return back({ connected: String(saved.length) });
    } catch (e: any) {
      return back({ error: e.message });
    }
  });

  app.get('/media/:id/:variant', async (req, reply) => {
    const { id: mediaId, variant } = req.params as { id: string; variant: string };
    const { exp, sig } = req.query as { exp?: string; sig?: string };
    if (!exp || !sig || !checkSignature(ctx, mediaId, variant, exp, sig)) return reply.status(403).send({ error: 'expired_or_invalid' });
    const m = await ctx.db.one('select * from media_assets where id = $1', [mediaId]);
    const key = variant === 'thumb' ? m?.thumb_key : m?.storage_key;
    if (!key) return reply.status(404).send();
    reply.header('content-type', variant === 'thumb' ? 'image/jpeg' : m.mime_type).header('cache-control', 'private, max-age=3600').header('accept-ranges', 'bytes');
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && variant !== 'thumb') {
      const size = Number(m.size_bytes);
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
      if (start > end) return reply.status(416).send();
      reply.status(206).header('content-range', `bytes ${start}-${end}/${size}`).header('content-length', end - start + 1);
      return reply.send(await storage.stream(key, { start, end }));
    }
    return reply.send(await storage.stream(key));
  });

  // ---- Inbound payment webhooks need the raw bytes for signature checks ----
  await app.register(async scope => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_r, body, done) => done(null, body));
    scope.post('/webhooks/:provider', async (req, reply) => {
      const provider = paymentProviders(ctx)[(req.params as any).provider as 'razorpay' | 'stripe'];
      if (!provider) return reply.status(404).send();
      await provider.handleWebhook(req.body as Buffer, req.headers as any);
      return { ok: true };
    });
  });

  // ---- Public: demo requests and the customer photo page. No sign-in, so each is rate limited. ----
  app.post('/public/demo', async req => { await growth.requestDemo(ctx, req.ip, growth.demoRequest.parse(req.body ?? {})); return { ok: true }; });
  app.get('/l/:code', async (req, reply) => {
    const url = await followLink(ctx, (req.params as any).code, { method: req.method, agent: req.headers['user-agent'] });
    // Not cached, so every visit is counted and a deleted link stops working.
    return url ? reply.header('cache-control', 'no-store').redirect(url) : reply.redirect('/');
  });
  app.get('/public/share/:token', async req => {
    const p = await growth.sharePage(ctx, (req.params as any).token);
    return { name: p.name, message: p.message };
  });
  app.post('/public/share/:token', async req => {
    if (!req.isMultipart()) throw new AppError(400, 'bad_request', 'No photo');
    const file = await req.file({ limits: { fileSize: growth.MAX_PHOTO } });
    if (!file) throw new AppError(400, 'bad_request', 'No photo');
    const value = (name: string) => String((file.fields[name] as any)?.value ?? '');
    await growth.receivePhoto(ctx, storage, req.ip, (req.params as any).token, await file.toBuffer(), { handle: value('handle'), note: value('note'), consent: value('consent') });
    return { ok: true };
  });

  await app.register(async scope => apiRoutes(scope, ctx, { provider, adapters, storage }), { prefix: '/api/v1' });

  // ---- Web app (single-page) ----
  const web = resolve(config.env_.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  if (existsSync(web)) {
    await app.register(fastifyStatic, { root: web, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      const api = /^\/(api|auth|oauth|webhooks|public|media\/|mcp)/.test(req.url) && !req.url.startsWith('/auth/verify');
      if (req.method !== 'GET' || api) return reply.status(404).send({ error: { code: 'not_found', message: 'Not found', requestId: req.id } });
      return reply.sendFile('index.html');
    });
  }
  return app;
}

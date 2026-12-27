// REST API /api/v1: the same API serves the web app, mobile app, SDK, CLI and third parties (design §7).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Provider from 'oidc-provider';
import { z } from 'zod';
import { videoRequestSchema, videoSeriesSchema, capabilitiesFor, DELEGABLE_SCOPES, PLATFORM_IDS, ROLES, postInputSchema, setupSchema, type Scope } from '@pulsegrid/shared';
import type { Actor, Ctx } from '../context.ts';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.ts';
import { id } from '../lib/crypto.ts';
import { takeToken } from '../lib/ratelimit.ts';
import { requireHuman, requireScope, requireSteppedUp, resolveActor } from '../modules/auth/guard.ts';
import * as agents from '../modules/agents.ts';
import * as analytics from '../modules/analytics.ts';
import * as billing from '../modules/billing.ts';
import * as connections from '../modules/connections.ts';
import * as events from '../modules/events.ts';
import * as inbox from '../modules/inbox.ts';
import * as media from '../modules/media.ts';
import * as posts from '../modules/posts.ts';
import { deletePublished, editPublished } from '../modules/published.ts';
import { runPreflight } from '../modules/preflight.ts';
import { listQuotas } from '../modules/quota.ts';
import { createFeed, deleteFeed, listFeeds } from '../modules/feeds.ts';
import { createRule, deleteRule, listRules, RULE_ACTIONS, RULE_METRICS } from '../modules/automations.ts';
import * as tools from '../modules/tools.ts';
import * as growth from '../modules/growth.ts';
import { createLink, deleteLink, linkInput, listLinks } from '../modules/links.ts';
import { createKeywordReply, deleteKeywordReply, keywordInput, listKeywordReplies } from '../modules/replies.ts';
import * as videos from '../modules/videos.ts';
import * as uploads from '../modules/uploads.ts';
import * as workspaces from '../modules/workspaces.ts';
import { refreshPostStatus } from '../modules/publisher.ts';
import type { Adapters } from '../modules/adapters/index.ts';

declare module 'fastify' { interface FastifyRequest { actor: Actor } }

const PLAN_RATE: Record<string, number> = { free: 120, pro: 600, business: 3000 };

export function apiRoutes(app: FastifyInstance, ctx: Ctx, deps: { provider: Provider; adapters: Adapters; storage: media.Storage }) {
  const { provider, adapters, storage } = deps;

  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    req.actor = await resolveActor(ctx, provider, req);
    const plan = (await ctx.db.one<{ plan_id: string }>('select plan_id from workspaces where id = $1', [req.actor.workspaceId]))?.plan_id ?? 'free';
    const max = PLAN_RATE[plan] ?? 120;
    const r = await takeToken(ctx.db, `api:${req.actor.workspaceId}:${req.actor.id}`, max, 60_000, ctx.now());
    reply.header('x-ratelimit-limit', max).header('x-ratelimit-remaining', r.remaining);
    if (!r.ok) {
      reply.header('retry-after', Math.ceil(r.retryAfterMs / 1000));
      throw new AppError(429, 'rate_limited', 'Rate limit exceeded');
    }
    if (req.actor.type !== 'user') {
      await billing.planLimit(ctx, req.actor.workspaceId, 'apiCallsPerMonth');
      await billing.recordUsage(ctx, req.actor.workspaceId, 'api_call', 1);
    }
  });

  const P = <T extends string>(req: FastifyRequest, name: T) => (req.params as Record<T, string>)[name];
  const Q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;
  const body = <S extends z.ZodType>(req: FastifyRequest, schema: S): z.output<S> => schema.parse(req.body ?? {});
  const scope = (req: FastifyRequest, s: Scope) => { requireScope(req.actor, s); return req.actor; };
  /** Making videos spends the workspace's AI allowance, so a person with edit rights asks for it. */
  const videoMaker = (req: FastifyRequest) => { const actor = scope(req, 'media'); requireHuman(actor, 'owner', 'admin', 'editor'); return actor; };
  const human = (req: FastifyRequest) => { requireHuman(req.actor); return req.actor; };
  const manager = (req: FastifyRequest) => { requireHuman(req.actor, 'owner', 'admin'); return req.actor; };
  const writer = (req: FastifyRequest) => { if (req.actor.role === 'viewer') throw forbidden('Viewers cannot make changes'); return req.actor; };
  const key = (req: FastifyRequest) => req.headers['idempotency-key'] as string | undefined;

  /** Sensitive actions: a person, in the web app, recently confirmed (design §5.2). */
  async function steppedUp(req: FastifyRequest) {
    human(req);
    if (req.headers.authorization) throw forbidden('Do this in the web app');
    await requireSteppedUp(ctx, req);
  }

  // ---- Me and workspaces ----
  app.get('/me', async req => {
    const u = await ctx.db.one('select id, email, name, totp_enabled from users where id = $1', [req.actor.userId]);
    return { user: { id: u.id, email: u.email, name: u.name, totpEnabled: u.totp_enabled }, workspaceId: req.actor.workspaceId, role: req.actor.role, scopes: req.actor.scopes, workspaces: req.actor.type === 'user' ? await workspaces.myWorkspaces(ctx, req.actor.userId) : [] };
  });
  app.get('/platforms', async req => { scope(req, 'read'); return connections.platformCatalog(ctx, adapters); });

  app.get('/platforms/:platform/capabilities', async req => {
    scope(req, 'read');
    const platform = PLATFORM_IDS.find(p => p === P(req, 'platform'));
    if (!platform) throw notFound('Platform');
    return capabilitiesFor(platform);
  });
  app.get('/quotas', async req => listQuotas(ctx, scope(req, 'read').workspaceId));

  // ---- Connections ----
  app.post('/connections/:id/preflight', async req => { writer(req); return runPreflight(ctx, adapters, scope(req, 'read').workspaceId, P(req, 'id')); });
  app.get('/accounts', async req => connections.listAccounts(ctx, scope(req, 'read').workspaceId));
  app.post('/accounts/:platform', async req => {
    const actor = manager(req); await steppedUp(req);
    const saved = await connections.connectWithCredentials(ctx, adapters, actor, P(req, 'platform') as any, body(req, z.record(z.string(), z.string())));
    // The connection stands even if a check cannot run now.
    for (const a of saved) a.preflight = await runPreflight(ctx, adapters, actor.workspaceId, a.id).catch(() => null);
    return saved;
  });
  app.post('/accounts/:platform/oauth', async req => {
    const actor = manager(req); await steppedUp(req);
    return connections.startOAuth(ctx, adapters, actor, P(req, 'platform') as any);
  });
  app.delete('/accounts/:id', async req => { await connections.disconnect(ctx, manager(req), P(req, 'id')); return { ok: true }; });

  // ---- Grow: customer photos, brand voice, locations ----
  app.get('/share-link', async req => growth.uploadLink(ctx, scope(req, 'read').workspaceId));
  app.put('/share-link', async req => growth.createUploadLink(ctx, manager(req), body(req, z.object({ message: z.string().max(300).default('') })).message));
  app.delete('/share-link', async req => { await growth.removeUploadLink(ctx, manager(req)); return { ok: true }; });
  app.get('/customer-photos', async req => growth.customerPhotos(ctx, scope(req, 'read').workspaceId));
  app.get('/brand-voice', async req => growth.brandVoice(ctx, scope(req, 'read').workspaceId));
  app.put('/brand-voice', async req => { await growth.setBrandVoice(ctx, human(req), body(req, z.object({ text: z.string().max(4000) })).text); return { ok: true }; });
  app.get('/setup', async req => growth.setup(ctx, scope(req, 'read').workspaceId));
  app.put('/setup', async req => growth.saveSetup(ctx, human(req), body(req, setupSchema)));
  app.get('/locations', async req => growth.locations(ctx, human(req).userId));

  // ---- Media ----
  app.get('/media', async req => media.listMedia(ctx, scope(req, 'read').workspaceId, Number(Q(req).limit ?? 50), Q(req).cursor));
  app.post('/media', async req => {
    const actor = scope(req, 'media');
    writer(req);
    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) throw badRequest('No file');
      return media.upload(ctx, storage, actor, file.filename, await file.toBuffer(), (file.fields.folder as any)?.value ?? '');
    }
    return media.uploadFromUrl(ctx, storage, actor, body(req, z.object({ url: z.url() })).url);
  });
  app.post('/media/:id/variants', async req => {
    writer(req);
    const b = body(req, z.object({ ratio: z.enum(['1:1', '4:5', '9:16', '16:9']), focalX: z.number().min(0).max(1).optional(), focalY: z.number().min(0).max(1).optional() }));
    return media.crop(ctx, storage, scope(req, 'media'), P(req, 'id'), b.ratio, b.focalX, b.focalY);
  });
  app.delete('/media/:id', async req => { writer(req); await media.deleteMedia(ctx, storage, scope(req, 'media'), P(req, 'id')); return { ok: true }; });
  app.post('/uploads', async req => {
    const actor = scope(req, 'media');
    const b = body(req, z.object({ filename: z.string(), size: z.number(), folder: z.string().max(80).default('') }));
    return uploads.beginUpload(ctx, actor, b.filename, b.size, b.folder);
  });
  app.get('/uploads/:id', async req => uploads.uploadStatus(ctx, scope(req, 'media'), P(req, 'id')));
  app.put('/uploads/:id', { bodyLimit: 16 * 1024 * 1024 }, async req => {
    if (!Buffer.isBuffer(req.body)) throw badRequest('Send the chunk as application/octet-stream');
    return uploads.appendChunk(ctx, storage, scope(req, 'media'), P(req, 'id'), Number(Q(req).offset ?? 0), req.body);
  });

  // ---- Posts ----
  app.get('/posts', async req => posts.listPosts(ctx, scope(req, 'read').workspaceId, { ...Q(req), limit: Number(Q(req).limit ?? 30) }));
  app.get('/posts/:id', async req => posts.getPost(ctx, scope(req, 'read').workspaceId, P(req, 'id')));
  app.post('/posts/validate', async req => posts.validatePost(ctx, scope(req, 'read'), body(req, postInputSchema)));
  app.post('/posts', async req => {
    const actor = scope(req, 'draft'); writer(req);
    const input = body(req, postInputSchema);
    return agents.idempotent(ctx, actor, key(req), input, () => posts.createPost(ctx, actor, input));
  });
  app.put('/posts/:id', async req => {
    const actor = scope(req, 'draft'); writer(req);
    const current = await posts.getPost(ctx, actor.workspaceId, P(req, 'id'));
    if (!['draft', 'pending_approval'].includes(current.status)) scope(req, 'publish');
    return posts.updatePost(ctx, actor, P(req, 'id'), body(req, postInputSchema));
  });
  app.post('/posts/:id/publish', async req => {
    const actor = scope(req, 'publish'); writer(req);
    const b = body(req, z.object({ at: z.iso.datetime({ offset: true }).optional() }));
    return agents.idempotent(ctx, actor, key(req), { id: P(req, 'id'), ...b }, () => posts.publishPost(ctx, actor, P(req, 'id'), b.at ? new Date(b.at) : undefined));
  });
  app.post('/posts/:id/submit', async req => { writer(req); return posts.submitForApproval(ctx, scope(req, 'draft'), P(req, 'id')); });
  app.post('/posts/:id/cancel', async req => { writer(req); return posts.cancelPost(ctx, scope(req, 'publish'), P(req, 'id')); });
  app.delete('/posts/:id', async req => { writer(req); await posts.deletePost(ctx, scope(req, 'draft'), P(req, 'id')); return { ok: true }; });
  app.post('/posts/:id/targets/:targetId/retry', async req => { writer(req); return posts.retryTarget(ctx, scope(req, 'publish'), P(req, 'id'), P(req, 'targetId')); });
  app.post('/posts/:id/targets/:targetId/resume', async req => { writer(req); return posts.retryTarget(ctx, scope(req, 'publish'), P(req, 'id'), P(req, 'targetId')); });
  app.put('/posts/:id/targets/:targetId/remote', async req => {
    writer(req);
    const b = body(req, z.object({ text: z.string().max(70000), position: z.number().int().min(0).optional() }));
    return editPublished(ctx, adapters, scope(req, 'publish'), P(req, 'id'), P(req, 'targetId'), b.text, b.position);
  });
  app.delete('/posts/:id/targets/:targetId/remote', async req => { writer(req); return deletePublished(ctx, adapters, scope(req, 'publish'), P(req, 'id'), P(req, 'targetId')); });
  app.post('/posts/:id/targets/:targetId/posted', async req => {
    writer(req);
    return posts.markPosted(ctx, scope(req, 'publish'), P(req, 'id'), P(req, 'targetId'), body(req, z.object({ url: z.string().optional() })).url, postId => refreshPostStatus(ctx, postId));
  });
  /** Bulk scheduling: rows of { text, scheduledAt, accountIds }. */
  app.post('/posts/bulk', async req => {
    const actor = scope(req, 'publish'); writer(req);
    const { rows } = body(req, z.object({ rows: z.array(z.object({ text: z.string(), scheduledAt: z.iso.datetime({ offset: true }), accountIds: z.array(z.string()).min(1) })).min(1).max(200) }));
    const results = [];
    for (const [index, r] of rows.entries()) {
      try {
        const p = await posts.createPost(ctx, actor, { text: r.text, targets: r.accountIds.map(accountId => ({ accountId })), scheduledAt: r.scheduledAt });
        const out = await posts.publishPost(ctx, actor, p.id, new Date(r.scheduledAt));
        results.push({ index, postId: p.id, approvalRequired: out.approvalRequired });
      } catch (e: any) {
        results.push({ index, error: e.message });
      }
    }
    return { results };
  });

  // ---- Approvals (people only) ----
  app.get('/approvals', async req => posts.listApprovals(ctx, scope(req, 'read').workspaceId));
  app.post('/approvals/:id', async req => {
    const b = body(req, z.object({ approve: z.boolean(), comment: z.string().max(1000).optional() }));
    await posts.decideApproval(ctx, req.actor, P(req, 'id'), b.approve, b.comment, (messageId, ok) => inbox.onReplyDecision(ctx, req.actor.workspaceId, messageId, ok));
    return { ok: true };
  });

  // ---- Templates ----
  app.get('/templates', async req => ctx.db.many('select id, name, body, kind from templates where workspace_id = $1 order by name', [scope(req, 'read').workspaceId]));
  app.post('/templates', async req => {
    const actor = scope(req, 'draft'); writer(req);
    const b = body(req, z.object({ name: z.string().min(1).max(100), body: z.string().max(20000), kind: z.enum(['post', 'reply', 'brand_voice', 'signature']).default('post') }));
    const templateId = id('tpl');
    await ctx.db.query('insert into templates (id, workspace_id, name, body, kind) values ($1,$2,$3,$4,$5)', [templateId, actor.workspaceId, b.name, b.body, b.kind]);
    return { id: templateId };
  });
  app.delete('/templates/:id', async req => {
    writer(req);
    await ctx.db.query('delete from templates where id = $1 and workspace_id = $2', [P(req, 'id'), scope(req, 'draft').workspaceId]);
    return { ok: true };
  });

  // ---- Channel sets and feeds ----
  app.get('/sets', async req => (await ctx.db.many('select id, name, account_ids from channel_sets where workspace_id = $1 order by name', [scope(req, 'read').workspaceId]))
    .map(s => ({ id: s.id, name: s.name, accountIds: s.account_ids })));
  app.post('/sets', async req => {
    const actor = scope(req, 'draft'); writer(req);
    const b = body(req, z.object({ name: z.string().trim().min(1).max(60), accountIds: z.array(z.string()).min(1).max(100) }));
    const own = await ctx.db.many('select id from social_accounts where workspace_id = $1', [actor.workspaceId]);
    const ids = b.accountIds.filter(a => own.some(o => o.id === a));
    if (!ids.length) throw badRequest('Choose at least one connected account');
    const setId = id('set');
    await ctx.db.query('insert into channel_sets (id, workspace_id, name, account_ids) values ($1,$2,$3,$4)', [setId, actor.workspaceId, b.name, JSON.stringify(ids)]);
    return { id: setId };
  });
  app.delete('/sets/:id', async req => {
    writer(req);
    await ctx.db.query('delete from channel_sets where id = $1 and workspace_id = $2', [P(req, 'id'), scope(req, 'draft').workspaceId]);
    return { ok: true };
  });
  app.get('/feeds', async req => listFeeds(ctx, scope(req, 'read').workspaceId));
  app.post('/feeds', async req => {
    const b = body(req, z.object({
      url: z.string().url().max(2000), accountIds: z.array(z.string()).min(1).max(20),
      template: z.string().min(1).max(2000).default('{title}\n\n{link}'), mode: z.enum(['draft', 'publish']).default('draft'),
    }));
    return createFeed(ctx, scope(req, 'draft'), b);
  });
  app.delete('/feeds/:id', async req => { await deleteFeed(ctx, scope(req, 'draft'), P(req, 'id')); return { ok: true }; });

  // ---- Automations ----
  app.get('/links', async req => listLinks(ctx, scope(req, 'read').workspaceId));
  app.post('/links', async req => createLink(ctx, human(req), body(req, linkInput)));
  app.delete('/links/:id', async req => { await deleteLink(ctx, human(req), P(req, 'id')); return { ok: true }; });
  app.get('/keyword-replies', async req => listKeywordReplies(ctx, adapters, scope(req, 'read').workspaceId));
  app.post('/keyword-replies', async req => createKeywordReply(ctx, manager(req), body(req, keywordInput)));
  app.delete('/keyword-replies/:id', async req => { await deleteKeywordReply(ctx, manager(req), P(req, 'id')); return { ok: true }; });
  app.get('/automations', async req => listRules(ctx, scope(req, 'read').workspaceId));
  app.post('/automations', async req => {
    const b = body(req, z.object({
      name: z.string().trim().min(1).max(80), metric: z.enum(RULE_METRICS), threshold: z.number().int().min(1).max(1e9), action: z.enum(RULE_ACTIONS),
      text: z.string().max(5000).default(''), accountIds: z.array(z.string()).max(50).default([]), targetAccountIds: z.array(z.string()).max(20).default([]),
      mode: z.enum(['draft', 'publish']).default('draft'),
    }));
    return createRule(ctx, scope(req, 'draft'), b);
  });
  app.delete('/automations/:id', async req => { await deleteRule(ctx, scope(req, 'draft'), P(req, 'id')); return { ok: true }; });

  // ---- Videos ----
  app.get('/videos', async req => videos.listVideos(ctx, scope(req, 'read').workspaceId));
  app.get('/videos/setup', async req => videos.videoSetup(ctx, scope(req, 'read').workspaceId));
  app.get('/videos/planned', async req => videos.plannedVideos(ctx, scope(req, 'read').workspaceId, Q(req).from, Q(req).to));
  app.post('/videos', async req => videos.createVideo(ctx, videoMaker(req), body(req, videoRequestSchema)));
  app.post('/videos/example', async req => videos.createExample(ctx, videoMaker(req)));
  app.post('/videos/:id/retry', async req => { await videos.retryVideo(ctx, videoMaker(req), P(req, 'id')); return { ok: true }; });
  app.delete('/videos/:id', async req => { await videos.deleteVideo(ctx, videoMaker(req), P(req, 'id')); return { ok: true }; });
  app.get('/video-series', async req => videos.listSeries(ctx, scope(req, 'read').workspaceId));
  app.post('/video-series', async req => videos.createSeries(ctx, scope(req, 'draft'), body(req, videoSeriesSchema)));
  app.put('/video-series/:id', async req => { await videos.switchSeries(ctx, scope(req, 'draft'), P(req, 'id'), body(req, z.object({ enabled: z.boolean() })).enabled); return { ok: true }; });
  app.delete('/video-series/:id', async req => { await videos.deleteSeries(ctx, scope(req, 'draft'), P(req, 'id')); return { ok: true }; });

  // ---- Outside tools ----
  const toolKind = (req: FastifyRequest) => {
    const kind = tools.TOOL_KINDS.find(k => k === P(req, 'kind'));
    if (!kind) throw notFound('Tool');
    return kind;
  };
  app.get('/tools', async req => tools.listTools(ctx, scope(req, 'read').workspaceId));
  app.get('/tools/available', async req => { scope(req, 'read'); return tools.availableTools(ctx); });
  app.put('/tools/:kind', async req => {
    const b = body(req, z.object({ apiKey: z.string().min(8).max(500), domain: z.string().max(200).optional() }));
    if (toolKind(req) === 'gemini') { requireHuman(req.actor, 'owner', 'admin'); await videos.testKey(ctx, b.apiKey); }
    await tools.saveTool(ctx, scope(req, 'draft'), toolKind(req), b.apiKey, b.domain);
    return { ok: true };
  });
  app.delete('/tools/:kind', async req => { await tools.removeTool(ctx, scope(req, 'draft'), toolKind(req)); return { ok: true }; });
  app.post('/tools/shorten', async req => {
    const actor = scope(req, 'draft'); writer(req);
    return tools.shorten(ctx, actor.workspaceId, body(req, z.object({ text: z.string().max(70000) })).text);
  });
  app.get('/tools/hubspot/posts', async req => tools.hubspotPosts(ctx, scope(req, 'draft').workspaceId));
  app.get('/tools/reelfarm/videos', async req => tools.reelfarmVideos(ctx, scope(req, 'media').workspaceId));
  app.post('/tools/heygen/videos', async req => tools.heygenCreate(ctx, scope(req, 'media'), body(req, z.object({ prompt: z.string().trim().min(1).max(16000) })).prompt));
  app.get('/tools/heygen/videos/:id', async req => tools.heygenStatus(ctx, scope(req, 'media').workspaceId, P(req, 'id')));

  // ---- Inbox ----
  app.get('/inbox', async req => inbox.listThreads(ctx, scope(req, 'inbox.read'), Q(req)));
  app.get('/inbox/:id', async req => inbox.getThread(ctx, scope(req, 'inbox.read'), P(req, 'id')));
  app.patch('/inbox/:id', async req => {
    writer(req);
    await inbox.updateThread(ctx, scope(req, 'inbox.draft'), P(req, 'id'), body(req, z.object({
      status: z.enum(['open', 'closed', 'hidden', 'snoozed']).optional(), assigneeId: z.string().nullable().optional(),
      labels: z.array(z.string().max(50)).max(20).optional(), snoozedUntil: z.iso.datetime({ offset: true }).optional(),
    })));
    return { ok: true };
  });
  app.post('/inbox/:id/reply', async req => {
    writer(req);
    const b = body(req, z.object({ body: z.string().max(5000), draft: z.boolean().default(false) }));
    const actor = scope(req, b.draft ? 'inbox.draft' : 'inbox.reply');
    return agents.idempotent(ctx, actor, key(req), b, () => inbox.createReply(ctx, actor, P(req, 'id'), b.body, b.draft));
  });
  app.post('/replies/:id/send', async req => { writer(req); human(req); await inbox.retryReply(ctx, scope(req, 'inbox.reply'), P(req, 'id')); return { ok: true }; });
  app.get('/inbox-rules', async req => ctx.db.many('select id, name, conditions, actions from inbox_rules where workspace_id = $1 order by created_at', [scope(req, 'inbox.read').workspaceId]));
  app.post('/inbox-rules', async req => {
    const actor = manager(req);
    const b = body(req, z.object({
      name: z.string().min(1),
      conditions: z.object({ platform: z.string().optional(), contains: z.array(z.string()).optional(), author: z.string().optional() }),
      actions: z.object({ label: z.string().optional(), assigneeId: z.string().optional(), close: z.boolean().optional(), hide: z.boolean().optional() }),
    }));
    const ruleId = id('rul');
    await ctx.db.query('insert into inbox_rules (id, workspace_id, name, conditions, actions) values ($1,$2,$3,$4,$5)', [ruleId, actor.workspaceId, b.name, b.conditions, b.actions]);
    return { id: ruleId };
  });
  app.delete('/inbox-rules/:id', async req => { await ctx.db.query('delete from inbox_rules where id = $1 and workspace_id = $2', [P(req, 'id'), manager(req).workspaceId]); return { ok: true }; });

  // ---- Analytics ----
  app.get('/analytics', async req => analytics.report(ctx, scope(req, 'analytics'), { days: Number(Q(req).days ?? 30), accountId: Q(req).accountId }));
  app.get('/analytics/posts/:id', async req => analytics.postAnalytics(ctx, scope(req, 'analytics').workspaceId, P(req, 'id')));
  app.get('/analytics.csv', async (req, reply) => {
    const out = analytics.toCsv(await analytics.report(ctx, scope(req, 'analytics'), { days: Number(Q(req).days ?? 30) }));
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="analytics.csv"');
    return out;
  });

  // ---- AI and integrations (people only) ----
  const settings = agents.grantSettingsSchema.shape;
  app.get('/agents', async req => ({ grants: await agents.listGrants(ctx, human(req)), scopes: DELEGABLE_SCOPES, mcpUrl: `${ctx.config.baseUrl}/mcp` }));
  app.get('/agents/actions', async req => agents.agentActions(ctx, req.actor, Q(req).grantId));
  app.patch('/agents/:id', async req => {
    await agents.updateGrant(ctx, req.actor, P(req, 'id'), body(req, z.object({
      scopes: settings.scopes.optional(), platformAllowlist: z.array(z.string()).optional(), autonomy: z.string().optional(), limits: z.record(z.string(), z.unknown()).optional(), status: z.enum(['active', 'paused']).optional(),
    })) as any);
    return { ok: true };
  });
  app.delete('/agents/:id', async req => { await agents.revokeGrant(ctx, req.actor, P(req, 'id')); return { ok: true }; });
  app.post('/agents/kill-switch', async req => agents.killSwitch(ctx, req.actor));

  app.post('/api-keys', async req => { await steppedUp(req); return agents.createApiKey(ctx, req.actor, req.body as any); });
  app.post('/service-clients', async req => { await steppedUp(req); return agents.createServiceClient(ctx, req.actor, req.body as any); });

  // ---- Webhooks ----
  app.get('/webhooks', async req => ({
    events: events.WEBHOOK_EVENTS,
    webhooks: await ctx.db.many('select id, url, events, status, created_at from webhooks where workspace_id = $1 order by created_at', [manager(req).workspaceId]),
    deliveries: await ctx.db.many('select id, webhook_id as "webhookId", event_type as type, status, attempts, last_response as response, created_at as at from webhook_deliveries where workspace_id = $1 order by created_at desc limit 50', [req.actor.workspaceId]),
  }));
  app.post('/webhooks', async req => {
    const actor = manager(req);
    const b = body(req, z.object({ url: z.url(), events: z.array(z.string()) }));
    return events.createWebhook(ctx, actor.workspaceId, b.url, b.events);
  });
  app.delete('/webhooks/:id', async req => { await ctx.db.query('delete from webhooks where id = $1 and workspace_id = $2', [P(req, 'id'), manager(req).workspaceId]); return { ok: true }; });
  app.post('/webhooks/deliveries/:id/replay', async req => { await events.replayDelivery(ctx, manager(req).workspaceId, P(req, 'id')); return { ok: true }; });

  // ---- Team ----
  app.get('/members', async req => workspaces.members(ctx, scope(req, 'read').workspaceId));
  app.post('/invites', async req => {
    const b = body(req, z.object({ email: z.email(), role: z.enum(ROLES) }));
    await workspaces.invite(ctx, req.actor, b.email, b.role);
    return { ok: true };
  });
  app.post('/invites/accept', async req => workspaces.acceptInvite(ctx, human(req).userId, body(req, z.object({ token: z.string() })).token));
  app.patch('/members/:id', async req => { await workspaces.setRole(ctx, req.actor, P(req, 'id'), body(req, z.object({ role: z.enum(ROLES) })).role); return { ok: true }; });
  app.delete('/members/:id', async req => { await workspaces.removeMember(ctx, req.actor, P(req, 'id')); return { ok: true }; });

  // ---- Notifications ----
  app.get('/notifications', async req => ctx.db.many(
    'select id, type, payload, read_at as "readAt", created_at as at from notifications where user_id = $1 and workspace_id = $2 order by created_at desc limit 50',
    [human(req).userId, req.actor.workspaceId]));
  app.post('/notifications/read', async req => { await ctx.db.query('update notifications set read_at = $2 where user_id = $1 and read_at is null', [human(req).userId, ctx.now()]); return { ok: true }; });
  app.post('/devices', async req => {
    const actor = human(req);
    const b = body(req, z.object({ platform: z.enum(['ios', 'android']), pushToken: z.string().max(300) }));
    await ctx.db.query('insert into device_tokens (id, user_id, platform, push_token) values ($1,$2,$3,$4) on conflict (push_token) do update set user_id = excluded.user_id',
      [id('dev'), actor.userId, b.platform, b.pushToken]);
    return { ok: true };
  });
  /** Live updates over Server-Sent Events. */
  app.get('/events', async (req, reply) => {
    human(req);
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    reply.raw.write(': connected\n\n');
    const send = (e: unknown) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    ctx.live.on(req.actor.workspaceId, send);
    req.raw.on('close', () => { clearInterval(ping); ctx.live.off(req.actor.workspaceId, send); });
  });

  // ---- Billing ----
  app.get('/billing', async req => billing.billingSummary(ctx, manager(req).workspaceId));
  app.post('/billing/checkout', async req => {
    const actor = manager(req); await steppedUp(req);
    if (!ctx.config.billingEnabled) throw badRequest('Billing is not enabled yet');
    const b = body(req, z.object({ provider: z.enum(['razorpay', 'stripe']), planId: z.enum(['pro', 'business']) }));
    return { url: await billing.paymentProviders(ctx)[b.provider].checkout(actor.workspaceId, b.planId) };
  });

  // ---- Privacy ----
  app.get('/export', async req => workspaces.exportData(ctx, req.actor));
  app.delete('/me', async req => {
    await steppedUp(req);
    await workspaces.deleteAccount(ctx, storage, req.actor.userId);
    return { ok: true };
  });
}

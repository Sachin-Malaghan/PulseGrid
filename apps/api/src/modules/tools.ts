// Outside tools a workspace can connect with its own key: short links (Dub, Short.io), HeyGen, HubSpot and ReelFarm.
import { PAID_TOOLS } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { AppError, badRequest, notFound } from '../lib/errors.ts';
import { call, PlatformError } from './adapters/base.ts';
import type { AdapterEnv } from './adapters/types.ts';
import { requireHuman } from './auth/guard.ts';

export const TOOL_KINDS = ['dub', 'shortio', 'heygen', 'hubspot', 'reelfarm', 'gemini'] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

const env = (ctx: Ctx): AdapterEnv => ({ fetch: ctx.fetch, now: ctx.now, sleep: ms => new Promise(r => setTimeout(r, ms)), env: {} });
const context = (workspaceId: string, kind: ToolKind) => `tool:${workspaceId}:${kind}`;

export const availableTools = (ctx: Ctx) => TOOL_KINDS.filter(k => !PAID_TOOLS.includes(k) || ctx.config.env_.SHOW_PAID_SERVICES === 'true');

export async function listTools(ctx: Ctx, workspaceId: string) {
  return (await ctx.db.many('select kind, meta from workspace_tools where workspace_id = $1 order by kind', [workspaceId])).map(r => ({ kind: r.kind as ToolKind, domain: (r.meta.domain ?? null) as string | null }));
}

export async function saveTool(ctx: Ctx, actor: Actor, kind: ToolKind, apiKey: string, domain?: string) {
  requireHuman(actor, 'owner', 'admin');
  if (!availableTools(ctx).includes(kind)) throw badRequest('That is a paid service and is switched off');
  if (kind === 'shortio' && !domain?.trim()) throw badRequest('Short.io needs your short domain');
  await ctx.db.query(
    `insert into workspace_tools (workspace_id, kind, secret_enc, meta) values ($1,$2,$3,$4)
     on conflict (workspace_id, kind) do update set secret_enc = excluded.secret_enc, meta = excluded.meta`,
    [actor.workspaceId, kind, ctx.vault.encrypt(apiKey.trim(), context(actor.workspaceId, kind)), JSON.stringify(domain?.trim() ? { domain: domain.trim() } : {})]);
  await audit(ctx, actor, 'tool.connected', { kind });
}

export async function removeTool(ctx: Ctx, actor: Actor, kind: ToolKind) {
  requireHuman(actor, 'owner', 'admin');
  await ctx.db.query('delete from workspace_tools where workspace_id = $1 and kind = $2', [actor.workspaceId, kind]);
  await audit(ctx, actor, 'tool.removed', { kind });
}

export async function load(ctx: Ctx, workspaceId: string, kind: ToolKind) {
  const r = await ctx.db.one('select secret_enc, meta from workspace_tools where workspace_id = $1 and kind = $2', [workspaceId, kind]);
  if (!r) throw notFound(`Connect ${kind} first`);
  return { key: ctx.vault.decrypt(r.secret_enc, context(workspaceId, kind)), domain: r.meta.domain as string | undefined };
}

/** Shows the service's own message instead of a generic server error. */
async function ask<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (e) {
    if (e instanceof PlatformError) throw new AppError(502, 'tool_error', e.message);
    throw e;
  }
}

/** Replaces every web address in the text with a short one. */
export async function shorten(ctx: Ctx, workspaceId: string, text: string) {
  const connected = await listTools(ctx, workspaceId);
  const tool = connected.find(t => t.kind === 'dub' || t.kind === 'shortio');
  if (!tool) throw badRequest('Connect Dub or Short.io first, under AI & Integrations');
  const { key, domain } = await load(ctx, workspaceId, tool.kind);
  const found = [...new Set((text.match(/https?:\/\/[^\s<>"']+/g) ?? []).map(u => u.replace(/[).,!?;:]+$/, '')))];
  const urls = found.filter(u => new URL(u).hostname !== (domain ?? 'dub.sh')).slice(0, 10);
  let out = text;
  // Longest first, so one address that starts another is not broken.
  for (const url of urls.sort((a, b) => b.length - a.length)) {
    const short = await ask(async () => tool.kind === 'dub'
      ? (await call(env(ctx), 'https://api.dub.co/links', { bearer: key, json: { url, ...(domain ? { domain } : {}) } })).data.shortLink
      : (await call(env(ctx), 'https://api.short.io/links', { headers: { authorization: key }, json: { originalURL: url, domain } })).data.shortURL);
    if (typeof short !== 'string') throw new AppError(502, 'tool_error', 'The link service did not return a short link');
    out = out.split(url).join(short);
  }
  return { text: out, shortened: urls.length };
}

export async function hubspotPosts(ctx: Ctx, workspaceId: string) {
  const { key } = await load(ctx, workspaceId, 'hubspot');
  const { data } = await ask(() => call(env(ctx), 'https://api.hubapi.com/cms/v3/blogs/posts?state=PUBLISHED&sort=-publishDate&limit=10', { bearer: key }));
  return (data.results ?? []).map((p: any) => ({ title: String(p.name ?? ''), url: String(p.url ?? '') }));
}

export async function reelfarmVideos(ctx: Ctx, workspaceId: string) {
  const { key } = await load(ctx, workspaceId, 'reelfarm');
  const { data } = await ask(() => call(env(ctx), 'https://reel.farm/api/v1/videos?finished=true&limit=20', { bearer: key }));
  return (data.videos ?? []).filter((v: any) => v.video_url && !v.failed).map((v: any) => ({ url: String(v.video_url), createdAt: String(v.created_at), type: String(v.video_type) }));
}

/** Starts a video. This spends the workspace's HeyGen credits, so only a person can ask. */
export async function heygenCreate(ctx: Ctx, actor: Actor, prompt: string) {
  requireHuman(actor, 'owner', 'admin', 'editor');
  const { key } = await load(ctx, actor.workspaceId, 'heygen');
  const { data } = await ask(() => call(env(ctx), 'https://api.heygen.com/v3/models/videos', { headers: { 'x-api-key': key }, json: { mode: 'text_to_video', model: 'heygen-video-1', prompt } }));
  await audit(ctx, actor, 'tool.video_requested', { kind: 'heygen' });
  return { videoId: String(data.data.video_id) };
}

export async function heygenStatus(ctx: Ctx, workspaceId: string, videoId: string) {
  const { key } = await load(ctx, workspaceId, 'heygen');
  const { data } = await ask(() => call(env(ctx), `https://api.heygen.com/v3/models/videos/${encodeURIComponent(videoId)}`, { headers: { 'x-api-key': key } }));
  return { status: String(data.data.status), videoUrl: (data.data.video_url ?? null) as string | null };
}

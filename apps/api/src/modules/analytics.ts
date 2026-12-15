// Metric collection, rollups and reports (design §14). Missing metrics stay null; nothing is invented.
import { PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import type { Actor, Ctx } from '../context.ts';
import type { Job } from '../lib/queue.ts';
import { PlatformError } from './adapters/base.ts';
import type { Adapters } from './adapters/index.ts';
import { getAccountRef, markNeedsReauth } from './connections.ts';
import { notFound } from '../lib/errors.ts';

export function insightsHandler(ctx: Ctx, adapters: Adapters) {
  return async (job: Job) => {
    const t = await ctx.db.one(`select * from post_targets where id = $1 and status = 'published' and external_post_id is not null`, [job.payload.targetId]);
    const adapter = t && adapters[t.platform as PlatformId];
    if (!t || !adapter?.fetchInsights) return;
    try {
      const account = await getAccountRef(ctx, adapters, t.workspace_id, t.social_account_id);
      const m = (await adapter.fetchInsights(account, [t.external_post_id]))[t.external_post_id];
      if (!m) return;
      await ctx.db.query(
        `insert into metrics_raw (post_target_id, workspace_id, captured_at, impressions, reach, likes, comments, shares, clicks, views, platform_specific)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [t.id, t.workspace_id, ctx.now(), m.impressions ?? null, m.reach ?? null, m.likes ?? null, m.comments ?? null, m.shares ?? null, m.clicks ?? null, m.views ?? null, m.platformSpecific ?? {}]);
    } catch (e) {
      if (e instanceof PlatformError && e.kind === 'auth') return markNeedsReauth(ctx, t.social_account_id);
      throw e;
    }
  };
}

export function followersHandler(ctx: Ctx, adapters: Adapters) {
  return async (job: Job) => {
    const a = await ctx.db.one('select * from social_accounts where id = $1', [job.payload.accountId]);
    const adapter = a && adapters[a.platform as PlatformId];
    if (!a || !adapter?.fetchFollowers || a.status === 'needs_reauth') return;
    const followers = await adapter.fetchFollowers(await getAccountRef(ctx, adapters, a.workspace_id, a.id));
    if (followers === undefined || !Number.isFinite(followers)) return;
    await ctx.db.query(
      `insert into metrics_daily (workspace_id, social_account_id, date, followers) values ($1,$2,$3,$4)
       on conflict (social_account_id, date) do update set followers = excluded.followers`,
      [a.workspace_id, a.id, ctx.now().toISOString().slice(0, 10), followers]);
  };
}

const METRICS = ['impressions', 'reach', 'likes', 'comments', 'shares', 'clicks', 'views'] as const;
type Totals = Record<(typeof METRICS)[number], number | null>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

export async function report(ctx: Ctx, actor: Actor, q: { days?: number; accountId?: string } = {}) {
  const days = Math.min(Math.max(q.days ?? 30, 1), 365);
  const since = new Date(ctx.now().getTime() - days * 864e5);
  const rows = await ctx.db.many(
    `select t.id, t.platform, t.social_account_id, a.display_name, t.published_at, t.external_url, p.id as post_id, coalesce(t.text_override, p.base_text) as text, m.*
       from post_targets t join posts p on p.id = t.post_id join social_accounts a on a.id = t.social_account_id
       left join lateral (select impressions, reach, likes, comments, shares, clicks, views, captured_at from metrics_raw r
         where r.post_target_id = t.id order by captured_at desc limit 1) m on true
      where t.workspace_id = $1 and t.status = 'published' and t.published_at >= $2 and ($3::text is null or t.social_account_id = $3)
      order by t.published_at desc limit 1000`,
    [actor.workspaceId, since, q.accountId ?? null]);
  const allowed = actor.grant?.platformAllowlist;

  const posts = rows.filter(r => !allowed?.length || allowed.includes(r.platform)).map(r => {
    const metrics = Object.fromEntries(METRICS.map(k => [k, num(r[k])])) as Totals;
    const engagement = METRICS.filter(k => k === 'likes' || k === 'comments' || k === 'shares').reduce<number | null>((s, k) => add(s, metrics[k]), null);
    const audience = metrics.impressions ?? metrics.views ?? metrics.reach;
    return {
      targetId: r.id, postId: r.post_id, platform: r.platform as PlatformId, accountId: r.social_account_id, accountName: r.display_name,
      publishedAt: new Date(r.published_at).toISOString(), url: r.external_url, text: String(r.text).slice(0, 140), metrics, engagement,
      engagementRate: engagement !== null && audience ? engagement / audience : null,
      capturedAt: r.captured_at ? new Date(r.captured_at).toISOString() : null,
      note: PLATFORMS[r.platform as PlatformId].insights ? null : 'Metrics are not available on this platform',
    };
  });

  const group = (key: (p: (typeof posts)[number]) => string) => {
    const out = new Map<string, { key: string; posts: number; engagement: number | null } & Totals>();
    for (const p of posts) {
      const g = out.get(key(p)) ?? { key: key(p), posts: 0, engagement: null, impressions: null, reach: null, likes: null, comments: null, shares: null, clicks: null, views: null };
      g.posts++;
      g.engagement = add(g.engagement, p.engagement);
      for (const k of METRICS) g[k] = add(g[k], p.metrics[k]);
      out.set(g.key, g);
    }
    return [...out.values()].sort((a, b) => a.key.localeCompare(b.key));
  };

  // Best time: average engagement by UTC weekday and hour, only where we have measurements.
  const slots = new Map<string, { weekday: number; hour: number; total: number; posts: number }>();
  for (const p of posts) {
    if (p.engagement === null) continue;
    const d = new Date(p.publishedAt);
    const key = `${d.getUTCDay()}-${d.getUTCHours()}`;
    const s = slots.get(key) ?? { weekday: d.getUTCDay(), hour: d.getUTCHours(), total: 0, posts: 0 };
    s.total += p.engagement; s.posts++;
    slots.set(key, s);
  }
  const followers = await ctx.db.many(
    'select social_account_id as "accountId", date, followers from metrics_daily where workspace_id = $1 and date >= $2 order by date',
    [actor.workspaceId, since.toISOString().slice(0, 10)]);
  return {
    days, posts,
    byPlatform: group(p => p.platform), byDay: group(p => p.publishedAt.slice(0, 10)),
    bestTimes: [...slots.values()].map(s => ({ weekday: s.weekday, hourUtc: s.hour, avgEngagement: s.total / s.posts, posts: s.posts })).sort((a, b) => b.avgEngagement - a.avgEngagement).slice(0, 5),
    topPosts: [...posts].filter(p => p.engagement !== null).sort((a, b) => b.engagement! - a.engagement!).slice(0, 10),
    followers: followers.filter(f => !q.accountId || f.accountId === q.accountId),
    freshness: posts.map(p => p.capturedAt).filter(Boolean).sort().at(-1) ?? null,
  };
}

export async function postAnalytics(ctx: Ctx, workspaceId: string, postId: string) {
  if (!(await ctx.db.one('select 1 from posts where id = $1 and workspace_id = $2', [postId, workspaceId]))) throw notFound('Post');
  return ctx.db.many(
    `select t.platform, r.captured_at as "capturedAt", r.impressions, r.reach, r.likes, r.comments, r.shares, r.clicks, r.views
       from metrics_raw r join post_targets t on t.id = r.post_target_id where t.post_id = $1 order by r.captured_at`, [postId]);
}

const cell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`; // Spreadsheet formula injection.
  return `"${s.replaceAll('"', '""')}"`;
};
export function toCsv(r: Awaited<ReturnType<typeof report>>) {
  const head = ['publishedAt', 'platform', 'account', 'text', 'url', ...METRICS, 'engagement'];
  return [head.join(','), ...r.posts.map(p => [p.publishedAt, p.platform, p.accountName, p.text, p.url, ...METRICS.map(k => p.metrics[k]), p.engagement].map(cell).join(','))].join('\r\n');
}

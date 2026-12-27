// Wires job handlers and the periodic tasks. Runs inside the API (single server) or as separate processes.
import type { Ctx } from './context.ts';
import type { Adapters } from './modules/adapters/index.ts';
import { PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import type { Storage } from './modules/media.ts';
import { publishHandler, repeatHandler, sweep } from './modules/publisher.ts';
import { inboxSyncHandler, replyHandler } from './modules/inbox.ts';
import { followersHandler, insightsHandler } from './modules/analytics.ts';
import { dispatchOutbox, webhookHandler } from './modules/events.ts';
import { checkFeed } from './modules/feeds.ts';
import { planVideos, workVideos } from './modules/videos.ts';
import { automationHandler, scheduleRuleChecks } from './modules/automations.ts';

export function registerHandlers(ctx: Ctx, adapters: Adapters, storage: Storage) {
  ctx.queue.on('publish', publishHandler(ctx, adapters, storage));
  ctx.queue.on('repeat', repeatHandler(ctx));
  ctx.queue.on('inbox-sync', inboxSyncHandler(ctx, adapters));
  ctx.queue.on('reply', replyHandler(ctx, adapters));
  ctx.queue.on('insights', insightsHandler(ctx, adapters));
  ctx.queue.on('followers', followersHandler(ctx, adapters));
  ctx.queue.on('webhook', webhookHandler(ctx));
  ctx.queue.on('automation', automationHandler(ctx, adapters));
  ctx.queue.on('feed', (p: any) => checkFeed(ctx, p.feedId));
}

async function schedulePolls(ctx: Ctx) {
  const now = ctx.now().getTime();
  const accounts = await ctx.db.many('select id, workspace_id, platform, inbox_synced_at from social_accounts where status not in ($1, $2)', ['needs_reauth', 'sample']);
  for (const a of accounts) {
    const caps = PLATFORMS[a.platform as PlatformId];
    if (caps.inbox && (!a.inbox_synced_at || now - new Date(a.inbox_synced_at).getTime() > 5 * 60_000)) {
      await ctx.queue.add('inbox-sync', { accountId: a.id }, { workspaceId: a.workspace_id, dedupeKey: `inbox:${a.id}`, maxAttempts: 2 });
    }
    // One follower snapshot per account per day; the 'done' row from earlier does not block a new pending one.
    const today = await ctx.db.one('select 1 from metrics_daily where social_account_id = $1 and date = $2', [a.id, ctx.now().toISOString().slice(0, 10)]);
    if (caps.insights && !today) await ctx.queue.add('followers', { accountId: a.id }, { workspaceId: a.workspace_id, dedupeKey: `followers:${a.id}`, maxAttempts: 2 });
  }
}

export async function scheduleFeeds(ctx: Ctx) {
  const due = new Date(ctx.now().getTime() - 15 * 60_000);
  for (const f of await ctx.db.many('select id, workspace_id from feeds where last_checked_at is null or last_checked_at < $1', [due])) {
    await ctx.queue.add('feed', { feedId: f.id }, { workspaceId: f.workspace_id, dedupeKey: `feed:${f.id}`, maxAttempts: 1 });
  }
}

async function housekeeping(ctx: Ctx) {
  const now = ctx.now();
  const ago = (days: number) => new Date(now.getTime() - days * 864e5);
  await ctx.db.query('delete from auth_challenges where expires_at < $1', [now]);
  await ctx.db.query('delete from login_codes where expires_at < $1', [ago(1)]);
  await ctx.db.query('delete from sessions where expires_at < $1', [now]);
  await ctx.db.query('delete from oidc_models where expires_at < $1', [now]);
  await ctx.db.query(`delete from jobs where status = 'done' and run_at < $1`, [ago(7)]);
  await ctx.db.query('delete from outbox where published_at < $1', [ago(30)]);
  await ctx.db.query('delete from idempotency_keys where created_at < $1', [ago(2)]);
  await ctx.db.query(`update inbox_threads set status = 'open', snoozed_until = null where status = 'snoozed' and snoozed_until < $1`, [now]);
}

/** One scheduler tick. Exposed separately so tests can drive time deterministically. */
export async function tick(ctx: Ctx) {
  await sweep(ctx);
  await ctx.queue.drain();
  await dispatchOutbox(ctx);
  await ctx.queue.drain();
}

export function startWorker(ctx: Ctx, storage: Storage) {
  let stopped = false;
  const loop = (name: string, everyMs: number, fn: () => Promise<unknown>) => {
    const run = async () => {
      if (stopped) return;
      try { await fn(); } catch (e: any) { console.error(JSON.stringify({ level: 'error', msg: `${name} failed`, error: e.message })); }
      if (!stopped) setTimeout(run, everyMs).unref();
    };
    setTimeout(run, 500).unref();
  };
  loop('jobs', 1000, () => ctx.queue.drain());
  loop('outbox', 1000, () => dispatchOutbox(ctx));
  loop('sweep', 30_000, () => sweep(ctx));
  loop('polls', 60_000, () => schedulePolls(ctx));
  loop('feeds', 60_000, () => scheduleFeeds(ctx));
  loop('automations', 5 * 60_000, () => scheduleRuleChecks(ctx));
  loop('video plans', 60_000, () => planVideos(ctx));
  // On its own loop, not the queue: filming takes minutes and must not hold up publishing.
  loop('videos', 5000, () => workVideos(ctx, storage));
  loop('housekeeping', 3600_000, () => housekeeping(ctx));
  return () => { stopped = true; };
}

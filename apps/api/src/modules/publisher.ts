// Publishing worker (design §12): rate budgets, retries, duplicate protection, partial success, scheduler sweep.
import { capabilitiesFor, PLATFORMS, validateThread, type PlatformId, type PostStatus } from '@pulsegrid/shared';
import { emit, type Ctx } from '../context.ts';
import { backoffMs, Reschedule, type Job } from '../lib/queue.ts';
import { takeToken } from '../lib/ratelimit.ts';
import { PlatformError } from './adapters/base.ts';
import type { Adapters } from './adapters/index.ts';
import type { PublishInput, PublishResult } from './adapters/types.ts';
import { getAccountRef, markNeedsReauth } from './connections.ts';
import { toMediaFile, type Storage } from './media.ts';
import { planOptions, publishJobKey } from './posts.ts';
import { runPreflight } from './preflight.ts';
import { recordUsage } from './billing.ts';
import { release, reserve, resetsAt } from './quota.ts';
import { ensureTargetSegments, readSegments } from './segments.ts';

/** Per-app budgets per 15 minutes: platforms limit the application, not just each user. */
const BUDGETS: Partial<Record<PlatformId, number>> = { x: 50, youtube: 20, reddit: 60, instagram: 100, linkedin: 150, tiktok: 30 };
const MAX_ATTEMPTS = 5;
const WINDOW = 15 * 60_000;

export function derivePostStatus(all: string[]): PostStatus {
  // Deleted copies no longer count; an edited one is still published.
  const targets = all.filter(s => s !== 'deleted').map(s => (s === 'edited' ? 'published' : s));
  if (all.length && !targets.length) return 'cancelled';
  if (targets.some(s => s === 'publishing' || s === 'queued')) return 'publishing';
  const done = targets.filter(s => s === 'published' || s === 'action_required').length;
  if (done === targets.length) return targets.length ? 'published' : 'draft';
  if (targets.includes('scheduled_on_platform') && targets.every(s => ['scheduled_on_platform', 'published', 'action_required'].includes(s))) return 'scheduled';
  if (done || targets.includes('partial')) return 'partial';
  return targets.every(s => s === 'cancelled') ? 'cancelled' : 'failed';
}

export async function refreshPostStatus(ctx: Ctx, postId: string) {
  await ctx.db.tx(async () => {
    const post = await ctx.db.one('select * from posts where id = $1 for update', [postId]);
    if (!post) return;
    const targets = (await ctx.db.many('select status from post_targets where post_id = $1', [postId])).map(t => t.status);
    const status = derivePostStatus(targets);
    if (status === post.status) return;
    await ctx.db.query('update posts set status = $2, updated_at = $3 where id = $1', [postId, status, ctx.now()]);
    if (status === 'published' || status === 'partial' || status === 'failed') {
      await emit(ctx, post.workspace_id, status === 'failed' ? 'post.failed' : 'post.published', { postId, status });
      if (status === 'published' && post.repeat_every_days) await ctx.queue.add('repeat', { postId }, {
        workspaceId: post.workspace_id, dedupeKey: `repeat:${postId}`, runAt: new Date(new Date(post.scheduled_at ?? ctx.now()).getTime() + post.repeat_every_days * 864e5),
      });
    }
  });
}

async function settle(ctx: Ctx, t: any, status: 'published' | 'partial' | 'failed' | 'action_required' | 'scheduled_on_platform', fields: { result?: PublishResult; error?: string } = {}) {
  await ctx.db.tx(async () => {
    await ctx.db.query(
      `update post_targets set status = $2, external_post_id = $3, external_url = $4, last_error = $5, published_at = $6, send_started_at = case when $2 = 'published' then null else send_started_at end where id = $1`,
      [t.id, status, fields.result?.externalId ?? null, fields.result?.url ?? null, fields.error?.slice(0, 500) ?? null, status === 'published' || status === 'partial' ? ctx.now() : null]);
    const payload = { postId: t.post_id, targetId: t.id, platform: t.platform, error: fields.error };
    await emit(ctx, t.workspace_id, status === 'published' || status === 'scheduled_on_platform' ? 'target.published' : status === 'failed' ? 'target.failed' : status === 'partial' ? 'post.partial' : 'target.action_required', payload);
    if (status === 'published' || status === 'scheduled_on_platform') {
      await recordUsage(ctx, t.workspace_id, 'post_published', 1, t.id);
      for (const hours of [1, 24, 168, 720]) {
        await ctx.queue.add('insights', { targetId: t.id }, { workspaceId: t.workspace_id, runAt: new Date(ctx.now().getTime() + hours * 3600_000), dedupeKey: `insights:${t.id}:${hours}` });
      }
    }
    await refreshPostStatus(ctx, t.post_id);
  });
}

export function publishHandler(ctx: Ctx, adapters: Adapters, storage: Storage) {
  return async (job: Job) => {
    const { targetId, manualRetry } = job.payload;
    const t = await ctx.db.one('select * from post_targets where id = $1', [targetId]);
    // 'publishing' here means an earlier worker died mid-send.
    if (!t || (t.status !== 'queued' && t.status !== 'publishing')) return;
    const post = (await ctx.db.one('select * from posts where id = $1', [t.post_id]))!;
    if (post.status === 'cancelled' || post.status === 'draft' || post.approval_state === 'pending') return;
    const platform = t.platform as PlatformId;
    const adapter = adapters[platform];

    if (PLATFORMS[platform as PlatformId].publish === 'assisted') return settle(ctx, t, 'action_required');

    const budget = BUDGETS[platform];
    if (budget) {
      const r = await takeToken(ctx.db, `platform:${platform}`, budget, WINDOW, ctx.now());
      if (!r.ok) throw new Reschedule(r.retryAfterMs, `${platform} budget exhausted`);
    }

    let sending: any;
    try {
      const account = await getAccountRef(ctx, adapters, t.workspace_id, t.social_account_id);
      const check = validateThread(platform, { segments: await readSegments(ctx, post.id), ...planOptions(t) });
      if (!check.ok) return settle(ctx, t, 'failed', { error: check.errors.join(' ') });
      const thumbId = t.override_payload.thumbnailMediaId;
      const thumb = thumbId ? await ctx.db.one('select * from media_assets where id = $1 and workspace_id = $2', [thumbId, t.workspace_id]) : undefined;
      const parts = await ensureTargetSegments(ctx, t);

      // Full account check before anything is sent. A platform that does not answer is left to the send itself, which can retry.
      if (!parts.some(p => p.status === 'published')) {
        const flight = await runPreflight(ctx, adapters, t.workspace_id, t.social_account_id);
        const blocked = flight.checks.filter(c => !c.ok && ['server', 'real', 'signed_in'].includes(c.id));
        if (blocked.length) return settle(ctx, t, 'failed', { error: blocked.map(c => c.fix ?? c.label).join(' ') });
      }
      const publishAt = t.schedule_mode === 'platform' && post.scheduled_at && new Date(post.scheduled_at) > ctx.now() ? new Date(post.scheduled_at) : undefined;

      for (const [index, part] of parts.entries()) {
        if (part.status === 'published') continue;
        sending = part;
        const previous = parts[index - 1];
        // A first comment on a platform without threads is a comment, not a new post.
        const isComment = index > 0 && part.segment_position === null && !capabilitiesFor(platform).thread.supported;
        const input: PublishInput = {
          contentType: t.content_type, publishAt, poll: index === 0 ? t.override_payload.poll : undefined,
          text: part.text, media: part.media.map((m: { row: any; alt?: string }) => ({ ...toMediaFile(ctx, storage, m.row), alt: m.alt })),
          overrides: t.override_payload, idempotencyKey: part.idempotency_key,
          thumbnail: index === 0 && thumb ? toMediaFile(ctx, storage, thumb) : undefined,
          replyTo: previous ? { rootId: parts[0]!.external_id, parentId: previous.external_id } : undefined,
        };

        // Did an earlier attempt already get through? Look before sending again.
        let result: PublishResult | undefined;
        if (part.send_started_at) {
          const since = new Date(new Date(part.send_started_at).getTime() - 120_000);
          result = isComment ? undefined : await adapter.findRecent?.(account, input, since);
          // A person who retries has been told to check the platform first.
          if (!result && (isComment || (!adapter.findRecent && platform !== 'mastodon')) && !manualRetry) {
            return stop(ctx, t, part, 'Could not confirm whether the post went through. Check the platform before retrying.');
          }
        }
        if (!result) {
          const cost = adapter.quotaCost?.(input) ?? 1;
          if (!(await reserve(ctx, t.workspace_id, platform, t.social_account_id, cost))) {
            const reset = resetsAt(ctx);
            await ctx.db.query(`update post_targets set status = 'queued', last_error = $2 where id = $1`, [t.id, `Daily publishing limit reached. It will be sent after ${reset.toISOString()}.`]);
            throw new Reschedule(reset.getTime() - ctx.now().getTime() + 60_000, 'quota exhausted');
          }
          await ctx.db.tx(async () => {
            await ctx.db.query(`update post_targets set status = 'publishing', attempt_count = attempt_count + 1 where id = $1`, [t.id]);
            await ctx.db.query('update post_target_segments set send_started_at = coalesce(send_started_at, $2) where id = $1', [part.id, ctx.now()]);
            await ctx.db.query(`update posts set status = 'publishing' where id = $1 and status in ('scheduled','pending_approval','failed','partial')`, [post.id]);
          });
          try {
            result = isComment ? await adapter.comment!(account, parts[0]!.external_id, part.text) : await adapter.publish(account, input);
          } catch (e) {
            // An unknown outcome may have been posted, so its quota stays used.
            if (!(e instanceof PlatformError && e.kind === 'ambiguous')) await release(ctx, platform, t.social_account_id, cost);
            throw e;
          }
        }
        part.status = 'published';
        part.external_id = result.externalId;
        part.external_url = result.url ?? null;
        await ctx.db.tx(async () => {
          await ctx.db.query(`update post_target_segments set status = 'published', external_id = $2, external_url = $3, published_at = $4, send_started_at = null, error = null where id = $1`,
            [part.id, result!.externalId, result!.url ?? null, ctx.now()]);
          // Each part of a thread gets its own attempts.
          if (index < parts.length - 1) await ctx.db.query('update post_targets set attempt_count = 0 where id = $1', [t.id]);
        });
      }
      await settle(ctx, t, publishAt ? 'scheduled_on_platform' : 'published', { result: { externalId: parts[0]!.external_id, url: parts[0]!.external_url ?? undefined } });
    } catch (e) {
      if (e instanceof Reschedule) throw e;
      await onFailure(ctx, t, sending, e, adapter.findRecent !== undefined);
    }
  };
}

/** Gives up on a target. If earlier parts of a thread are already out, it is 'partial' and can be resumed. */
async function stop(ctx: Ctx, t: any, part: any, error: string) {
  if (part) await ctx.db.query(`update post_target_segments set status = 'failed', error = $2 where id = $1`, [part.id, error.slice(0, 500)]);
  const first = await ctx.db.one(`select * from post_target_segments where target_id = $1 and position = 0 and status = 'published'`, [t.id]);
  if (first) return settle(ctx, t, 'partial', { error, result: { externalId: first.external_id, url: first.external_url ?? undefined } });
  return settle(ctx, t, 'failed', { error });
}

async function onFailure(ctx: Ctx, t: any, part: any, e: unknown, canVerify: boolean) {
  const kind = e instanceof PlatformError ? e.kind : 'transient';
  const message = e instanceof Error ? e.message : String(e);
  const attempts = (await ctx.db.one('select attempt_count from post_targets where id = $1', [t.id]))!.attempt_count;
  // Errors known to happen before anything was created clear the marker.
  const clear = async () => { if (part) await ctx.db.query('update post_target_segments set send_started_at = null where id = $1', [part.id]); };

  if (kind === 'auth') {
    await markNeedsReauth(ctx, t.social_account_id);
    await clear();
    return stop(ctx, t, part, `Reconnect this account. ${message}`);
  }
  if (kind === 'permanent') { await clear(); return stop(ctx, t, part, message); }
  if (kind === 'ambiguous' && !canVerify) return stop(ctx, t, part, `${message}. It may have been posted: check the platform before retrying.`);
  if (kind !== 'ambiguous') await clear();
  if (attempts >= MAX_ATTEMPTS) return stop(ctx, t, part, message);
  const wait = kind === 'rate_limit' ? (e as PlatformError).retryAfterMs ?? 60_000 : backoffMs(Math.max(1, attempts));
  await ctx.db.query(`update post_targets set status = 'queued', last_error = $2 where id = $1`, [t.id, message.slice(0, 500)]);
  throw new Reschedule(wait, message);
}

/** Re-queue due targets that lost their job, so a queue mishap cannot silently drop posts. */
export async function sweep(ctx: Ctx) {
  // Posts a platform was holding are live once their time has passed.
  const held = await ctx.db.many(
    `update post_targets t set status = 'published', published_at = p.scheduled_at from posts p
      where p.id = t.post_id and t.status = 'scheduled_on_platform' and p.scheduled_at <= $1 returning t.post_id`, [ctx.now()]);
  for (const h of held) await refreshPostStatus(ctx, h.post_id);

  const due = await ctx.db.many(
    `select t.id, t.workspace_id from post_targets t join posts p on p.id = t.post_id
      where t.status in ('queued','publishing') and p.status in ('scheduled','publishing') and coalesce(p.scheduled_at, p.created_at) < $1
        and not exists (select 1 from jobs j where j.dedupe_key = 'publish:' || t.id and j.status in ('pending','running'))`,
    [new Date(ctx.now().getTime() - 60_000)]);
  for (const t of due) await ctx.queue.add('publish', { targetId: t.id }, { workspaceId: t.workspace_id, dedupeKey: publishJobKey(t.id), maxAttempts: 6 });
  return due.length;
}

/** Recurring and evergreen posts: clone a finished post and schedule the copy. */
export function repeatHandler(ctx: Ctx) {
  return async (job: Job) => {
    const post = await ctx.db.one('select * from posts where id = $1', [job.payload.postId]);
    if (!post?.repeat_every_days) return;
    const copy = `${post.id}-${ctx.now().getTime().toString(36)}`;
    await ctx.db.tx(async () => {
      const at = new Date(Math.max(ctx.now().getTime(), new Date(post.scheduled_at ?? ctx.now()).getTime() + post.repeat_every_days * 864e5));
      await ctx.db.query(
        `insert into posts (id, workspace_id, author_type, author_id, base_text, status, scheduled_at, timezone, repeat_every_days, created_at)
         values ($1,$2,$3,$4,$5,'scheduled',$6,$7,$8,$9)`,
        [copy, post.workspace_id, post.author_type, post.author_id, post.base_text, at, post.timezone, post.repeat_every_days, ctx.now()]);
      await ctx.db.query('insert into post_media (post_id, media_id, position) select $2, media_id, position from post_media where post_id = $1', [post.id, copy]);
      await ctx.db.query(`insert into post_segments (id, post_id, position, text) select $2 || '_' || position, $2, position, text from post_segments where post_id = $1`, [post.id, copy]);
      await ctx.db.query(`insert into segment_media (segment_id, media_id, position, alt_text) select $2 || '_' || s.position, m.media_id, m.position, m.alt_text
        from segment_media m join post_segments s on s.id = m.segment_id where s.post_id = $1`, [post.id, copy]);
      const targets = await ctx.db.many('select * from post_targets where post_id = $1', [post.id]);
      for (const t of targets) {
        const targetId = `${t.id.slice(0, 12)}-${copy.slice(-8)}`;
        await ctx.db.query(
          `insert into post_targets (id, workspace_id, post_id, social_account_id, platform, text_override, override_payload, status, idempotency_key, content_type, first_comment, schedule_mode) values ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9,$10,$11)`,
          [targetId, t.workspace_id, copy, t.social_account_id, t.platform, t.text_override, t.override_payload, `${copy}:${targetId}`, t.content_type, t.first_comment, t.schedule_mode]);
        await ctx.queue.add('publish', { targetId }, { workspaceId: post.workspace_id, runAt: at, dedupeKey: publishJobKey(targetId), maxAttempts: 6 });
      }
      // The original has handed the series on to the copy.
      await ctx.db.query('update posts set repeat_every_days = null where id = $1', [post.id]);
    });
  };
}

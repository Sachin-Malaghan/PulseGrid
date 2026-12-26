// Drafts, targets, approvals and scheduling (design §12 steps 1-3). REST, MCP and CLI all go through here.
import {
  PLATFORMS, postInputSchema, validateThread, type ParsedPostInput, type PlatformId, type Post, type PostInput, type ThreadCheck,
} from '@pulsegrid/shared';
import { unlabelledAds } from './links.ts';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id, sha256 } from '../lib/crypto.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { requireHuman } from './auth/guard.ts';
import { getMediaRows } from './media.ts';
import { assertCanWrite, checkContent, checkPlatforms, decideOutbound } from './policy.ts';
import { planLimit } from './billing.ts';
import { readSegments } from './segments.ts';

export const publishJobKey = (targetId: string) => `publish:${targetId}`;

export async function toPost(ctx: Ctx, r: any): Promise<Post> {
  const segments = await readSegments(ctx, r.id);
  const parts = await ctx.db.many(
    `select s.* from post_target_segments s join post_targets t on t.id = s.target_id where t.post_id = $1 order by s.position`, [r.id]);
  const targets = await ctx.db.many(
    `select t.*, a.display_name from post_targets t join social_accounts a on a.id = t.social_account_id where t.post_id = $1 order by t.platform, a.display_name`, [r.id]);
  return {
    id: r.id, text: r.base_text, mediaIds: segments[0]!.media.map(m => m.id), status: r.status,
    segments: segments.map(s => ({ text: s.text, mediaIds: s.media.map(m => m.id) })),
    altText: Object.fromEntries(segments.flatMap(s => s.media).filter(m => m.alt).map(m => [m.id, m.alt!])),
    scheduledAt: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null, timezone: r.timezone,
    repeatEveryDays: r.repeat_every_days, authorType: r.author_type, createdAt: new Date(r.created_at).toISOString(),
    targets: targets.map(t => ({
      id: t.id, accountId: t.social_account_id, platform: t.platform, accountName: t.display_name, status: t.status, text: t.text_override,
      overrides: t.override_payload, externalUrl: t.external_url, lastError: t.last_error, attempts: t.attempt_count,
      publishedAt: t.published_at ? new Date(t.published_at).toISOString() : null, contentType: t.content_type, firstComment: t.first_comment, scheduleMode: t.schedule_mode === 'platform' ? 'platform' : 'internal',
      segments: parts.filter(s => s.target_id === t.id).map(s => ({ position: s.position, text: s.text, status: s.status, externalUrl: s.external_url, error: s.error })),
    })),
  };
}

async function row(ctx: Ctx, workspaceId: string, postId: string, lock = false) {
  const r = await ctx.db.one(`select * from posts where id = $1 and workspace_id = $2 ${lock ? 'for update' : ''}`, [postId, workspaceId]);
  if (!r) throw notFound('Post');
  return r;
}

export async function getPost(ctx: Ctx, workspaceId: string, postId: string) {
  return toPost(ctx, await row(ctx, workspaceId, postId));
}

export async function listPosts(ctx: Ctx, workspaceId: string, q: { status?: string; from?: string; to?: string; cursor?: string; limit?: number } = {}) {
  const limit = Math.min(q.limit ?? 30, 100);
  const rows = await ctx.db.many(
    `select * from posts where workspace_id = $1
       and ($2::text is null or status = any(string_to_array($2, ',')))
       and ($3::timestamptz is null or coalesce(scheduled_at, created_at) >= $3)
       and ($4::timestamptz is null or coalesce(scheduled_at, created_at) < $4)
       and ($5::timestamptz is null or created_at < $5)
     order by created_at desc limit $6`,
    [workspaceId, q.status ?? null, q.from ?? null, q.to ?? null, q.cursor ?? null, limit]);
  const items = [];
  for (const r of rows) items.push(await toPost(ctx, r));
  return { items, nextCursor: rows.length === limit ? new Date(rows.at(-1).created_at).toISOString() : null };
}

async function resolveTargets(ctx: Ctx, workspaceId: string, input: ParsedPostInput) {
  const out = [];
  for (const t of input.targets) {
    const account = await ctx.db.one('select * from social_accounts where id = $1 and workspace_id = $2', [t.accountId, workspaceId]);
    if (!account) throw notFound(`Account ${t.accountId}`);
    out.push({ account, text: t.text, overrides: { ...t.overrides, ...t.platformFields, ...(t.poll ? { poll: t.poll } : {}) }, firstComment: t.firstComment, contentType: t.contentType, scheduleMode: t.scheduleMode });
  }
  if (new Set(input.targets.map(t => t.accountId)).size !== input.targets.length) throw badRequest('Each account may be selected once');
  return out;
}

/** Old clients send text and mediaIds; a thread sends segments. Internally everything is segments. */
const inputSegments = (p: ParsedPostInput) => p.segments ?? [{ text: p.text, mediaIds: p.mediaIds }];
/** Keeps text and mediaIds equal to the first segment. */
function parseInput(input: PostInput): ParsedPostInput {
  const p = postInputSchema.parse(input);
  const first = p.segments?.[0];
  return first ? { ...p, text: first.text, mediaIds: first.mediaIds } : p;
}

export interface TargetCheck extends ThreadCheck { accountId: string; platform: string; accountName: string }

/** Dry run: what each platform would accept. */
export async function validatePost(ctx: Ctx, actor: Actor, input: PostInput): Promise<TargetCheck[]> {
  const parsed = parseInput(input);
  const segments: { text: string; media: { id: string; mimeType: string; sizeBytes: number; alt?: string }[] }[] = [];
  for (const s of inputSegments(parsed)) {
    const media = (await getMediaRows(ctx, actor.workspaceId, s.mediaIds)).map(m => ({ id: m.id as string, mimeType: m.mime_type as string, sizeBytes: Number(m.size_bytes), alt: parsed.altText[m.id as string] }));
    segments.push({ text: s.text, media });
  }
  const targets = await resolveTargets(ctx, actor.workspaceId, parsed);
  const ads = await unlabelledAds(ctx, actor.workspaceId, [...segments.map(s => s.text), ...targets.map(t => t.text ?? '')]);
  const checked = targets.map(t => ({
    accountId: t.account.id, platform: t.account.platform, accountName: t.account.display_name,
    ...validateThread(t.account.platform as PlatformId, { segments, text: t.text, overrides: t.overrides, firstComment: t.firstComment, contentType: t.contentType, scheduleMode: t.scheduleMode }),
  }));
  for (const c of checked) if (ads.length) c.warnings.push('You earn from a link here. Add #ad so readers know.');
  return checked;
}

async function writeContent(ctx: Ctx, actor: Actor, postId: string, input: ParsedPostInput) {
  const segments = inputSegments(input);
  for (const s of segments) await getMediaRows(ctx, actor.workspaceId, s.mediaIds);
  const targets = await resolveTargets(ctx, actor.workspaceId, input);
  await checkPlatforms(ctx, actor, targets.map(t => t.account.platform));
  await checkContent(ctx, actor, [...segments.map(s => s.text), ...targets.flatMap(t => [t.text ?? '', t.firstComment ?? ''])]);
  await ctx.db.query('delete from post_segments where post_id = $1', [postId]);
  for (const [position, s] of segments.entries()) {
    const segmentId = id('seg');
    await ctx.db.query('insert into post_segments (id, post_id, position, text) values ($1,$2,$3,$4)', [segmentId, postId, position, s.text]);
    for (const [i, mediaId] of s.mediaIds.entries()) {
      await ctx.db.query('insert into segment_media (segment_id, media_id, position, alt_text) values ($1,$2,$3,$4)', [segmentId, mediaId, i, input.altText[mediaId] ?? '']);
    }
  }
  await ctx.db.query('delete from post_media where post_id = $1', [postId]);
  for (const [i, mediaId] of input.mediaIds.entries()) await ctx.db.query('insert into post_media (post_id, media_id, position) values ($1,$2,$3)', [postId, mediaId, i]);
  await ctx.db.query('delete from post_targets where post_id = $1', [postId]);
  for (const t of targets) {
    const targetId = id('tgt');
    await ctx.db.query(
      'insert into post_targets (id, workspace_id, post_id, social_account_id, platform, text_override, override_payload, idempotency_key, content_type, first_comment, schedule_mode) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [targetId, actor.workspaceId, postId, t.account.id, t.account.platform, t.text ?? null, t.overrides, sha256(`${postId}:${targetId}`),
        t.contentType ?? (segments.length > 1 && t.text == null ? 'thread' : 'feed'), t.firstComment ?? null, t.scheduleMode ?? 'internal']);
  }
}

export async function createPost(ctx: Ctx, actor: Actor, input: PostInput): Promise<Post> {
  assertCanWrite(actor);
  const parsed = parseInput(input);
  const postId = id('post');
  await ctx.db.tx(async () => {
    await ctx.db.query(
      'insert into posts (id, workspace_id, author_type, author_id, base_text, scheduled_at, timezone, repeat_every_days, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [postId, actor.workspaceId, actor.type, actor.id, parsed.text, parsed.scheduledAt ?? null, parsed.timezone, parsed.repeatEveryDays ?? null, ctx.now()]);
    await writeContent(ctx, actor, postId, parsed);
    await audit(ctx, actor, 'post.created', { postId });
    await emit(ctx, actor.workspaceId, 'post.created', { postId });
  });
  return getPost(ctx, actor.workspaceId, postId);
}

async function unqueue(ctx: Ctx, postId: string) {
  for (const t of await ctx.db.many('select id from post_targets where post_id = $1', [postId])) await ctx.queue.cancel(publishJobKey(t.id));
}

async function closeApprovals(ctx: Ctx, postId: string) {
  await ctx.db.query(`update approvals set state = 'superseded', decided_at = $2 where post_id = $1 and state = 'pending'`, [postId, ctx.now()]);
}

/** Editing returns a post to draft and voids any approval: what was approved is what gets published. */
export async function updatePost(ctx: Ctx, actor: Actor, postId: string, input: PostInput): Promise<Post> {
  assertCanWrite(actor);
  const parsed = parseInput(input);
  await ctx.db.tx(async () => {
    const r = await row(ctx, actor.workspaceId, postId, true);
    if (!['draft', 'pending_approval', 'scheduled', 'cancelled'].includes(r.status)) throw conflict('Posts that are publishing or published cannot be edited');
    await assertNotHeld(ctx, postId);
    await unqueue(ctx, postId);
    await closeApprovals(ctx, postId);
    await writeContent(ctx, actor, postId, parsed);
    await ctx.db.query(`update posts set base_text = $2, scheduled_at = $3, timezone = $4, repeat_every_days = $5, status = 'draft', approval_state = 'none', updated_at = $6 where id = $1`,
      [postId, parsed.text, parsed.scheduledAt ?? null, parsed.timezone, parsed.repeatEveryDays ?? null, ctx.now()]);
    await audit(ctx, actor, 'post.updated', { postId });
  });
  return getPost(ctx, actor.workspaceId, postId);
}

export const planOptions = (t: any) => ({ text: t.text_override, overrides: t.override_payload, firstComment: t.first_comment, contentType: t.content_type, scheduleMode: t.schedule_mode });

/** Anything a platform is holding must be deleted there first, or it would still go out. */
async function assertNotHeld(ctx: Ctx, postId: string) {
  if (await ctx.db.one(`select 1 from post_targets where post_id = $1 and status = 'scheduled_on_platform'`, [postId])) {
    throw conflict('A platform is holding this post. Use "Delete from platform" first.');
  }
}

async function assertValid(ctx: Ctx, postId: string) {
  const segments = await readSegments(ctx, postId);
  const targets = await ctx.db.many('select * from post_targets where post_id = $1', [postId]);
  if (!targets.length) throw badRequest('Select at least one account');
  const problems = targets.flatMap(t => validateThread(t.platform, { segments, ...planOptions(t) })
    .errors.map(e => `${PLATFORMS[t.platform as PlatformId].name}: ${e}`));
  if (problems.length) throw badRequest(problems.join(' '), problems);
  return targets;
}

/** Queue every unpublished target to go out at `at`. */
async function enqueue(ctx: Ctx, workspaceId: string, postId: string, at: Date) {
  const targets = await ctx.db.many(`update post_targets set status = 'queued', last_error = null where post_id = $1 and status in ('draft','cancelled','queued') returning id, schedule_mode`, [postId]);
  await planLimit(ctx, workspaceId, 'postsPerMonth', targets.length);
  for (const t of targets) await ctx.queue.add('publish', { targetId: t.id }, { workspaceId, runAt: t.schedule_mode === 'platform' ? ctx.now() : at, dedupeKey: publishJobKey(t.id), maxAttempts: 6 });
  await ctx.db.query(`update posts set status = 'scheduled', scheduled_at = $2, updated_at = $3 where id = $1`, [postId, at, ctx.now()]);
  await emit(ctx, workspaceId, 'post.scheduled', { postId, at: at.toISOString() });
}

export interface PublishOutcome { post: Post; approvalRequired?: string }

async function requestApproval(ctx: Ctx, actor: Actor, postId: string, at: Date | null) {
  await closeApprovals(ctx, postId);
  const approvalId = id('apr');
  await ctx.db.query('insert into approvals (id, workspace_id, post_id, requested_by_type, requested_by, intent, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
    [approvalId, actor.workspaceId, postId, actor.type, actor.grant?.clientName ?? actor.id, { at: at?.toISOString() ?? null }, ctx.now()]);
  await ctx.db.query(`update posts set status = 'pending_approval', approval_state = 'pending', scheduled_at = $2 where id = $1`, [postId, at]);
  await emit(ctx, actor.workspaceId, 'approval.requested', { approvalId, postId, by: actor.grant?.clientName ?? actor.type });
}

/** Publish now (`at` omitted) or schedule, subject to policy. */
export async function publishPost(ctx: Ctx, actor: Actor, postId: string, at?: Date): Promise<PublishOutcome> {
  if (at && Number.isNaN(at.getTime())) throw badRequest('Invalid schedule time');
  if (at && at.getTime() < ctx.now().getTime() - 60_000) throw badRequest('The schedule time is in the past');
  let approvalRequired: string | undefined;
  // Policy runs before the transaction so that denials and auto-pauses are recorded even though we refuse.
  const current = await row(ctx, actor.workspaceId, postId);
  const platforms = (await ctx.db.many('select platform from post_targets where post_id = $1', [postId])).map(t => t.platform);
  const extra = await ctx.db.many('select text_override, first_comment from post_targets where post_id = $1', [postId]);
  await checkContent(ctx, actor, [...(await readSegments(ctx, postId)).map(s => s.text), ...extra.flatMap(t => [t.text_override ?? '', t.first_comment ?? ''])]);
  await assertValid(ctx, postId);
  const decision = await decideOutbound(ctx, actor, { count: platforms.length, at: at ?? ctx.now(), tool: at ? 'schedule' : 'publish', platforms });
  await ctx.db.tx(async () => {
    const r = await row(ctx, actor.workspaceId, postId, true);
    if (!['draft', 'pending_approval', 'scheduled', 'cancelled'].includes(r.status)) throw conflict(`This post is already ${r.status}`);
    await unqueue(ctx, postId);
    if (decision.action === 'approval') {
      approvalRequired = decision.reason;
      await requestApproval(ctx, actor, postId, at ?? null);
    } else {
      await closeApprovals(ctx, postId);
      await ctx.db.query(`update posts set approval_state = 'none' where id = $1`, [postId]);
      await enqueue(ctx, actor.workspaceId, postId, at ?? ctx.now());
    }
    await audit(ctx, actor, approvalRequired ? 'post.approval_requested' : at ? 'post.scheduled' : 'post.publish_requested', { postId, at: at?.toISOString() });
  });
  return { post: await getPost(ctx, actor.workspaceId, postId), approvalRequired };
}

export async function submitForApproval(ctx: Ctx, actor: Actor, postId: string): Promise<PublishOutcome> {
  assertCanWrite(actor);
  await ctx.db.tx(async () => {
    const r = await row(ctx, actor.workspaceId, postId, true);
    if (!['draft', 'cancelled'].includes(r.status)) throw conflict(`This post is already ${r.status}`);
    await assertValid(ctx, postId);
    await requestApproval(ctx, actor, postId, r.scheduled_at);
    await audit(ctx, actor, 'post.submitted', { postId });
  });
  return { post: await getPost(ctx, actor.workspaceId, postId), approvalRequired: 'Waiting for an approver' };
}

export async function listApprovals(ctx: Ctx, workspaceId: string) {
  const rows = await ctx.db.many(`select * from approvals where workspace_id = $1 and state = 'pending' order by created_at`, [workspaceId]);
  const out = [];
  for (const a of rows) {
    const message = a.message_id ? await ctx.db.one('select body from inbox_messages where id = $1', [a.message_id]) : undefined;
    out.push({
      id: a.id, requestedByType: a.requested_by_type, requestedBy: a.requested_by, createdAt: a.created_at, at: a.intent.at ?? null,
      post: a.post_id ? await getPost(ctx, workspaceId, a.post_id) : null, reply: message ? { messageId: a.message_id, body: message.body } : null,
    });
  }
  return out;
}

/** Only people decide approvals. Reply approvals are completed by the inbox module via `onReply`. */
export async function decideApproval(
  ctx: Ctx, actor: Actor, approvalId: string, approve: boolean, comment: string | undefined,
  onReply: (messageId: string, approved: boolean) => Promise<void>,
) {
  requireHuman(actor, 'owner', 'admin', 'approver');
  await ctx.db.tx(async () => {
    const a = await ctx.db.one('select * from approvals where id = $1 and workspace_id = $2 for update', [approvalId, actor.workspaceId]);
    if (!a) throw notFound('Approval');
    if (a.state !== 'pending') throw conflict('This request was already decided');
    await ctx.db.query('update approvals set state = $2, approver_id = $3, comment = $4, decided_at = $5 where id = $1',
      [approvalId, approve ? 'approved' : 'rejected', actor.userId, comment ?? null, ctx.now()]);
    if (a.message_id) await onReply(a.message_id, approve);
    else if (approve) {
      await assertValid(ctx, a.post_id);
      const wanted = a.intent.at ? new Date(a.intent.at) : null;
      await ctx.db.query(`update posts set approval_state = 'approved' where id = $1`, [a.post_id]);
      // An approval that arrives after the requested time publishes immediately.
      await enqueue(ctx, actor.workspaceId, a.post_id, wanted && wanted > ctx.now() ? wanted : ctx.now());
    } else {
      await ctx.db.query(`update posts set status = 'draft', approval_state = 'rejected' where id = $1`, [a.post_id]);
    }
    await audit(ctx, actor, approve ? 'approval.approved' : 'approval.rejected', { approvalId, postId: a.post_id });
  });
}

export async function cancelPost(ctx: Ctx, actor: Actor, postId: string) {
  assertCanWrite(actor);
  if (actor.grant && ['draft_only'].includes(actor.grant.autonomy)) throw new AppError(403, 'forbidden', 'Draft-only access cannot cancel scheduled posts');
  await ctx.db.tx(async () => {
    const r = await row(ctx, actor.workspaceId, postId, true);
    if (!['scheduled', 'pending_approval'].includes(r.status)) throw conflict('Only scheduled posts can be cancelled');
    await assertNotHeld(ctx, postId);
    await unqueue(ctx, postId);
    await closeApprovals(ctx, postId);
    await ctx.db.query(`update post_targets set status = 'cancelled' where post_id = $1 and status in ('draft','queued')`, [postId]);
    await ctx.db.query(`update posts set status = 'cancelled' where id = $1`, [postId]);
    await audit(ctx, actor, 'post.cancelled', { postId });
    await emit(ctx, actor.workspaceId, 'post.cancelled', { postId });
  });
  return getPost(ctx, actor.workspaceId, postId);
}

export async function deletePost(ctx: Ctx, actor: Actor, postId: string) {
  assertCanWrite(actor);
  if (actor.grant) requireHuman(actor);
  await ctx.db.tx(async () => {
    const r = await row(ctx, actor.workspaceId, postId, true);
    if (r.status === 'publishing') throw conflict('This post is publishing right now');
    await assertNotHeld(ctx, postId);
    await unqueue(ctx, postId);
    await ctx.db.query('delete from posts where id = $1', [postId]);
    await audit(ctx, actor, 'post.deleted', { postId });
  });
}

export async function retryTarget(ctx: Ctx, actor: Actor, postId: string, targetId: string) {
  assertCanWrite(actor);
  const r = await row(ctx, actor.workspaceId, postId);
  const t = await ctx.db.one(`select * from post_targets where id = $1 and post_id = $2`, [targetId, postId]);
  if (!t) throw notFound('Target');
  if (t.status !== 'failed' && t.status !== 'partial') throw conflict('Only failed or partly published targets can be resumed');
  if (r.approval_state === 'pending') throw conflict('This post is waiting for approval');
  const decision = await decideOutbound(ctx, actor, { count: 1, at: ctx.now(), tool: 'retry', platforms: [t.platform] });
  if (decision.action === 'approval') throw new AppError(403, 'approval_required', `A person must retry this: ${decision.reason}`);
  await ctx.db.tx(async () => {
    // send_started_at is kept so the publisher checks the platform before sending again.
    await ctx.db.query(`update post_targets set status = 'queued', attempt_count = 0, last_error = null where id = $1`, [targetId]);
    // Published parts of a thread stay published: only the rest is sent.
    await ctx.db.query(`update post_target_segments set status = 'pending', error = null where target_id = $1 and status = 'failed'`, [targetId]);
    await ctx.db.query(`update posts set status = 'publishing' where id = $1`, [postId]);
    await ctx.queue.add('publish', { targetId, manualRetry: true }, { workspaceId: actor.workspaceId, dedupeKey: publishJobKey(targetId), maxAttempts: 6 });
    await audit(ctx, actor, 'post.retry', { postId, targetId });
  });
  return getPost(ctx, actor.workspaceId, postId);
}

/** The person confirms an assisted (manual) post, optionally pasting its link (design §15). */
export async function markPosted(ctx: Ctx, actor: Actor, postId: string, targetId: string, url: string | undefined, refresh: (postId: string) => Promise<void>) {
  requireHuman(actor);
  await row(ctx, actor.workspaceId, postId);
  if (url && !/^https?:\/\//i.test(url)) throw badRequest('The link must start with http(s)://');
  const r = await ctx.db.query(`update post_targets set status = 'published', external_url = $3, published_at = $4 where id = $1 and post_id = $2 and status = 'action_required'`,
    [targetId, postId, url ?? null, ctx.now()]);
  if (!r.rowCount) throw conflict('This target is not waiting to be posted');
  await refresh(postId);
  await audit(ctx, actor, 'post.marked_posted', { postId, targetId });
  return getPost(ctx, actor.workspaceId, postId);
}

// Unified inbox (design §13). Everything read here is untrusted content.
import { PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import type { Job } from '../lib/queue.ts';
import { PlatformError } from './adapters/base.ts';
import type { Adapters } from './adapters/index.ts';
import type { InboxItem } from './adapters/types.ts';
import { answerKeyword } from './replies.ts';
import { takeToken } from '../lib/ratelimit.ts';
import { getAccountRef, markNeedsReauth } from './connections.ts';
import { assertCanWrite, checkContent, checkPlatforms, decideOutbound, markUntrustedRead } from './policy.ts';

interface RuleConditions { platform?: string; contains?: string[]; author?: string }
interface RuleActions { label?: string; assigneeId?: string; close?: boolean; hide?: boolean }

async function applyRules(ctx: Ctx, adapters: Adapters, workspaceId: string, account: any, threadId: string, item: InboxItem) {
  const rules = await ctx.db.many<{ conditions: RuleConditions; actions: RuleActions }>('select conditions, actions from inbox_rules where workspace_id = $1 order by created_at', [workspaceId]);
  for (const { conditions: c, actions: a } of rules) {
    if (c.platform && c.platform !== account.platform) continue;
    if (c.author && c.author.toLowerCase() !== item.author.toLowerCase()) continue;
    if (c.contains?.length && !c.contains.some(w => item.body.toLowerCase().includes(w.toLowerCase()))) continue;
    if (a.label) await ctx.db.query(`update inbox_threads set labels = case when labels ? $2 then labels else labels || to_jsonb($2::text) end where id = $1`, [threadId, a.label]);
    if (a.assigneeId) await ctx.db.query('update inbox_threads set assignee_id = $2 where id = $1', [threadId, a.assigneeId]);
    if (a.close) await ctx.db.query(`update inbox_threads set status = 'closed' where id = $1`, [threadId]);
    const adapter = adapters[account.platform as PlatformId];
    if (a.hide && adapter.hide) {
      await adapter.hide(await getAccountRef(ctx, adapters, workspaceId, account.id), item.messageId).catch(() => undefined);
      await ctx.db.query(`update inbox_threads set status = 'hidden' where id = $1`, [threadId]);
    }
  }
}

export async function ingest(ctx: Ctx, adapters: Adapters, account: any, items: InboxItem[]) {
  let added = 0;
  for (const item of items) {
    await ctx.db.tx(async () => {
      const thread = (await ctx.db.one(
        `insert into inbox_threads (id, workspace_id, social_account_id, platform, external_thread_id, type, last_message_at)
         values ($1,$2,$3,$4,$5,$6,$7) on conflict (social_account_id, external_thread_id)
         do update set last_message_at = greatest(inbox_threads.last_message_at, excluded.last_message_at) returning *`,
        [id('thr'), account.workspace_id, account.id, account.platform, item.threadId, item.type, item.at]))!;
      const inserted = await ctx.db.query(
        `insert into inbox_messages (id, workspace_id, thread_id, external_id, author_handle, body, direction, received_at)
         values ($1,$2,$3,$4,$5,$6,'in',$7) on conflict (thread_id, external_id) do nothing`,
        [id('msg'), account.workspace_id, thread.id, item.messageId, item.author.slice(0, 200), item.body.slice(0, 10_000), item.at]);
      if (!inserted.rowCount) return;
      added++;
      await ctx.db.query(`update inbox_threads set status = 'open', snoozed_until = null where id = $1 and status in ('closed','snoozed')`, [thread.id]);
      await emit(ctx, account.workspace_id, 'comment.received', { threadId: thread.id, platform: account.platform, author: item.author });
      await applyRules(ctx, adapters, account.workspace_id, account, thread.id, item);
      await answerKeyword(ctx, account, thread.id, item);
    });
  }
  return added;
}

export function inboxSyncHandler(ctx: Ctx, adapters: Adapters) {
  return async (job: Job) => {
    const account = await ctx.db.one('select * from social_accounts where id = $1', [job.payload.accountId]);
    const adapter = account && adapters[account.platform as PlatformId];
    if (!account || !adapter?.fetchInbox || account.status === 'needs_reauth') return;
    const startedAt = ctx.now();
    try {
      const ref = await getAccountRef(ctx, adapters, account.workspace_id, account.id);
      const since = account.inbox_synced_at ? new Date(new Date(account.inbox_synced_at).getTime() - 60_000) : new Date(startedAt.getTime() - 7 * 864e5);
      const posts = await ctx.db.many(`select external_post_id from post_targets where social_account_id = $1 and external_post_id is not null order by published_at desc limit 20`, [account.id]);
      const batch = await adapter.fetchInbox(ref, since, posts.map(p => p.external_post_id));
      await ingest(ctx, adapters, account, batch.items);
      await ctx.db.query('update social_accounts set inbox_synced_at = $2, meta = meta || $3::jsonb where id = $1', [account.id, startedAt, batch.meta ?? {}]);
    } catch (e) {
      if (e instanceof PlatformError && e.kind === 'auth') return markNeedsReauth(ctx, account.id);
      throw e;
    }
  };
}

export async function listThreads(ctx: Ctx, actor: Actor, q: { status?: string; platform?: string; search?: string; assignee?: string; cursor?: string } = {}) {
  const rows = await ctx.db.many(
    `select t.*, a.display_name, m.body as last_body, m.author_handle as last_author from inbox_threads t
       join social_accounts a on a.id = t.social_account_id
       left join lateral (select body, author_handle from inbox_messages where thread_id = t.id order by received_at desc limit 1) m on true
      where t.workspace_id = $1 and t.status = coalesce($2, 'open') and ($3::text is null or t.platform = $3)
        and ($4::text is null or exists (select 1 from inbox_messages s where s.thread_id = t.id and to_tsvector('simple', s.body) @@ plainto_tsquery('simple', $4)))
        and ($5::text is null or t.assignee_id = $5) and ($6::timestamptz is null or t.last_message_at < $6)
      order by t.last_message_at desc limit 50`,
    [actor.workspaceId, q.status ?? null, q.platform ?? null, q.search || null, q.assignee ?? null, q.cursor ?? null]);
  const allowed = actor.grant?.platformAllowlist;
  const items = rows.filter(r => !allowed?.length || allowed.includes(r.platform)).map(r => ({
    id: r.id, platform: r.platform, accountName: r.display_name, type: r.type, status: r.status, assigneeId: r.assignee_id,
    labels: r.labels, lastMessageAt: r.last_message_at, lastBody: r.last_body, lastAuthor: r.last_author,
    canReply: !!PLATFORMS[r.platform as PlatformId],
  }));
  if (items.length) await markUntrustedRead(ctx, actor);
  return { items, nextCursor: rows.length === 50 ? new Date(rows.at(-1).last_message_at).toISOString() : null };
}

async function threadRow(ctx: Ctx, workspaceId: string, threadId: string) {
  const t = await ctx.db.one('select * from inbox_threads where id = $1 and workspace_id = $2', [threadId, workspaceId]);
  if (!t) throw notFound('Thread');
  return t;
}

export async function getThread(ctx: Ctx, actor: Actor, threadId: string) {
  const t = await threadRow(ctx, actor.workspaceId, threadId);
  await checkPlatforms(ctx, actor, [t.platform]);
  const messages = await ctx.db.many(
    'select id, author_handle as author, body, direction, state, error, received_at as at from inbox_messages where thread_id = $1 order by received_at', [threadId]);
  await markUntrustedRead(ctx, actor);
  return { id: t.id, platform: t.platform, status: t.status, labels: t.labels, assigneeId: t.assignee_id, messages };
}

export async function updateThread(ctx: Ctx, actor: Actor, threadId: string, patch: { status?: 'open' | 'closed' | 'hidden' | 'snoozed'; assigneeId?: string | null; labels?: string[]; snoozedUntil?: string }) {
  assertCanWrite(actor);
  await threadRow(ctx, actor.workspaceId, threadId);
  if (patch.status === 'snoozed' && !patch.snoozedUntil) throw badRequest('snoozedUntil is required');
  if (patch.assigneeId && !(await ctx.db.one('select 1 from workspace_members where workspace_id = $1 and user_id = $2', [actor.workspaceId, patch.assigneeId]))) throw badRequest('Assignee is not a member');
  await ctx.db.query(
    `update inbox_threads set status = coalesce($2, status), assignee_id = case when $3 then $4 else assignee_id end,
       labels = coalesce($5::jsonb, labels), snoozed_until = $6 where id = $1`,
    [threadId, patch.status ?? null, patch.assigneeId !== undefined, patch.assigneeId ?? null, patch.labels ? JSON.stringify(patch.labels) : null, patch.snoozedUntil ?? null]);
  await audit(ctx, actor, 'inbox.updated', { threadId, ...patch });
}

async function queueReply(ctx: Ctx, workspaceId: string, messageId: string) {
  await ctx.db.query(`update inbox_messages set state = 'queued', error = null where id = $1`, [messageId]);
  await ctx.queue.add('reply', { messageId }, { workspaceId, dedupeKey: `reply:${messageId}`, maxAttempts: 1 });
}

/** `draftOnly` only proposes a reply. Agents need approval to send unless their grant allows autopublish. */
export async function createReply(ctx: Ctx, actor: Actor, threadId: string, body: string, draftOnly: boolean) {
  assertCanWrite(actor);
  if (!body.trim()) throw badRequest('Reply text is empty');
  const t = await threadRow(ctx, actor.workspaceId, threadId);
  await checkPlatforms(ctx, actor, [t.platform]);
  await checkContent(ctx, actor, [body]);
  const messageId = id('msg');
  const decision = draftOnly ? undefined : await decideOutbound(ctx, actor, { count: 1, at: ctx.now(), tool: 'reply', platforms: [t.platform] });
  await ctx.db.tx(async () => {
    await ctx.db.query(
      `insert into inbox_messages (id, workspace_id, thread_id, author_handle, body, direction, state, received_at) values ($1,$2,$3,$4,$5,'out',$6,$7)`,
      [messageId, actor.workspaceId, threadId, actor.grant?.clientName ?? 'you', body, draftOnly ? 'draft' : 'pending_approval', ctx.now()]);
    if (decision?.action === 'allow') await queueReply(ctx, actor.workspaceId, messageId);
    else if (decision?.action === 'approval') {
      const approvalId = id('apr');
      await ctx.db.query('insert into approvals (id, workspace_id, message_id, requested_by_type, requested_by, created_at) values ($1,$2,$3,$4,$5,$6)',
        [approvalId, actor.workspaceId, messageId, actor.type, actor.grant?.clientName ?? actor.id, ctx.now()]);
      await emit(ctx, actor.workspaceId, 'approval.requested', { approvalId, messageId, by: actor.grant?.clientName ?? actor.type });
    }
    await audit(ctx, actor, draftOnly ? 'inbox.reply_drafted' : 'inbox.reply_requested', { threadId, messageId });
  });
  return { messageId, state: draftOnly ? 'draft' : decision?.action === 'allow' ? 'queued' : 'pending_approval', approvalRequired: decision?.action === 'approval' ? decision.reason : undefined };
}

export async function onReplyDecision(ctx: Ctx, workspaceId: string, messageId: string, approved: boolean) {
  if (approved) await queueReply(ctx, workspaceId, messageId);
  else await ctx.db.query(`update inbox_messages set state = 'rejected' where id = $1`, [messageId]);
}

export function replyHandler(ctx: Ctx, adapters: Adapters) {
  return async (job: Job) => {
    const m = await ctx.db.one(
      `select m.*, t.external_thread_id, t.social_account_id, t.platform from inbox_messages m join inbox_threads t on t.id = m.thread_id where m.id = $1`, [job.payload.messageId]);
    if (!m || m.state !== 'queued') return;
    const fail = (error: string) => ctx.db.query(`update inbox_messages set state = 'failed', error = $2 where id = $1`, [m.id, error.slice(0, 500)]);
    const adapter = adapters[m.platform as PlatformId];
    if (!adapter.reply) return void (await fail('Replies are not supported on this platform'));
    const last = await ctx.db.one(`select external_id from inbox_messages where thread_id = $1 and direction = 'in' order by received_at desc limit 1`, [m.thread_id]);
    try {
      const account = await getAccountRef(ctx, adapters, m.workspace_id, m.social_account_id);
      if (job.payload.private && adapter.privateReply) {
        // Meta allows 750 an hour per account; the rest wait their turn.
        const turn = await takeToken(ctx.db, `private-reply:${m.social_account_id}`, 600, 3600_000, ctx.now());
        if (!turn.ok) return void (await ctx.queue.add('reply', job.payload, { workspaceId: m.workspace_id, runAt: new Date(ctx.now().getTime() + turn.retryAfterMs + 60_000), maxAttempts: 1 }));
        const dm = await adapter.privateReply(account, job.payload.commentId, m.body);
        await ctx.db.query(`update inbox_messages set state = 'sent', external_id = $2 where id = $1`, [m.id, dm.externalId]);
        // The message is what matters; a missing "check your messages" is not a failure.
        if (job.payload.publicText) await adapter.reply(account, { threadId: m.external_thread_id, lastMessageId: job.payload.commentId }, job.payload.publicText).catch(() => undefined);
        return;
      }
      const sent = await adapter.reply(account, { threadId: m.external_thread_id, lastMessageId: last?.external_id }, m.body);
      await ctx.db.query(`update inbox_messages set state = 'sent', external_id = $2 where id = $1`, [m.id, sent.externalId]);
    } catch (e: any) {
      // Never auto-retry a reply: a duplicate public comment is worse than a visible failure.
      await fail(e.message);
    }
  };
}

export async function retryReply(ctx: Ctx, actor: Actor, messageId: string) {
  if (actor.grant) throw conflict('A person must retry failed replies');
  const m = await ctx.db.one(`select * from inbox_messages where id = $1 and workspace_id = $2 and state in ('failed','draft')`, [messageId, actor.workspaceId]);
  if (!m) throw notFound('Reply');
  await queueReply(ctx, actor.workspaceId, messageId);
}

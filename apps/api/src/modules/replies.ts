// "Comment AI and I will send you the link": answers a comment that contains a chosen word, once per person per day.
import { z } from 'zod';
import { asksFor, PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import type { Adapters } from './adapters/index.ts';
import type { InboxItem } from './adapters/types.ts';
import { requireHuman } from './auth/guard.ts';
import { unlabelledAds } from './links.ts';

/** Meta takes a private reply only within 7 days of the comment. */
const MAX_AGE = 7 * 864e5;
export const LABEL = 'auto-reply';

export const keywordInput = z.object({
  word: z.string().trim().regex(/^[\p{L}\p{M}\p{N}]{1,30}$/u, 'Use one word, without spaces or signs'),
  text: z.string().trim().min(1, 'Write the reply').max(900),
  publicText: z.string().trim().max(200).default(''),
  accountIds: z.array(z.string()).max(100).default([]),
});

export async function listKeywordReplies(ctx: Ctx, adapters: Adapters, workspaceId: string) {
  const rows = await ctx.db.many(
    `select k.*, count(m.id)::int as total, count(m.id) filter (where m.state = 'sent')::int as sent, count(m.id) filter (where m.state = 'failed')::int as failed
       from keyword_replies k left join keyword_reply_runs r on r.reply_id = k.id left join inbox_messages m on m.id = r.message_id
      where k.workspace_id = $1 group by k.id order by k.created_at desc`, [workspaceId]);
  return {
    /** Networks where the answer goes out as a private message on this server. */
    privateOn: (Object.keys(adapters) as PlatformId[]).filter(p => adapters[p].privateReply),
    items: rows.map(r => ({ id: r.id as string, word: r.word as string, text: r.text as string, publicText: r.public_text as string, accountIds: r.account_ids as string[], total: r.total as number, sent: r.sent as number, failed: r.failed as number })),
  };
}

/** Only a person can create one: it answers strangers later without asking. */
export async function createKeywordReply(ctx: Ctx, actor: Actor, input: z.output<typeof keywordInput>) {
  requireHuman(actor, 'owner', 'admin');
  for (const accountId of input.accountIds) {
    const a = await ctx.db.one('select platform from social_accounts where id = $1 and workspace_id = $2', [accountId, actor.workspaceId]);
    if (!a) throw notFound('Account');
    if (!PLATFORMS[a.platform as PlatformId].inbox) throw badRequest(`${PLATFORMS[a.platform as PlatformId].name} does not let us read comments`);
  }
  if ((await ctx.db.many('select word from keyword_replies where workspace_id = $1', [actor.workspaceId])).some(r => r.word.toLowerCase() === input.word.toLowerCase())) throw badRequest(`There is already a reply for “${input.word}”`);
  if ((await unlabelledAds(ctx, actor.workspaceId, [input.text])).length) throw badRequest('You earn from this link, so the reply must say so. Add #ad or “affiliate link”.');
  const replyId = id('kwr');
  await ctx.db.query('insert into keyword_replies (id, workspace_id, word, text, public_text, account_ids, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)',
    [replyId, actor.workspaceId, input.word, input.text, input.publicText, JSON.stringify(input.accountIds), actor.userId, ctx.now()]);
  await audit(ctx, actor, 'keyword_reply.created', { replyId, word: input.word });
  return { id: replyId };
}

export async function deleteKeywordReply(ctx: Ctx, actor: Actor, replyId: string) {
  requireHuman(actor, 'owner', 'admin');
  if (!(await ctx.db.query('delete from keyword_replies where id = $1 and workspace_id = $2', [replyId, actor.workspaceId])).rowCount) throw notFound('Reply');
  await audit(ctx, actor, 'keyword_reply.deleted', { replyId });
}

const plain = (name: string) => name.toLowerCase().replace(/^@/, '').trim();

/** Called once for each new comment, inside the transaction that stores it. */
export async function answerKeyword(ctx: Ctx, account: any, threadId: string, item: InboxItem) {
  // Our own comments must never set off an answer, or two rules could talk to each other for ever.
  if (item.type !== 'comment' || plain(item.author) === plain(account.display_name)) return;
  if (ctx.now().getTime() - item.at.getTime() > MAX_AGE) return;
  const rules = await ctx.db.many(
    `select k.* from keyword_replies k join workspace_members m on m.workspace_id = k.workspace_id and m.user_id = k.created_by and m.role in ('owner','admin')
      where k.workspace_id = $1 and k.created_at <= $2 order by k.created_at`, [account.workspace_id, item.at]);
  const rule = rules.find(r => (!r.account_ids.length || r.account_ids.includes(account.id)) && asksFor(r.word, item.body));
  if (!rule) return;
  const messageId = id('msg');
  // Claimed before sending, so the same person asking again and again gets one answer a day.
  const claim = await ctx.db.query('insert into keyword_reply_runs (reply_id, account_id, author, date, message_id) values ($1,$2,$3,$4,$5) on conflict do nothing',
    [rule.id, account.id, plain(item.author).slice(0, 200), ctx.now().toISOString().slice(0, 10), messageId]);
  if (!claim.rowCount) return;
  await ctx.db.query(`insert into inbox_messages (id, workspace_id, thread_id, author_handle, body, direction, state, received_at) values ($1,$2,$3,$4,$5,'out','queued',$6)`,
    [messageId, account.workspace_id, threadId, `Automatic reply to “${rule.word}”`, rule.text, ctx.now()]);
  await ctx.db.query(`update inbox_threads set status = 'closed', labels = case when labels ? $2 then labels else labels || to_jsonb($2::text) end where id = $1`, [threadId, LABEL]);
  await ctx.queue.add('reply', { messageId, commentId: item.messageId, private: true, publicText: rule.public_text }, { workspaceId: account.workspace_id, dedupeKey: `reply:${messageId}`, maxAttempts: 1 });
}

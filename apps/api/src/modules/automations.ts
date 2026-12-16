// When a published post reaches a number of likes, comments, shares, views or clicks, do something once.
import { PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import type { Job } from '../lib/queue.ts';
import type { Adapters } from './adapters/index.ts';
import { getAccountRef } from './connections.ts';
import { requireHuman } from './auth/guard.ts';
import { createPost, publishPost } from './posts.ts';

export const RULE_METRICS = ['likes', 'comments', 'shares', 'views', 'clicks'] as const;
export const RULE_ACTIONS = ['comment', 'repost', 'crosspost', 'notify'] as const;
/** How long after publishing a post is still watched. */
const WATCH_DAYS = 7;

export interface RuleInput {
  name: string; metric: (typeof RULE_METRICS)[number]; threshold: number; action: (typeof RULE_ACTIONS)[number];
  text: string; accountIds: string[]; targetAccountIds: string[]; mode: 'draft' | 'publish';
}

export async function listRules(ctx: Ctx, workspaceId: string) {
  const rules = await ctx.db.many('select * from automation_rules where workspace_id = $1 order by created_at', [workspaceId]);
  const runs = await ctx.db.many(
    `select u.rule_id, u.status, u.detail, u.at from automation_runs u join automation_rules r on r.id = u.rule_id
      where r.workspace_id = $1 order by u.at desc limit 200`, [workspaceId]);
  return rules.map(r => ({
    id: r.id, name: r.name, metric: r.metric, threshold: r.threshold, action: r.action, text: r.text,
    accountIds: r.account_ids as string[], targetAccountIds: r.target_account_ids as string[], mode: r.mode,
    runs: runs.filter(u => u.rule_id === r.id).slice(0, 5).map(u => ({ status: u.status, detail: u.detail, at: new Date(u.at).toISOString() })),
  }));
}

/** Only a person can create a rule: it acts later without asking. */
export async function createRule(ctx: Ctx, actor: Actor, input: RuleInput) {
  requireHuman(actor, 'owner', 'admin');
  if (input.action === 'comment' && !input.text.trim()) throw badRequest('Write the comment to add');
  if (input.action === 'crosspost' && !input.targetAccountIds.length) throw badRequest('Choose where to post it');
  for (const accountId of [...input.accountIds, ...input.targetAccountIds]) {
    if (!(await ctx.db.one('select 1 from social_accounts where id = $1 and workspace_id = $2', [accountId, actor.workspaceId]))) throw notFound(`Account ${accountId}`);
  }
  const ruleId = id('rule');
  await ctx.db.query(
    'insert into automation_rules (id, workspace_id, name, metric, threshold, action, text, account_ids, target_account_ids, mode, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [ruleId, actor.workspaceId, input.name, input.metric, input.threshold, input.action, input.text,
      JSON.stringify(input.accountIds), JSON.stringify(input.targetAccountIds), input.mode, actor.userId, ctx.now()]);
  await audit(ctx, actor, 'automation.created', { ruleId, action: input.action });
  return { id: ruleId };
}

export async function deleteRule(ctx: Ctx, actor: Actor, ruleId: string) {
  requireHuman(actor, 'owner', 'admin');
  const r = await ctx.db.query('delete from automation_rules where id = $1 and workspace_id = $2', [ruleId, actor.workspaceId]);
  if (!r.rowCount) throw notFound('Rule');
  await audit(ctx, actor, 'automation.deleted', { ruleId });
}

/** Asks for fresh numbers on recent posts that a rule is still waiting on. */
export async function scheduleRuleChecks(ctx: Ctx) {
  const now = ctx.now().getTime();
  const due = await ctx.db.many(
    `select distinct t.id, t.workspace_id from post_targets t join automation_rules r on r.workspace_id = t.workspace_id
      where t.status = 'published' and t.published_at > $1
        and not exists (select 1 from automation_runs u where u.rule_id = r.id and u.target_id = t.id)
        and not exists (select 1 from metrics_raw m where m.post_target_id = t.id and m.captured_at > $2)`,
    [new Date(now - WATCH_DAYS * 864e5), new Date(now - 30 * 60_000)]);
  for (const t of due) await ctx.queue.add('insights', { targetId: t.id }, { workspaceId: t.workspace_id, dedupeKey: `insights:${t.id}:watch`, maxAttempts: 2 });
}

export function automationHandler(ctx: Ctx, adapters: Adapters) {
  return async (job: Job) => {
    const t = await ctx.db.one(
      `select t.*, coalesce(t.text_override, p.base_text) as body from post_targets t join posts p on p.id = t.post_id
        where t.id = $1 and t.status = 'published' and t.published_at > $2`,
      [job.payload.targetId, new Date(ctx.now().getTime() - WATCH_DAYS * 864e5)]);
    if (!t) return;
    // A post made by a rule never sets off another rule, so rules cannot chain without end.
    if (await ctx.db.one('select 1 from automation_runs where result_post_id = $1', [t.post_id])) return;
    const metrics = await ctx.db.one('select likes, comments, shares, views, clicks from metrics_raw where post_target_id = $1 order by captured_at desc limit 1', [t.id]);
    if (!metrics) return;
    for (const rule of await ctx.db.many('select * from automation_rules where workspace_id = $1', [t.workspace_id])) {
      const watched = rule.account_ids as string[];
      if (watched.length && !watched.includes(t.social_account_id)) continue;
      if (metrics[rule.metric] === null || Number(metrics[rule.metric]) < rule.threshold) continue;
      // Claimed before acting, so a retry or a second worker cannot act twice.
      const claim = await ctx.db.query(
        `insert into automation_runs (rule_id, target_id, status, at) values ($1,$2,'running',$3) on conflict do nothing`, [rule.id, t.id, ctx.now()]);
      if (!claim.rowCount) continue;
      const finish = (status: string, detail: string | null, postId: string | null = null) => ctx.db.query(
        'update automation_runs set status = $3, detail = $4, result_post_id = $5 where rule_id = $1 and target_id = $2', [rule.id, t.id, status, detail?.slice(0, 500) ?? null, postId]);
      try {
        const out = await act(ctx, adapters, rule, t);
        await finish('done', out.detail, out.postId);
        await emit(ctx, t.workspace_id, 'automation.ran', { ruleId: rule.id, name: rule.name, postId: t.post_id, action: rule.action });
      } catch (e: any) {
        await finish('failed', e.message);
      }
    }
  };
}

async function act(ctx: Ctx, adapters: Adapters, rule: any, t: any): Promise<{ detail: string; postId: string | null }> {
  const member = await ctx.db.one('select role from workspace_members where workspace_id = $1 and user_id = $2', [t.workspace_id, rule.created_by]);
  if (!member || !['owner', 'admin'].includes(member.role)) throw new Error('The person who made this rule no longer has access');
  const actor: Actor = { type: 'user', id: rule.created_by, userId: rule.created_by, workspaceId: t.workspace_id, role: member.role, scopes: ['read', 'draft', 'publish', 'media'] };
  const platform = t.platform as PlatformId;
  const adapter = adapters[platform];
  const text = String(rule.text).replaceAll('{link}', t.external_url ?? '');

  if (rule.action === 'notify') return { detail: 'Notified the team', postId: null };
  if (rule.action === 'repost') {
    if (!adapter.repost) throw new Error(`${PLATFORMS[platform].name} cannot repost through its API`);
    await adapter.repost(await getAccountRef(ctx, adapters, t.workspace_id, t.social_account_id), t.external_post_id);
    return { detail: 'Reposted', postId: null };
  }
  if (rule.action === 'comment') {
    const account = await getAccountRef(ctx, adapters, t.workspace_id, t.social_account_id);
    if (adapter.comment) await adapter.comment(account, t.external_post_id, text);
    // Threaded platforms have no separate comments: a reply to the post is the comment.
    else if (['x', 'threads', 'bluesky', 'mastodon', 'farcaster', 'nostr', 'sandbox'].includes(platform)) {
      await adapter.publish(account, { text, media: [], overrides: {}, idempotencyKey: `auto-${rule.id}-${t.id}`, replyTo: { rootId: t.external_post_id, parentId: t.external_post_id } });
    } else throw new Error(`${PLATFORMS[platform].name} cannot add a comment through its API`);
    return { detail: 'Comment added', postId: null };
  }

  const accounts = await ctx.db.many('select id, platform from social_accounts where workspace_id = $1', [t.workspace_id]);
  const targets = accounts.filter(a => (rule.target_account_ids as string[]).includes(a.id));
  if (!targets.length) throw new Error('None of the chosen accounts is connected any more');
  const body = text.trim() ? text : String(t.body);
  const post = await createPost(ctx, actor, {
    text: body,
    targets: targets.map(a => ({ accountId: a.id, overrides: PLATFORMS[a.platform as PlatformId].overrides.some(o => o.name === 'title') ? { title: body.split('\n')[0]!.slice(0, 100) } : {} })),
  } as any);
  if (rule.mode === 'publish') await publishPost(ctx, actor, post.id);
  return { detail: rule.mode === 'publish' ? 'Posted to other accounts' : 'Saved a draft for other accounts', postId: post.id };
}

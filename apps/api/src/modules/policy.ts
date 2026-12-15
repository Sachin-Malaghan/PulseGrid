// Agent autonomy levels, caps, content rules, anomaly auto-pause and audit (design §6.5, §6.6).
import { audit, emit, type Actor, type AgentGrant, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { forbidden } from '../lib/errors.ts';

export type Decision = { action: 'allow' } | { action: 'approval'; reason: string };

/** Reading untrusted content makes anything that leaves the system need a person for this long. */
export const UNTRUSTED_TAINT_MS = 30 * 60_000;
const BURST_LIMIT = 10;
const BURST_WINDOW_MS = 10 * 60_000;

export async function recordAction(ctx: Ctx, grant: AgentGrant, tool: string, input: string, result: string) {
  await ctx.db.query('insert into agent_actions (id, workspace_id, grant_id, tool, input_summary, result, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
    [id('act'), grant.workspaceId, grant.id, tool, input.slice(0, 300), result.slice(0, 300), ctx.now()]);
}

export async function markUntrustedRead(ctx: Ctx, actor: Actor) {
  if (!actor.grant) return;
  actor.grant.lastUntrustedReadAt = ctx.now();
  await ctx.db.query('update agent_grants set last_untrusted_read_at = $2 where id = $1', [actor.grant.id, ctx.now()]);
}

export async function pauseGrant(ctx: Ctx, grant: AgentGrant, reason: string) {
  await ctx.db.tx(async () => {
    const r = await ctx.db.query(`update agent_grants set status = 'paused', paused_reason = $2 where id = $1 and status = 'active'`, [grant.id, reason]);
    if (!r.rowCount) return;
    await audit(ctx, { type: 'system', id: 'policy', workspaceId: grant.workspaceId }, 'agent.auto_paused', { grantId: grant.id, reason });
    await emit(ctx, grant.workspaceId, 'agent.paused', { grantId: grant.id, name: grant.clientName, reason });
  });
}

/** Thrown refusals also count toward auto-pause. */
async function deny(ctx: Ctx, grant: AgentGrant, message: string): Promise<never> {
  await recordAction(ctx, grant, 'policy', message, 'denied');
  const recent = await ctx.db.one(`select count(*) as n from agent_actions where grant_id = $1 and result = 'denied' and created_at > $2`,
    [grant.id, new Date(ctx.now().getTime() - BURST_WINDOW_MS)]);
  if (Number(recent!.n) >= 8) await pauseGrant(ctx, grant, 'repeated policy violations');
  throw forbidden(message);
}

export async function checkPlatforms(ctx: Ctx, actor: Actor, platforms: string[]) {
  const g = actor.grant;
  if (!g?.platformAllowlist.length) return;
  const blocked = platforms.filter(p => !g.platformAllowlist.includes(p));
  if (blocked.length) await deny(ctx, g, `This access does not include: ${[...new Set(blocked)].join(', ')}`);
}

export async function checkContent(ctx: Ctx, actor: Actor, texts: string[]) {
  const g = actor.grant;
  if (!g) return;
  for (const text of texts) {
    const lower = text.toLowerCase();
    const banned = g.limits.bannedTerms.find(t => lower.includes(t.toLowerCase()));
    if (banned) await deny(ctx, g, `The text contains a banned term: "${banned}"`);
    if (!g.limits.allowLinks && /https?:\/\/|www\./i.test(text)) await deny(ctx, g, 'This access does not allow links');
  }
}

export function assertCanWrite(actor: Actor) {
  if (actor.grant?.autonomy === 'read_only') throw forbidden('This access is read-only');
}

/** May this actor send `count` items to the outside world right now? */
export async function decideOutbound(ctx: Ctx, actor: Actor, opts: { count: number; at: Date; tool: string; platforms: string[] }): Promise<Decision> {
  const g = actor.grant;
  if (!g) {
    // A person: editors draft, approvers and above publish (design §4.1).
    if (actor.role === 'editor' && await approvalsRequired(ctx, actor.workspaceId)) return { action: 'approval', reason: 'Editors need an approver' };
    return { action: 'allow' };
  }
  assertCanWrite(actor);
  await checkPlatforms(ctx, actor, opts.platforms);
  if (g.autonomy === 'draft_only') await deny(ctx, g, 'This access is draft-only. Use submit_for_approval so a person can publish.');
  if (g.autonomy === 'approval_required') return { action: 'approval', reason: 'This access needs approval for everything it sends' };
  if (g.lastUntrustedReadAt && ctx.now().getTime() - new Date(g.lastUntrustedReadAt).getTime() < UNTRUSTED_TAINT_MS) {
    return { action: 'approval', reason: 'The agent recently read untrusted content (comments or messages)' };
  }

  const since = async (ms: Date) => Number((await ctx.db.one(
    `select coalesce(sum(cast(input_summary as int)),0) as n from agent_actions where grant_id = $1 and tool = 'outbound' and created_at > $2`, [g.id, ms]))!.n);
  if (await since(new Date(ctx.now().getTime() - BURST_WINDOW_MS)) + opts.count > BURST_LIMIT) {
    await pauseGrant(ctx, g, 'unusual burst of publishing');
    throw forbidden('This access was paused because of an unusual burst of publishing');
  }
  if (await since(new Date(ctx.now().getTime() - 864e5)) + opts.count > g.limits.dailyPostCap) return { action: 'approval', reason: 'Daily cap reached' };
  if (await since(new Date(ctx.now().getTime() - 30 * 864e5)) + opts.count > g.limits.monthlyPostCap) return { action: 'approval', reason: 'Monthly budget reached' };
  if (g.autonomy === 'limited_autopublish' && g.limits.allowedHoursUtc) {
    const [from, to] = g.limits.allowedHoursUtc;
    const hour = opts.at.getUTCHours();
    const inside = from < to ? hour >= from && hour < to : hour >= from || hour < to;
    if (!inside) return { action: 'approval', reason: 'Outside the allowed hours' };
  }
  await recordAction(ctx, g, 'outbound', String(opts.count), 'allowed');
  return { action: 'allow' };
}

export async function approvalsRequired(ctx: Ctx, workspaceId: string) {
  return !!(await ctx.db.one(`select 1 from workspace_members where workspace_id = $1 and role = 'approver'`, [workspaceId]));
}

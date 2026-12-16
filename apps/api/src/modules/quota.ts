// Daily publishing quotas per platform, shared per project or per account (update checklist 5.5).
import { DEFAULT_QUOTAS, type PlatformId, type Quota } from '@pulsegrid/shared';
import { emit, type Ctx } from '../context.ts';

export function quotaFor(ctx: Ctx, platform: PlatformId): Quota | undefined {
  const set = Number(ctx.config.env_[`QUOTA_${platform.toUpperCase()}_PER_DAY`]);
  const base = DEFAULT_QUOTAS[platform];
  return set > 0 ? { limit: set, scope: base?.scope ?? 'account' } : base;
}
const day = (ctx: Ctx) => ctx.now().toISOString().slice(0, 10);
/** Quota days run midnight to midnight UTC. */
export const resetsAt = (ctx: Ctx) => new Date(Date.parse(day(ctx)) + 864e5);

/** Takes units from today's bucket, or returns false without taking any. */
export async function reserve(ctx: Ctx, workspaceId: string, platform: PlatformId, accountId: string, cost: number): Promise<boolean> {
  const q = quotaFor(ctx, platform);
  if (!q) return true;
  if (cost > q.limit) return false;
  const key = q.scope === 'project' ? 'app' : accountId;
  const r = await ctx.db.one<{ used: number }>(
    `insert into quota_usage (platform, scope_key, day, used) values ($1,$2,$3,$4)
     on conflict (platform, scope_key, day) do update set used = quota_usage.used + $4 where quota_usage.used + $4 <= $5 returning used`,
    [platform, key, day(ctx), cost, q.limit]);
  if (!r) return false;
  for (const percent of [70, 90]) {
    const mark = Math.ceil((q.limit * percent) / 100);
    if (r.used >= mark && r.used - cost < mark) await emit(ctx, workspaceId, 'quota.threshold', { platform, percent, used: r.used, limit: q.limit });
  }
  return true;
}

/** Gives units back when we know nothing was posted. */
export async function release(ctx: Ctx, platform: PlatformId, accountId: string, cost: number) {
  const q = quotaFor(ctx, platform);
  if (q) await ctx.db.query('update quota_usage set used = greatest(used - $4, 0) where platform = $1 and scope_key = $2 and day = $3',
    [platform, q.scope === 'project' ? 'app' : accountId, day(ctx), cost]);
}

export async function listQuotas(ctx: Ctx, workspaceId: string) {
  const out = [];
  for (const a of await ctx.db.many('select id, platform, display_name from social_accounts where workspace_id = $1 order by platform', [workspaceId])) {
    const q = quotaFor(ctx, a.platform);
    if (!q) continue;
    const r = await ctx.db.one<{ used: number }>('select used from quota_usage where platform = $1 and scope_key = $2 and day = $3',
      [a.platform, q.scope === 'project' ? 'app' : a.id, day(ctx)]);
    out.push({ accountId: a.id, accountName: a.display_name, platform: a.platform as PlatformId, scope: q.scope, used: r?.used ?? 0, limit: q.limit, resetsAt: resetsAt(ctx).toISOString() });
  }
  return out;
}

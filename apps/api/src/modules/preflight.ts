// "Will posting work?" checks, shown with fix steps when connecting and on demand (update checklist 5.4).
import { capabilitiesFor, PLATFORMS, type PlatformId } from '@pulsegrid/shared';
import { emit, type Ctx } from '../context.ts';
import { notFound } from '../lib/errors.ts';
import type { Adapters } from './adapters/index.ts';
import type { PreflightCheck } from './adapters/types.ts';
import { getAccountRef } from './connections.ts';

export async function runPreflight(ctx: Ctx, adapters: Adapters, workspaceId: string, accountId: string) {
  const r = await ctx.db.one('select * from social_accounts where id = $1 and workspace_id = $2', [accountId, workspaceId]);
  if (!r) throw notFound('Account');
  const platform = r.platform as PlatformId;
  const adapter = adapters[platform];
  const name = PLATFORMS[platform].name;
  const checks: PreflightCheck[] = [];
  const add = (id: string, label: string, ok: boolean, fix?: string) => checks.push({ id, label, ok, ...(ok ? {} : { fix }) });

  add('server', `${name} is set up on this server`, adapter.configured(), 'Add the platform app keys to the server environment (see .env.example).');
  add('real', 'This is a real account', r.status !== 'sample', 'Sample data cannot publish. Connect your own account.');
  add('signed_in', 'Sign-in is still valid', r.status !== 'needs_reauth', 'Disconnect and connect the account again.');
  const expires = r.token_expires_at && !r.refresh_token_enc ? new Date(r.token_expires_at).getTime() - ctx.now().getTime() : undefined;
  if (expires !== undefined) add('expiry', 'Access does not expire this week', expires > 7 * 864e5, 'Connect the account again before it expires.');

  if (checks.every(c => c.ok) && PLATFORMS[platform as PlatformId].publish !== 'assisted') {
    try {
      const account = await getAccountRef(ctx, adapters, workspaceId, accountId);
      if (adapter.preflight) checks.push(...await adapter.preflight(account));
      else if (adapter.fetchFollowers) { await adapter.fetchFollowers(account); add('live', `${name} answers for this account`, true); }
    } catch (e: any) {
      add('live', `${name} answers for this account`, false, e.message);
    }
  }
  const type = capabilitiesFor(platform).requiredAccountType;
  if (type) add('type', `Account type: ${type}`, true);

  const result = { ok: checks.every(c => c.ok), checks, checkedAt: ctx.now().toISOString() };
  await ctx.db.query('update social_accounts set preflight = $2, preflight_checked_at = $3 where id = $1', [accountId, result, ctx.now()]);
  if (!result.ok && r.status !== 'sample') await emit(ctx, workspaceId, 'connection.preflight_failed', { accountId, platform, name: r.display_name });
  return result;
}

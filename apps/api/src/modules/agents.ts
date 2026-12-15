// Agent grants, API keys, service clients and the kill switch (design §6, §7).
import { z } from 'zod';
import { AUTONOMY_LEVELS, DELEGABLE_SCOPES, PLATFORM_IDS, agentLimitsSchema } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id, sha256, token } from '../lib/crypto.ts';
import { AppError, badRequest, notFound } from '../lib/errors.ts';
import { requireHuman, toGrant } from './auth/guard.ts';

export const grantSettingsSchema = z.object({
  scopes: z.array(z.enum(DELEGABLE_SCOPES as [string, ...string[]])).min(1),
  platformAllowlist: z.array(z.enum(PLATFORM_IDS)).default([]),
  autonomy: z.enum(AUTONOMY_LEVELS).default('draft_only'),
  limits: agentLimitsSchema.prefault({}),
});
export type GrantSettings = z.input<typeof grantSettingsSchema>;

export async function createGrant(ctx: Ctx, actor: Actor, clientId: string, clientName: string, settings: GrantSettings) {
  requireHuman(actor);
  const s = grantSettingsSchema.parse(settings);
  // Sending without a person in the loop is for admins to hand out.
  if ((s.autonomy === 'limited_autopublish' || s.autonomy === 'full_autopublish') && !['owner', 'admin'].includes(actor.role)) {
    throw new AppError(403, 'forbidden', 'Only an owner or admin can allow autopublishing');
  }
  const grantId = id('grt');
  await ctx.db.tx(async () => {
    await ctx.db.query(`update agent_grants set status = 'revoked', revoked_at = $4 where client_id = $1 and user_id = $2 and workspace_id = $3 and status <> 'revoked'`,
      [clientId, actor.userId, actor.workspaceId, ctx.now()]);
    await ctx.db.query(
      `insert into agent_grants (id, workspace_id, user_id, client_id, client_name, scopes, platform_allowlist, autonomy_level, limits, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [grantId, actor.workspaceId, actor.userId, clientId, clientName.slice(0, 100), JSON.stringify(s.scopes), JSON.stringify(s.platformAllowlist), s.autonomy, s.limits, ctx.now()]);
    await audit(ctx, actor, 'agent.granted', { grantId, clientName, autonomy: s.autonomy });
  });
  return grantId;
}

export async function listGrants(ctx: Ctx, actor: Actor) {
  const rows = await ctx.db.many(`select g.*, k.prefix from agent_grants g left join api_keys k on k.grant_id = g.id where g.workspace_id = $1 and g.status <> 'revoked' order by g.created_at desc`, [actor.workspaceId]);
  return rows.map(r => ({ ...toGrant(r), kind: r.client_id.startsWith('apikey:') ? 'api_key' : 'oauth', keyPrefix: r.prefix ?? null, pausedReason: r.paused_reason, createdAt: r.created_at }));
}

async function ownGrant(ctx: Ctx, actor: Actor, grantId: string) {
  const g = await ctx.db.one(`select * from agent_grants where id = $1 and workspace_id = $2 and status <> 'revoked'`, [grantId, actor.workspaceId]);
  if (!g) throw notFound('Grant');
  if (g.user_id !== actor.userId && !['owner', 'admin'].includes(actor.role)) throw new AppError(403, 'forbidden', 'Only its creator or an admin can change this');
  return g;
}

export async function updateGrant(ctx: Ctx, actor: Actor, grantId: string, patch: Partial<GrantSettings> & { status?: 'active' | 'paused' }) {
  requireHuman(actor);
  const g = await ownGrant(ctx, actor, grantId);
  const next = grantSettingsSchema.parse({
    scopes: patch.scopes ?? g.scopes, platformAllowlist: patch.platformAllowlist ?? g.platform_allowlist,
    autonomy: patch.autonomy ?? g.autonomy_level, limits: patch.limits ?? g.limits,
  });
  if (next.autonomy !== g.autonomy_level && next.autonomy.endsWith('autopublish') && !['owner', 'admin'].includes(actor.role)) {
    throw new AppError(403, 'forbidden', 'Only an owner or admin can allow autopublishing');
  }
  await ctx.db.query(
    `update agent_grants set scopes = $2, platform_allowlist = $3, autonomy_level = $4, limits = $5, status = coalesce($6, status), paused_reason = case when $6 = 'active' then null else paused_reason end where id = $1`,
    [grantId, JSON.stringify(next.scopes), JSON.stringify(next.platformAllowlist), next.autonomy, next.limits, patch.status ?? null]);
  await audit(ctx, actor, 'agent.updated', { grantId, autonomy: next.autonomy, status: patch.status });
}

export async function revokeGrant(ctx: Ctx, actor: Actor, grantId: string) {
  requireHuman(actor);
  await ownGrant(ctx, actor, grantId);
  await ctx.db.tx(async () => {
    await ctx.db.query(`update agent_grants set status = 'revoked', revoked_at = $2 where id = $1`, [grantId, ctx.now()]);
    await ctx.db.query('delete from api_keys where grant_id = $1', [grantId]);
    await audit(ctx, actor, 'agent.revoked', { grantId });
  });
}

/** Revoke every agent and key in the workspace at once, and hold what they had queued for approval. */
export async function killSwitch(ctx: Ctx, actor: Actor) {
  requireHuman(actor);
  return ctx.db.tx(async () => {
    const revoked = await ctx.db.query(`update agent_grants set status = 'revoked', revoked_at = $2 where workspace_id = $1 and status <> 'revoked'`, [actor.workspaceId, ctx.now()]);
    await ctx.db.query('delete from api_keys where workspace_id = $1', [actor.workspaceId]);
    await ctx.db.query(`update approvals set state = 'rejected', decided_at = $2, comment = 'kill switch' where workspace_id = $1 and state = 'pending' and requested_by_type <> 'user'`, [actor.workspaceId, ctx.now()]);
    await ctx.db.query(`update posts set status = 'draft', approval_state = 'none' where workspace_id = $1 and author_type <> 'user' and status in ('scheduled','pending_approval')`, [actor.workspaceId]);
    await ctx.db.query(`update post_targets t set status = 'draft' from posts p where p.id = t.post_id and p.workspace_id = $1 and p.status = 'draft' and t.status = 'queued'`, [actor.workspaceId]);
    await ctx.db.query(`update inbox_messages set state = 'rejected' where workspace_id = $1 and state in ('queued','pending_approval') and author_handle <> 'you'`, [actor.workspaceId]);
    await audit(ctx, actor, 'agent.kill_switch', { revoked: revoked.rowCount });
    return { revoked: revoked.rowCount };
  });
}

export async function agentActions(ctx: Ctx, actor: Actor, grantId?: string) {
  requireHuman(actor);
  return ctx.db.many(
    `select a.id, a.tool, a.input_summary as input, a.result, a.created_at as at, g.client_name as "clientName", a.grant_id as "grantId"
       from agent_actions a join agent_grants g on g.id = a.grant_id where a.workspace_id = $1 and ($2::text is null or a.grant_id = $2) order by a.created_at desc limit 200`,
    [actor.workspaceId, grantId ?? null]);
}

export async function createApiKey(ctx: Ctx, actor: Actor, input: { name: string; expiresInDays?: number; ipAllowlist?: string[] } & GrantSettings) {
  requireHuman(actor);
  if (!input.name?.trim()) throw badRequest('Name the key');
  const keyId = id('key');
  const secret = `mk_${token()}`;
  const grantId = await createGrant(ctx, actor, `apikey:${keyId}`, input.name, input);
  await ctx.db.query('insert into api_keys (id, workspace_id, user_id, name, hash, prefix, grant_id, ip_allowlist, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [keyId, actor.workspaceId, actor.userId, input.name.slice(0, 100), sha256(secret), secret.slice(0, 7), grantId, JSON.stringify(input.ipAllowlist ?? []),
      input.expiresInDays ? new Date(ctx.now().getTime() + input.expiresInDays * 864e5) : null]);
  return { id: keyId, grantId, key: secret };
}

/** A confidential OAuth client for headless automations (client credentials grant). */
export async function createServiceClient(ctx: Ctx, actor: Actor, input: { name: string } & GrantSettings) {
  requireHuman(actor, 'owner', 'admin');
  const clientId = id('svc');
  const clientSecret = token(36);
  await ctx.db.query(`insert into oidc_models (model, id, payload) values ('Client', $1, $2)`, [clientId, {
    client_id: clientId, client_secret: clientSecret, client_name: input.name, grant_types: ['client_credentials'],
    response_types: [], redirect_uris: [], token_endpoint_auth_method: 'client_secret_basic', scope: input.scopes.join(' '),
  }]);
  const grantId = await createGrant(ctx, actor, clientId, input.name, input);
  return { clientId, clientSecret, grantId, tokenUrl: `${ctx.config.baseUrl}/oauth/token` };
}

export async function idempotent<T>(ctx: Ctx, actor: Actor, key: string | undefined, request: unknown, fn: () => Promise<T>): Promise<T> {
  if (!key) return fn();
  const scoped = `${actor.id}:${key.slice(0, 200)}`;
  const hash = sha256(JSON.stringify(request));
  const inserted = await ctx.db.query('insert into idempotency_keys (workspace_id, key, request_hash, created_at) values ($1,$2,$3,$4) on conflict do nothing',
    [actor.workspaceId, scoped, hash, ctx.now()]);
  if (!inserted.rowCount) {
    const row = (await ctx.db.one('select request_hash, response from idempotency_keys where workspace_id = $1 and key = $2', [actor.workspaceId, scoped]))!;
    if (row.request_hash !== hash) throw new AppError(422, 'idempotency_mismatch', 'This idempotency key was used for a different request');
    if (row.response === null) throw new AppError(409, 'in_progress', 'The first request with this key is still running');
    return row.response.value as T;
  }
  try {
    const value = await fn();
    await ctx.db.query('update idempotency_keys set response = $3 where workspace_id = $1 and key = $2', [actor.workspaceId, scoped, { value }]);
    return value;
  } catch (e) {
    await ctx.db.query('delete from idempotency_keys where workspace_id = $1 and key = $2', [actor.workspaceId, scoped]);
    throw e;
  }
}

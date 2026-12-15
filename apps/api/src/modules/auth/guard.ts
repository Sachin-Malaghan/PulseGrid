// Resolves every request to an Actor: web session, API key, or OAuth access token.
import type { FastifyRequest } from 'fastify';
import type Provider from 'oidc-provider';
import { SCOPES, agentLimitsSchema, type Role, type Scope } from '@pulsegrid/shared';
import type { Actor, AgentGrant, Ctx } from '../../context.ts';
import { sha256 } from '../../lib/crypto.ts';
import { AppError, forbidden, unauthorized } from '../../lib/errors.ts';
import { getSession, isSteppedUp } from './service.ts';
import { FIRST_PARTY_CLIENTS } from './oauth.ts';

export const SESSION_COOKIE = 'pg_session';

const ROLE_SCOPES: Record<Role, Scope[]> = {
  owner: [...SCOPES],
  admin: [...SCOPES],
  editor: ['read', 'draft', 'publish', 'media', 'analytics', 'inbox.read', 'inbox.draft', 'inbox.reply'],
  approver: ['read', 'draft', 'publish', 'media', 'analytics', 'inbox.read', 'inbox.draft', 'inbox.reply'],
  viewer: ['read', 'analytics', 'inbox.read'],
};
export const roleScopes = (role: Role) => ROLE_SCOPES[role];

export function toGrant(r: any): AgentGrant {
  return {
    id: r.id, workspaceId: r.workspace_id, userId: r.user_id, clientId: r.client_id, clientName: r.client_name,
    scopes: r.scopes, platformAllowlist: r.platform_allowlist, autonomy: r.autonomy_level,
    limits: agentLimitsSchema.parse(r.limits ?? {}), status: r.status, lastUntrustedReadAt: r.last_untrusted_read_at,
  };
}

async function membership(ctx: Ctx, userId: string, workspaceId?: string) {
  return ctx.db.one<{ workspace_id: string; role: Role }>(
    `select m.workspace_id, m.role from workspace_members m join workspaces w on w.id = m.workspace_id
      where m.user_id = $1 ${workspaceId ? 'and m.workspace_id = $2' : ''} order by w.created_at limit 1`,
    workspaceId ? [userId, workspaceId] : [userId]);
}

/** A delegated actor never exceeds either its grant or the current role of the person who granted it. */
async function delegated(ctx: Ctx, type: 'api_key' | 'agent', actorId: string, grantRow: any): Promise<Actor> {
  if (!grantRow || grantRow.status === 'revoked') throw unauthorized('This access was revoked.');
  if (grantRow.status === 'paused') throw forbidden(`This access is paused: ${grantRow.paused_reason ?? 'by the user'}.`);
  const m = await membership(ctx, grantRow.user_id, grantRow.workspace_id);
  if (!m) throw unauthorized('The granting user no longer belongs to this workspace.');
  const grant = toGrant(grantRow);
  const allowed = new Set(roleScopes(m.role));
  return { type, id: actorId, userId: grant.userId, workspaceId: grant.workspaceId, role: m.role, grant, scopes: grant.scopes.filter(s => allowed.has(s) && s !== 'manage') };
}

export async function resolveBearer(ctx: Ctx, provider: Provider, header: string, ip: string): Promise<Actor> {
  const value = header.slice('Bearer '.length).trim();
  if (value.startsWith('mk_')) {
    const key = await ctx.db.one('select * from api_keys where hash = $1', [sha256(value)]);
    if (!key || (key.expires_at && new Date(key.expires_at) < ctx.now())) throw unauthorized('Invalid or expired API key');
    if (key.ip_allowlist.length && !key.ip_allowlist.includes(ip)) throw forbidden('This API key is not allowed from your IP address');
    await ctx.db.query('update api_keys set last_used_at = $2 where id = $1', [key.id, ctx.now()]);
    return delegated(ctx, 'api_key', key.id, await ctx.db.one('select * from agent_grants where id = $1', [key.grant_id]));
  }
  const access = await provider.AccessToken.find(value);
  if (access?.accountId && access.clientId) {
    if (FIRST_PARTY_CLIENTS.has(access.clientId)) {
      const m = await membership(ctx, access.accountId);
      if (!m) throw unauthorized();
      return { type: 'user', id: access.accountId, userId: access.accountId, workspaceId: m.workspace_id, role: m.role, scopes: roleScopes(m.role) };
    }
    const grant = await ctx.db.one(`select * from agent_grants where client_id = $1 and user_id = $2 order by created_at desc limit 1`, [access.clientId, access.accountId]);
    const actor = await delegated(ctx, 'agent', access.clientId, grant);
    // The token may carry fewer scopes than the grant.
    const tokenScopes = new Set((access.scope ?? '').split(' '));
    return { ...actor, scopes: actor.scopes.filter(s => tokenScopes.has(s)) };
  }
  const cc = await provider.ClientCredentials.find(value);
  if (cc?.clientId) {
    return delegated(ctx, 'agent', cc.clientId, await ctx.db.one('select * from agent_grants where client_id = $1 order by created_at desc limit 1', [cc.clientId]));
  }
  throw unauthorized('Invalid access token');
}

export interface UserSession { userId: string; sessionId: string; steppedUp: boolean }

export async function readSession(ctx: Ctx, req: FastifyRequest): Promise<UserSession | undefined> {
  const raw = req.cookies[SESSION_COOKIE];
  if (!raw) return undefined;
  const s = await getSession(ctx, raw);
  return s && { userId: s.user_id, sessionId: s.id, steppedUp: isSteppedUp(ctx, s.step_up_at) };
}

export async function requireSession(ctx: Ctx, req: FastifyRequest): Promise<UserSession> {
  const s = await readSession(ctx, req);
  if (!s) throw unauthorized();
  return s;
}

/** Sensitive actions need a sign-in or confirmation within the last few minutes (design §5.2). */
export async function requireSteppedUp(ctx: Ctx, req: FastifyRequest): Promise<UserSession> {
  const s = await requireSession(ctx, req);
  if (!s.steppedUp) throw new AppError(403, 'step_up_required', 'Confirm it is you to continue.');
  return s;
}

export async function resolveActor(ctx: Ctx, provider: Provider, req: FastifyRequest): Promise<Actor> {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const actor = await resolveBearer(ctx, provider, header, req.ip);
    // First-party mobile tokens may switch workspace like a web session.
    const wanted = req.headers['x-workspace-id'];
    if (actor.type === 'user' && typeof wanted === 'string') return userActor(ctx, actor.userId, wanted);
    return actor;
  }
  const session = await requireSession(ctx, req);
  const wanted = req.headers['x-workspace-id'] ?? (req.query as any)?.workspaceId;
  return userActor(ctx, session.userId, typeof wanted === 'string' ? wanted : undefined);
}

async function userActor(ctx: Ctx, userId: string, workspaceId?: string): Promise<Actor> {
  const m = await membership(ctx, userId, workspaceId);
  if (!m) throw forbidden('You are not a member of this workspace');
  return { type: 'user', id: userId, userId, workspaceId: m.workspace_id, role: m.role, scopes: roleScopes(m.role) };
}

export function requireScope(actor: Actor, scope: Scope) {
  if (!actor.scopes.includes(scope)) throw forbidden(`Missing permission: ${scope}`);
}
/** For actions only a person may take: approvals, grants, keys, members, billing. */
export function requireHuman(actor: Actor, ...roles: Role[]) {
  if (actor.type !== 'user') throw forbidden('Only a signed-in person can do this');
  if (roles.length && !roles.includes(actor.role)) throw forbidden(`Requires role: ${roles.join(' or ')}`);
}

// Workspaces, members, invites, templates, export and deletion (design §4.1, §19).
import { ROLES, type Role } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id, sha256, token } from '../lib/crypto.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { requireHuman } from './auth/guard.ts';
import { planLimit } from './billing.ts';
import type { Storage } from './media.ts';

export const myWorkspaces = (ctx: Ctx, userId: string) => ctx.db.many(
  `select w.id, w.name, m.role from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by w.created_at`, [userId]);

export const members = (ctx: Ctx, workspaceId: string) => ctx.db.many(
  `select u.id as "userId", u.email, u.name, m.role from workspace_members m join users u on u.id = m.user_id where m.workspace_id = $1 order by u.email`, [workspaceId]);

export async function invite(ctx: Ctx, actor: Actor, email: string, role: Role) {
  requireHuman(actor, 'owner', 'admin');
  if (!ROLES.includes(role) || role === 'owner') throw badRequest('Choose admin, editor, approver or viewer');
  await planLimit(ctx, actor.workspaceId, 'members');
  const secret = token();
  await ctx.db.query('insert into invites (id, workspace_id, email, role, token_hash, expires_at) values ($1,$2,$3,$4,$5,$6)',
    [id('inv'), actor.workspaceId, email.toLowerCase(), role, sha256(secret), new Date(ctx.now().getTime() + 7 * 864e5)]);
  await ctx.mail({ to: email, subject: 'You were invited to a workspace', text: `Join: ${ctx.config.baseUrl}/invite?token=${secret}\nThe link works for 7 days, after you sign in with ${email}.` });
  await audit(ctx, actor, 'member.invited', { email, role });
}

export async function acceptInvite(ctx: Ctx, userId: string, secret: string) {
  return ctx.db.tx(async () => {
    const inv = await ctx.db.one('select * from invites where token_hash = $1 and expires_at > $2 for update', [sha256(secret), ctx.now()]);
    if (!inv) throw notFound('Invitation');
    const user = await ctx.db.one('select email from users where id = $1', [userId]);
    if (user?.email !== inv.email) throw forbidden(`This invitation is for ${inv.email}. Sign in with that address.`);
    await ctx.db.query('insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3) on conflict do nothing', [inv.workspace_id, userId, inv.role]);
    await ctx.db.query('delete from invites where id = $1', [inv.id]);
    return { workspaceId: inv.workspace_id as string };
  });
}

async function target(ctx: Ctx, actor: Actor, userId: string) {
  const m = await ctx.db.one<{ role: Role }>('select role from workspace_members where workspace_id = $1 and user_id = $2', [actor.workspaceId, userId]);
  if (!m) throw notFound('Member');
  if (m.role === 'owner') throw conflict('The owner cannot be changed or removed');
  return m;
}

export async function setRole(ctx: Ctx, actor: Actor, userId: string, role: Role) {
  requireHuman(actor, 'owner', 'admin');
  if (!ROLES.includes(role) || role === 'owner') throw badRequest('Invalid role');
  await target(ctx, actor, userId);
  await ctx.db.query('update workspace_members set role = $3 where workspace_id = $1 and user_id = $2', [actor.workspaceId, userId, role]);
  await audit(ctx, actor, 'member.role_changed', { userId, role });
}

export async function removeMember(ctx: Ctx, actor: Actor, userId: string) {
  requireHuman(actor, 'owner', 'admin');
  await target(ctx, actor, userId);
  await ctx.db.tx(async () => {
    await ctx.db.query('delete from workspace_members where workspace_id = $1 and user_id = $2', [actor.workspaceId, userId]);
    await ctx.db.query(`update agent_grants set status = 'revoked' where workspace_id = $1 and user_id = $2`, [actor.workspaceId, userId]);
    await ctx.db.query('delete from api_keys where workspace_id = $1 and user_id = $2', [actor.workspaceId, userId]);
    await audit(ctx, actor, 'member.removed', { userId });
  });
}

/** Data portability (DPDP / GDPR). Tokens and secrets are deliberately left out. */
export async function exportData(ctx: Ctx, actor: Actor) {
  requireHuman(actor, 'owner', 'admin');
  const all = (sql: string) => ctx.db.many(sql, [actor.workspaceId]);
  return {
    exportedAt: ctx.now().toISOString(),
    members: await members(ctx, actor.workspaceId),
    accounts: await all('select id, platform, display_name, created_at from social_accounts where workspace_id = $1'),
    posts: await all('select * from posts where workspace_id = $1'),
    targets: await all('select * from post_targets where workspace_id = $1'),
    media: await all('select id, filename, mime_type, size_bytes, created_at from media_assets where workspace_id = $1'),
    inbox: await all('select * from inbox_messages where workspace_id = $1'),
    metrics: await all('select * from metrics_raw where workspace_id = $1'),
    auditLog: await all('select * from audit_log where workspace_id = $1'),
  };
}

export async function deleteWorkspace(ctx: Ctx, storage: Storage, workspaceId: string) {
  const files = await ctx.db.many('select storage_key, thumb_key from media_assets where workspace_id = $1', [workspaceId]);
  await ctx.db.tx(async () => {
    // Children without a cascading foreign key, and rows that would block the cascade.
    await ctx.db.query('delete from posts where workspace_id = $1', [workspaceId]);
    for (const table of ['approvals', 'inbox_messages', 'metrics_raw', 'agent_actions', 'webhook_deliveries', 'outbox', 'jobs', 'idempotency_keys', 'notifications', 'usage_events', 'invoices', 'audit_log']) {
      await ctx.db.query(`delete from ${table} where workspace_id = $1`, [workspaceId]);
    }
    await ctx.db.query('delete from workspaces where id = $1', [workspaceId]);
  });
  for (const f of files) {
    await storage.delete(f.storage_key);
    if (f.thumb_key) await storage.delete(f.thumb_key);
  }
}

export async function deleteAccount(ctx: Ctx, storage: Storage, userId: string) {
  const owned = await ctx.db.many('select id from workspaces where owner_id = $1', [userId]);
  for (const w of owned) {
    const others = await ctx.db.one('select 1 from workspace_members where workspace_id = $1 and user_id <> $2', [w.id, userId]);
    if (others) throw conflict('Remove the other members of your workspaces before deleting your account');
  }
  for (const w of owned) await deleteWorkspace(ctx, storage, w.id);
  await ctx.db.query('delete from users where id = $1', [userId]);
}

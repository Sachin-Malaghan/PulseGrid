// Connecting social accounts, the encrypted token vault, refresh and health (design §4.2).
import { createHash } from 'node:crypto';
import { PLATFORMS, type Account, type PlatformId, PAID_PLATFORMS } from '@pulsegrid/shared';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id, sha256, token } from '../lib/crypto.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import type { Adapters } from './adapters/index.ts';
import { PlatformError } from './adapters/base.ts';
import type { AccountRef, ConnectedAccount } from './adapters/types.ts';
import { planLimit } from './billing.ts';

const hidden = (ctx: Ctx, platform: PlatformId) => PAID_PLATFORMS.includes(platform) && ctx.config.env_.SHOW_PAID_SERVICES !== 'true';
const assertShown = (ctx: Ctx, platform: PlatformId) => {
  if (hidden(ctx, platform)) throw badRequest(`${PLATFORMS[platform].name} is a paid service and is switched off. Set SHOW_PAID_SERVICES=true to use it.`);
};
const redirectUri = (ctx: Ctx, platform: string) => `${ctx.config.baseUrl}/connections/${platform}/callback`;

export function toAccount(ctx: Ctx, r: any): Account {
  const expiring = r.token_expires_at && !r.refresh_token_enc && new Date(r.token_expires_at).getTime() - ctx.now().getTime() < 7 * 864e5;
  return { id: r.id, platform: r.platform, displayName: r.display_name, status: r.status === 'valid' && expiring ? 'expiring' : r.status, createdAt: r.created_at, preflight: r.preflight ?? null };
}

export async function listAccounts(ctx: Ctx, workspaceId: string) {
  return (await ctx.db.many('select * from social_accounts where workspace_id = $1 order by created_at', [workspaceId])).map(r => toAccount(ctx, r));
}

export function platformCatalog(ctx: Ctx, adapters: Adapters) {
  return Object.values(PLATFORMS).map(p => ({ ...p, available: adapters[p.id].configured() })).filter(p => (p.id !== 'sandbox' || p.available) && !hidden(ctx, p.id));
}

async function save(ctx: Ctx, actor: Actor, platform: PlatformId, accounts: ConnectedAccount[]) {
  const saved: Account[] = [];
  for (const a of accounts) {
    const existing = await ctx.db.one<{ id: string }>('select id from social_accounts where workspace_id = $1 and platform = $2 and external_account_id = $3',
      [actor.workspaceId, platform, a.externalId]);
    if (!existing) await planLimit(ctx, actor.workspaceId, 'accounts');
    const accountId = existing?.id ?? id('acc');
    const row = await ctx.db.one(
      `insert into social_accounts (id, workspace_id, platform, external_account_id, display_name, access_token_enc, refresh_token_enc, token_expires_at, scopes, meta)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (workspace_id, platform, external_account_id) do update set display_name = excluded.display_name,
         access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc,
         token_expires_at = excluded.token_expires_at, scopes = excluded.scopes, meta = excluded.meta, status = 'valid'
       returning *`,
      [accountId, actor.workspaceId, platform, a.externalId, a.displayName.slice(0, 200), ctx.vault.encrypt(a.accessToken, accountId),
        a.refreshToken ? ctx.vault.encrypt(a.refreshToken, accountId) : null, a.expiresAt ?? null, a.scopes ?? null, a.meta ?? {}]);
    saved.push(toAccount(ctx, row));
    await audit(ctx, actor, 'connection.added', { platform, accountId });
  }
  return saved;
}

export async function connectWithCredentials(ctx: Ctx, adapters: Adapters, actor: Actor, platform: PlatformId, fields: Record<string, string>) {
  const adapter = adapters[platform];
  assertShown(ctx, platform);
  if (!adapter?.connect || !adapter.configured()) throw badRequest('This platform cannot be connected with credentials');
  try {
    return await save(ctx, actor, platform, await adapter.connect(fields));
  } catch (e) {
    if (e instanceof PlatformError) throw badRequest(`Could not connect: ${e.message}`);
    throw e;
  }
}

export async function startOAuth(ctx: Ctx, adapters: Adapters, actor: Actor, platform: PlatformId) {
  const adapter = adapters[platform];
  if (!adapter?.authUrl) throw badRequest('This platform does not use OAuth');
  assertShown(ctx, platform);
  if (!adapter.configured()) throw badRequest(`${PLATFORMS[platform].name} is not set up on this server yet: add its app keys to the environment.`);
  const state = token();
  const verifier = token(48);
  await ctx.db.query('insert into auth_challenges (id, data, expires_at) values ($1,$2,$3)',
    [sha256(state), { kind: 'connect', platform, verifier, userId: actor.userId, workspaceId: actor.workspaceId }, new Date(ctx.now().getTime() + 10 * 60_000)]);
  return { url: adapter.authUrl({ state, redirectUri: redirectUri(ctx, platform), codeChallenge: createHash('sha256').update(verifier).digest('base64url') }) };
}

export async function finishOAuth(ctx: Ctx, adapters: Adapters, userId: string, platform: PlatformId, code: string, state: string) {
  const row = await ctx.db.one<{ data: any }>('delete from auth_challenges where id = $1 and expires_at > $2 returning data', [sha256(state), ctx.now()]);
  if (!row || row.data.kind !== 'connect' || row.data.platform !== platform || row.data.userId !== userId) throw badRequest('This connection attempt expired. Try again.');
  const adapter = adapters[platform];
  const accounts = await adapter.exchangeCode!({ code, redirectUri: redirectUri(ctx, platform), codeVerifier: row.data.verifier });
  const actor: Actor = { type: 'user', id: userId, userId, workspaceId: row.data.workspaceId, role: 'admin', scopes: [] };
  return save(ctx, actor, platform, accounts);
}

export async function markNeedsReauth(ctx: Ctx, accountId: string) {
  await ctx.db.tx(async () => {
    const r = await ctx.db.one(`update social_accounts set status = 'needs_reauth' where id = $1 and status <> 'needs_reauth' returning *`, [accountId]);
    if (r) await emit(ctx, r.workspace_id, 'connection.needs_reauth', { accountId, platform: r.platform, name: r.display_name });
  });
}

/** Decrypts tokens for adapter use, refreshing them first when they are about to expire. Never log the result. */
export async function getAccountRef(ctx: Ctx, adapters: Adapters, workspaceId: string, accountId: string): Promise<AccountRef> {
  return ctx.db.tx(async () => {
    // Row lock: two workers must not spend the same rotating refresh token.
    const r = await ctx.db.one('select * from social_accounts where id = $1 and workspace_id = $2 for update', [accountId, workspaceId]);
    if (!r) throw notFound('Account');
    if (r.status === 'sample') throw new PlatformError('permanent', 'This is a sample account, so nothing was sent. Connect a real account to publish.');
    const ref: AccountRef = {
      id: r.id, externalId: r.external_account_id, displayName: r.display_name, meta: r.meta,
      accessToken: ctx.vault.decrypt(r.access_token_enc, r.id),
      refreshToken: r.refresh_token_enc ? ctx.vault.decrypt(r.refresh_token_enc, r.id) : undefined,
    };
    const adapter = adapters[r.platform as PlatformId];
    if (adapter.refreshToken && r.token_expires_at && new Date(r.token_expires_at).getTime() - ctx.now().getTime() < 5 * 60_000) {
      const t = await adapter.refreshToken(ref);
      ref.accessToken = t.accessToken;
      ref.refreshToken = t.refreshToken ?? ref.refreshToken;
      await ctx.db.query(`update social_accounts set access_token_enc = $2, refresh_token_enc = $3, token_expires_at = $4, status = 'valid' where id = $1`,
        [r.id, ctx.vault.encrypt(ref.accessToken, r.id), ref.refreshToken ? ctx.vault.encrypt(ref.refreshToken, r.id) : null, t.expiresAt ?? null]);
    }
    return ref;
  });
}

export async function disconnect(ctx: Ctx, actor: Actor, accountId: string) {
  // Tokens are deleted with the row.
  const r = await ctx.db.one('delete from social_accounts where id = $1 and workspace_id = $2 returning platform', [accountId, actor.workspaceId]);
  if (!r) throw notFound('Account');
  await audit(ctx, actor, 'connection.removed', { platform: r.platform, accountId });
}

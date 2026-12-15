// The product's own OAuth 2.1 / OIDC authorization server (design §5.4), built on the certified oidc-provider library.
import { generateKeyPairSync } from 'node:crypto';
import Provider, { type Adapter, type AdapterPayload, type Configuration } from 'oidc-provider';
import { DELEGABLE_SCOPES, SCOPES } from '@pulsegrid/shared';
import type { Ctx } from '../../context.ts';
import { assertPublicUrl } from '../../lib/net.ts';

export const FIRST_PARTY_CLIENTS = new Set(['pulsegrid-mobile']);

function adapterFor(ctx: Ctx) {
  return class PgAdapter implements Adapter {
    constructor(private model: string) {}
    async upsert(id: string, payload: AdapterPayload, expiresIn: number) {
      await ctx.db.query(
        `insert into oidc_models (model, id, payload, grant_id, user_code, uid, expires_at) values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (model, id) do update set payload = excluded.payload, grant_id = excluded.grant_id,
           user_code = excluded.user_code, uid = excluded.uid, expires_at = excluded.expires_at`,
        [this.model, id, payload, payload.grantId ?? null, payload.userCode ?? null, payload.uid ?? null,
          expiresIn ? new Date(Date.now() + expiresIn * 1000) : null]);
    }
    private async get(column: 'id' | 'user_code' | 'uid', value: string): Promise<AdapterPayload | undefined> {
      const r = await ctx.db.one<{ payload: AdapterPayload }>(
        `select payload from oidc_models where model = $1 and ${column} = $2 and (expires_at is null or expires_at > now())`, [this.model, value]);
      return r?.payload;
    }
    find(id: string) { return this.get('id', id); }
    findByUserCode(code: string) { return this.get('user_code', code); }
    findByUid(uid: string) { return this.get('uid', uid); }
    async consume(id: string) {
      await ctx.db.query(`update oidc_models set payload = jsonb_set(payload, '{consumed}', to_jsonb($3::bigint)) where model = $1 and id = $2`,
        [this.model, id, Math.floor(Date.now() / 1000)]);
    }
    async destroy(id: string) { await ctx.db.query('delete from oidc_models where model = $1 and id = $2', [this.model, id]); }
    async revokeByGrantId(grantId: string) { await ctx.db.query('delete from oidc_models where grant_id = $1', [grantId]); }
  };
}

async function loadJwk(ctx: Ctx) {
  const existing = await ctx.db.one<{ value_enc: string }>(`select value_enc from server_keys where name = 'jwk'`);
  if (existing) return JSON.parse(ctx.vault.decrypt(existing.value_enc, 'jwk'));
  const jwk = { ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256' };
  await ctx.db.query(`insert into server_keys (name, value_enc) values ('jwk', $1) on conflict (name) do nothing`, [ctx.vault.encrypt(JSON.stringify(jwk), 'jwk')]);
  return loadJwk(ctx);
}

export async function createProvider(ctx: Ctx): Promise<Provider> {
  const base = ctx.config.baseUrl;
  const resources = new Set([`${base}/mcp`, `${base}/api`]);
  const configuration: Configuration = {
    adapter: adapterFor(ctx),
    jwks: { keys: [await loadJwk(ctx)] },
    cookies: { keys: [ctx.config.cookieSecret] },
    scopes: ['openid', 'offline_access', ...SCOPES],
    clients: [{
      client_id: 'pulsegrid-mobile',
      client_name: 'PulseGrid mobile app',
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      redirect_uris: ['pulsegrid://callback'],
    }],
    routes: {
      authorization: '/oauth/authorize', token: '/oauth/token', registration: '/oauth/register', revocation: '/oauth/revoke',
      jwks: '/oauth/jwks', userinfo: '/oauth/userinfo', introspection: '/oauth/introspect', end_session: '/oauth/logout',
    },
    features: {
      devInteractions: { enabled: false },
      clientCredentials: { enabled: true },
      revocation: { enabled: true },
      // Client ID Metadata Documents are preferred; Dynamic Client Registration stays for older MCP clients.
      registration: { enabled: true },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03' as never,
        allowFetch: async (_c: unknown, clientId: string) => { await assertPublicUrl(clientId); return true; },
      },
      resourceIndicators: {
        enabled: true,
        defaultResource: async () => `${base}/mcp`,
        useGrantedResource: async () => true,
        getResourceServerInfo: async (_c, resource) => {
          if (!resources.has(resource)) throw new (await import('oidc-provider')).errors.InvalidTarget();
          return { scope: DELEGABLE_SCOPES.join(' '), audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: 3600 };
        },
      },
    },
    ttl: { AccessToken: 900, AuthorizationCode: 60, RefreshToken: 30 * 86400, Grant: 90 * 86400, Session: 14 * 86400, Interaction: 600, ClientCredentials: 3600, IdToken: 900 },
    rotateRefreshToken: true,
    issueRefreshToken: async (_c, client) => client.grantTypeAllowed('refresh_token'),
    interactions: { url: (_c, interaction) => `/oauth-interaction/${interaction.uid}` },
    findAccount: async (_c, sub) => ({ accountId: sub, claims: async () => ({ sub }) }),
  };
  const provider = new Provider(base, configuration);
  provider.proxy = true;
  provider.on('server_error', (_c, err) => console.error(JSON.stringify({ level: 'error', msg: 'oauth server error', error: err.message })));
  return provider;
}

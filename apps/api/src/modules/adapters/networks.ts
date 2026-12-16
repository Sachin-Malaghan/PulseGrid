// VK, listmonk, Moltbook, Whop, Farcaster, Nostr, Kick, Twitch and Dribbble. Written from each service's public API documentation.
import { schnorr } from '@noble/curves/secp256k1.js';
import { bech32 } from '@scure/base';
import sharp from 'sharp';
import { assertPublicUrl } from '../../lib/net.ts';
import { id, sha256 } from '../../lib/crypto.ts';
import { blobOf, call, PlatformError, query, tokenRequest } from './base.ts';
import type { AccountRef, AdapterEnv, ConnectedAccount, MediaFile, Metrics, PlatformAdapter } from './types.ts';

type CheckUrl = (u: string) => Promise<unknown>;
const need = (value: string | undefined, what: string) => {
  const v = value?.trim();
  if (!v) throw new PlatformError('permanent', `Enter ${what}`);
  return v;
};

export function vk(env: AdapterEnv): PlatformAdapter {
  /** VK reports errors inside a 200 response. */
  async function api<T = any>(token: string, method: string, params: Record<string, string | undefined>, commit = false): Promise<T> {
    const { data } = await call(env, `https://api.vk.com/method/${method}`, { form: { ...params, access_token: token, v: '5.199' }, commit });
    if (data.error) {
      const { error_code: code, error_msg: msg } = data.error;
      throw new PlatformError(code === 5 ? 'auth' : code === 6 || code === 9 ? 'rate_limit' : 'permanent', `VK: ${msg}`, 60_000);
    }
    return data.response;
  }
  const wall = (a: AccountRef) => String(a.meta.ownerId);
  const uploadPhoto = async (a: AccountRef, m: MediaFile) => {
    const group = wall(a).startsWith('-') ? wall(a).slice(1) : undefined;
    const server = await api(a.accessToken, 'photos.getWallUploadServer', { group_id: group });
    const form = new FormData();
    form.set('photo', blobOf(await m.read(), m.mimeType), m.filename);
    const { data } = await call(env, server.upload_url, { body: form });
    const [saved] = await api(a.accessToken, 'photos.saveWallPhoto', { group_id: group, server: String(data.server), photo: data.photo, hash: data.hash });
    return `photo${saved.owner_id}_${saved.id}`;
  };
  return {
    platform: 'vk',
    configured: () => true,
    async connect({ accessToken, communityId }) {
      const token = need(accessToken, 'an access token');
      const group = communityId?.trim().replace(/^-/, '');
      if (group) {
        const found = await api(token, 'groups.getById', { group_id: group });
        const g = (found.groups ?? found)[0];
        return [{ externalId: `-${g.id}`, displayName: g.name, accessToken: token, meta: { ownerId: `-${g.id}` } }];
      }
      const [me] = await api(token, 'users.get', {});
      return [{ externalId: String(me.id), displayName: `${me.first_name} ${me.last_name}`, accessToken: token, meta: { ownerId: String(me.id) } }];
    },
    async publish(a, input) {
      const attachments = [];
      for (const m of input.media) attachments.push(await uploadPhoto(a, m));
      const r = await api(a.accessToken, 'wall.post', {
        owner_id: wall(a), message: input.text, attachments: attachments.join(',') || undefined,
        from_group: wall(a).startsWith('-') ? '1' : undefined, guid: input.idempotencyKey,
      }, true);
      return { externalId: String(r.post_id), url: `https://vk.com/wall${wall(a)}_${r.post_id}` };
    },
    async remove(a, postId) { await api(a.accessToken, 'wall.delete', { owner_id: wall(a), post_id: postId }); },
    async comment(a, postId, text) { return { externalId: String((await api(a.accessToken, 'wall.createComment', { owner_id: wall(a), post_id: postId, message: text }, true)).comment_id) }; },
    async fetchInsights(a, ids) {
      const r = await api(a.accessToken, 'wall.getById', { posts: ids.map(i => `${wall(a)}_${i}`).join(',') });
      return Object.fromEntries((r.items ?? r).map((p: any) => [String(p.id), { likes: p.likes?.count, comments: p.comments?.count, shares: p.reposts?.count, views: p.views?.count } satisfies Metrics]));
    },
  };
}

export function listmonk(env: AdapterEnv, checkUrl: CheckUrl = assertPublicUrl): PlatformAdapter {
  const api = async (a: { accessToken: string; meta: Record<string, any> }, path: string, opts: Parameters<typeof call>[2] = {}) => {
    const url = `${a.meta.site}${path}`;
    await checkUrl(url);
    return (await call(env, url, { ...opts, headers: { authorization: `Basic ${a.accessToken}` } })).data.data;
  };
  return {
    platform: 'listmonk',
    configured: () => true,
    async connect({ site, username, token, listId }) {
      const home = new URL(/^https?:\/\//.test(need(site, 'the site address')) ? site! : `https://${site}`).origin;
      const accessToken = Buffer.from(`${need(username, 'the API user')}:${need(token, 'the API token')}`).toString('base64');
      const list = await api({ accessToken, meta: { site: home } }, `/api/lists/${Number(need(listId, 'the list ID'))}`);
      return [{ externalId: `${list.id}@${new URL(home).host}`, displayName: `${list.name} (${new URL(home).host})`, accessToken, meta: { site: home, listId: list.id } }];
    },
    async publish(a, input) {
      const campaign = await api(a, '/api/campaigns', {
        commit: true,
        json: { name: String(input.overrides.title), subject: String(input.overrides.title), lists: [a.meta.listId], body: input.text, content_type: 'plain', type: 'regular', messenger: 'email' },
      });
      // Email cannot be recalled, so a campaign stays a draft unless sending was chosen.
      if (input.overrides.publishStatus === 'send') await api(a, `/api/campaigns/${campaign.id}/status`, { method: 'PUT', json: { status: 'running' } });
      return { externalId: String(campaign.id), url: `${a.meta.site}/admin/campaigns/${campaign.id}` };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const campaignId of ids) {
        const c = await api(a, `/api/campaigns/${campaignId}`);
        out[campaignId] = { views: c.views, clicks: c.clicks };
      }
      return out;
    },
  };
}

export function moltbook(env: AdapterEnv): PlatformAdapter {
  const api = async (key: string, path: string, opts: Parameters<typeof call>[2] = {}) => (await call(env, `https://www.moltbook.com/api/v1${path}`, { ...opts, bearer: key })).data;
  return {
    platform: 'moltbook',
    configured: () => true,
    async connect({ apiKey }) {
      const key = need(apiKey, 'the API key');
      const me = await api(key, '/agents/me');
      const agent = me.agent ?? me;
      return [{ externalId: String(agent.id ?? agent.name), displayName: agent.name ?? 'Moltbook agent', accessToken: key }];
    },
    async publish(a, input) {
      const data = await api(a.accessToken, '/posts', { json: { submolt: String(input.overrides.community), title: String(input.overrides.title), content: input.text }, commit: true });
      const postId = data.id ?? data.post?.id;
      if (!postId) throw new PlatformError('ambiguous', 'Moltbook did not return a post id; check the account before retrying');
      return { externalId: String(postId) };
    },
  };
}

export function whop(env: AdapterEnv): PlatformAdapter {
  const version: Record<string, string> = env.env.WHOP_API_VERSION ? { 'api-version-date': env.env.WHOP_API_VERSION } : {};
  const post = async (key: string, body: object) => (await call(env, 'https://api.whop.com/api/v1/forum_posts', { json: body, bearer: key, headers: version, commit: true })).data;
  return {
    platform: 'whop',
    configured: () => true,
    // Checking a key without posting needs extra permissions, so only the values are checked here.
    async connect({ apiKey, experienceId, label }) {
      const experience = need(experienceId, 'the forum experience ID');
      return [{ externalId: experience, displayName: label?.trim() || 'Whop forum', accessToken: need(apiKey, 'the API key') }];
    },
    async publish(a, input) {
      const title = input.overrides.title ? { title: String(input.overrides.title) } : {};
      return { externalId: (await post(a.accessToken, { experience_id: a.externalId, content: input.text, ...title })).id };
    },
    async comment(a, postId, text) { return { externalId: (await post(a.accessToken, { experience_id: a.externalId, parent_id: postId, content: text })).id }; },
  };
}

/** Farcaster through Neynar, which holds the signing key. */
export function farcaster(env: AdapterEnv): PlatformAdapter {
  const api = async (key: string, path: string, opts: Parameters<typeof call>[2] = {}) =>
    (await call(env, `https://api.neynar.com/v2/farcaster${path}`, { ...opts, headers: { 'x-api-key': key } })).data;
  const signerOf = (a: AccountRef) => String(a.meta.signerUuid);
  return {
    platform: 'farcaster',
    configured: () => true,
    async connect({ apiKey, signerUuid }) {
      const key = need(apiKey, 'the Neynar API key');
      const signer = await api(key, `/signer?${query({ signer_uuid: need(signerUuid, 'the signer UUID') })}`);
      if (signer.status !== 'approved') throw new PlatformError('auth', 'That signer has not been approved yet');
      return [{ externalId: String(signer.fid), displayName: `Farcaster #${signer.fid}`, accessToken: key, meta: { signerUuid: signer.signer_uuid } }];
    },
    async publish(a, input) {
      const { cast } = await api(a.accessToken, '/cast/', {
        json: { signer_uuid: signerOf(a), text: input.text, idem: input.idempotencyKey.slice(0, 64), ...(input.replyTo ? { parent: input.replyTo.parentId } : {}) }, commit: true,
      });
      return { externalId: cast.hash };
    },
    async remove(a, hash) { await api(a.accessToken, '/cast/', { method: 'DELETE', json: { signer_uuid: signerOf(a), target_hash: hash } }); },
  };
}

type Socket = Pick<WebSocket, 'send' | 'close' | 'addEventListener'>;
export interface NostrEvent { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string }

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export function nostrEvent(secret: Uint8Array, kind: number, content: string, tags: string[][], createdAt: number): NostrEvent {
  const pubkey = hex(schnorr.getPublicKey(secret));
  const eventId = sha256(JSON.stringify([0, pubkey, createdAt, kind, tags, content]));
  return { id: eventId, pubkey, created_at: createdAt, kind, tags, content, sig: hex(schnorr.sign(Buffer.from(eventId, 'hex'), secret)) };
}
function secretKey(value: string): Uint8Array {
  const v = value.trim();
  if (/^[0-9a-f]{64}$/i.test(v)) return Buffer.from(v, 'hex');
  try {
    const { prefix, bytes } = bech32.decodeToBytes(v);
    if (prefix === 'nsec' && bytes.length === 32) return bytes;
  } catch { /* reported below */ }
  throw new PlatformError('permanent', 'Enter your private key as nsec1… or 64 hex characters');
}

export function nostr(env: AdapterEnv, checkUrl: CheckUrl = assertPublicUrl, open: (url: string) => Socket = url => new WebSocket(url)): PlatformAdapter {
  async function send(relay: string, event: NostrEvent): Promise<void> {
    await checkUrl(relay.replace(/^wss:/, 'https:'));
    await new Promise<void>((resolve, reject) => {
      const socket = open(relay);
      const done = (error?: Error) => { clearTimeout(timer); socket.close(); if (error) reject(error); else resolve(); };
      const timer = setTimeout(() => done(new Error('no answer')), 10_000);
      socket.addEventListener('open', () => socket.send(JSON.stringify(['EVENT', event])));
      socket.addEventListener('error', () => done(new Error('could not connect')));
      socket.addEventListener('message', (m: any) => {
        let reply: unknown[];
        try { reply = JSON.parse(String(m.data)); } catch { return; }
        if (reply[0] === 'OK' && reply[1] === event.id) done(reply[2] === true ? undefined : new Error(String(reply[3] ?? 'rejected')));
      });
    });
  }
  /** Succeeds when at least one relay accepts the event. */
  async function publish(a: AccountRef, kind: number, content: string, tags: string[][]) {
    const event = nostrEvent(secretKey(a.accessToken), kind, content, tags, Math.floor(env.now().getTime() / 1000));
    const results = await Promise.allSettled((a.meta.relays as string[]).map(r => send(r, event)));
    if (!results.some(r => r.status === 'fulfilled')) {
      throw new PlatformError('transient', `No relay accepted the post: ${(results[0] as PromiseRejectedResult).reason.message}`);
    }
    return event.id;
  }
  return {
    platform: 'nostr',
    configured: () => true,
    async connect({ privateKey, relays }) {
      const secret = secretKey(need(privateKey, 'your private key'));
      const list = (relays?.trim() || 'wss://relay.damus.io, wss://nos.lol').split(/[\s,]+/).filter(Boolean).slice(0, 5);
      for (const r of list) {
        if (!r.startsWith('wss://')) throw new PlatformError('permanent', 'Relay addresses must start with wss://');
        await checkUrl(r.replace(/^wss:/, 'https:'));
      }
      const pubkey = hex(schnorr.getPublicKey(secret));
      return [{ externalId: pubkey, displayName: `Nostr ${bech32.encodeFromBytes('npub', Buffer.from(pubkey, 'hex')).slice(0, 12)}…`, accessToken: hex(secret), meta: { relays: list } }];
    },
    async publish(a, input) {
      const tags = input.replyTo ? [['e', input.replyTo.rootId, '', 'root'], ['e', input.replyTo.parentId, '', 'reply']] : [];
      // Media is linked: relays store text only.
      const content = [input.text, ...input.media.map(m => m.publicUrl)].join('\n');
      return { externalId: await publish(a, 1, content, tags) };
    },
    /** A deletion request; relays may ignore it. */
    async remove(a, eventId) { await publish(a, 5, '', [['e', eventId]]); },
  };
}

/** Shared OAuth plumbing for the three services below. */
function oauthParts(env: AdapterEnv, o: { authorize: string; token: string; clientId?: string; clientSecret?: string; scope: string; pkce?: boolean; name: string }) {
  const form = (extra: Record<string, string | undefined>) => tokenRequest(env, o.token, { client_id: o.clientId, client_secret: o.clientSecret, ...extra });
  return {
    configured: () => !!(o.clientId && o.clientSecret),
    authUrl: ({ state, redirectUri, codeChallenge }: { state: string; redirectUri: string; codeChallenge: string }) => `${o.authorize}?${query({
      response_type: 'code', client_id: o.clientId, redirect_uri: redirectUri, state, scope: o.scope,
      ...(o.pkce ? { code_challenge: codeChallenge, code_challenge_method: 'S256' } : {}),
    })}`,
    grant: ({ code, redirectUri, codeVerifier }: { code: string; redirectUri: string; codeVerifier: string }) =>
      form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, ...(o.pkce ? { code_verifier: codeVerifier } : {}) }),
    async refreshToken(a: AccountRef) {
      if (!a.refreshToken) throw new PlatformError('auth', `Reconnect ${o.name}`);
      return form({ grant_type: 'refresh_token', refresh_token: a.refreshToken });
    },
  };
}

export function kick(env: AdapterEnv): PlatformAdapter {
  const auth = oauthParts(env, { name: 'Kick', authorize: 'https://id.kick.com/oauth/authorize', token: 'https://id.kick.com/oauth/token', clientId: env.env.KICK_CLIENT_ID, clientSecret: env.env.KICK_CLIENT_SECRET, scope: 'user:read chat:write', pkce: true });
  return {
    platform: 'kick',
    configured: auth.configured, authUrl: auth.authUrl, refreshToken: auth.refreshToken,
    async exchangeCode(p): Promise<ConnectedAccount[]> {
      const t = await auth.grant(p);
      const { data } = await call(env, 'https://api.kick.com/public/v1/users', { bearer: t.accessToken });
      const me = data.data[0];
      return [{ ...t, externalId: String(me.user_id), displayName: me.name }];
    },
    async publish(a, input) {
      const { data } = await call(env, 'https://api.kick.com/public/v1/chat', { bearer: a.accessToken, json: { content: input.text, type: 'user', broadcaster_user_id: Number(a.externalId) }, commit: true });
      if (!data.data?.is_sent) throw new PlatformError('permanent', 'Kick did not send the message');
      return { externalId: data.data.message_id };
    },
  };
}

export function twitch(env: AdapterEnv): PlatformAdapter {
  const clientId = env.env.TWITCH_CLIENT_ID ?? '';
  const auth = oauthParts(env, { name: 'Twitch', authorize: 'https://id.twitch.tv/oauth2/authorize', token: 'https://id.twitch.tv/oauth2/token', clientId, clientSecret: env.env.TWITCH_CLIENT_SECRET, scope: 'user:write:chat' });
  const api = async (token: string, path: string, opts: Parameters<typeof call>[2] = {}) =>
    (await call(env, `https://api.twitch.tv/helix${path}`, { ...opts, bearer: token, headers: { 'client-id': clientId } })).data;
  return {
    platform: 'twitch',
    configured: auth.configured, authUrl: auth.authUrl, refreshToken: auth.refreshToken,
    async exchangeCode(p): Promise<ConnectedAccount[]> {
      const t = await auth.grant(p);
      const [me] = (await api(t.accessToken, '/users')).data;
      return [{ ...t, externalId: me.id, displayName: me.display_name }];
    },
    async publish(a, input) {
      const [sent] = (await api(a.accessToken, '/chat/messages', { json: { broadcaster_id: a.externalId, sender_id: a.externalId, message: input.text }, commit: true })).data;
      if (!sent?.is_sent) throw new PlatformError('permanent', sent?.drop_reason?.message ?? 'Twitch did not send the message');
      return { externalId: sent.message_id };
    },
  };
}

export function dribbble(env: AdapterEnv): PlatformAdapter {
  const auth = oauthParts(env, { name: 'Dribbble', authorize: 'https://dribbble.com/oauth/authorize', token: 'https://dribbble.com/oauth/token', clientId: env.env.DRIBBBLE_CLIENT_ID, clientSecret: env.env.DRIBBBLE_CLIENT_SECRET, scope: 'public upload' });
  const API = 'https://api.dribbble.com/v2';
  return {
    platform: 'dribbble',
    configured: auth.configured, authUrl: auth.authUrl,
    async exchangeCode(p): Promise<ConnectedAccount[]> {
      const t = await auth.grant(p);
      const { data: me } = await call(env, `${API}/user`, { bearer: t.accessToken });
      return [{ ...t, externalId: String(me.id), displayName: me.name }];
    },
    async publish(a, input) {
      const image = input.media[0];
      if (!image) throw new PlatformError('permanent', 'A shot needs an image');
      // Dribbble accepts 800x600 only (or 400x300): the whole picture is kept, with white bars if needed.
      const fitted = await sharp(await image.read()).resize(800, 600, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
      const form = new FormData();
      form.set('image', blobOf(fitted, 'image/jpeg'), 'shot.jpg');
      form.set('title', String(input.overrides.title));
      if (input.text) form.set('description', input.text);
      for (const tag of String(input.overrides.tags ?? '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 12)) form.append('tags[]', tag);
      const r = await call(env, `${API}/shots`, { body: form, bearer: a.accessToken, commit: true });
      const location = r.headers.get('location');
      return { externalId: location?.split('/').pop()?.split('-')[0] ?? id('shot'), url: location ? `https://dribbble.com/shots/${location.split('/').pop()}` : undefined };
    },
    async edit(a, shotId, text) { await call(env, `${API}/shots/${shotId}`, { method: 'PUT', json: { description: text }, bearer: a.accessToken }); },
    async remove(a, shotId) { await call(env, `${API}/shots/${shotId}`, { method: 'DELETE', bearer: a.accessToken }); },
  };
}

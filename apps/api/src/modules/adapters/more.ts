// TikTok, Pinterest, Reddit, Tumblr, plus the assisted and sandbox adapters.
import { blobOf, call, PlatformError, query, tokenRequest, waitFor } from './base.ts';
import { id, sha256 } from '../../lib/crypto.ts';
import type { AdapterEnv, InboxItem, Metrics, PlatformAdapter } from './types.ts';

export function tiktok(env: AdapterEnv): PlatformAdapter {
  const { TIKTOK_CLIENT_KEY: key, TIKTOK_CLIENT_SECRET: secret } = env.env;
  const API = 'https://open.tiktokapis.com/v2';
  const TOKEN = `${API}/oauth/token/`;
  return {
    platform: 'tiktok',
    configured: () => !!(key && secret),
    authUrl: ({ state, redirectUri }) => `https://www.tiktok.com/v2/auth/authorize/?${query({ client_key: key, redirect_uri: redirectUri, state, response_type: 'code', scope: 'user.info.basic,video.publish,video.list' })}`,
    async exchangeCode({ code, redirectUri }) {
      const t = await tokenRequest(env, TOKEN, { client_key: key, client_secret: secret, code, grant_type: 'authorization_code', redirect_uri: redirectUri });
      const { data } = await call(env, `${API}/user/info/?fields=open_id,display_name`, { bearer: t.accessToken });
      return [{ ...t, externalId: data.data.user.open_id, displayName: data.data.user.display_name }];
    },
    refreshToken: a => tokenRequest(env, TOKEN, { client_key: key, client_secret: secret, grant_type: 'refresh_token', refresh_token: a.refreshToken }),
    async publish(a, input) {
      const video = input.media[0]!;
      const bytes = await video.read();
      const MAX = 64 * 1024 * 1024, PART = 10 * 1024 * 1024;
      const chunk = bytes.length <= MAX ? bytes.length : PART;
      const count = Math.max(1, Math.floor(bytes.length / chunk));
      const { data } = await call(env, `${API}/post/publish/video/init/`, {
        bearer: a.accessToken,
        json: {
          post_info: { title: input.text, privacy_level: input.overrides.privacy ?? 'SELF_ONLY' },
          source_info: { source: 'FILE_UPLOAD', video_size: bytes.length, chunk_size: chunk, total_chunk_count: count },
        },
      });
      for (let i = 0; i < count; i++) {
        const start = i * chunk;
        const end = i === count - 1 ? bytes.length : start + chunk;
        await call(env, data.data.upload_url, {
          method: 'PUT', commit: i === count - 1,
          headers: { 'content-type': video.mimeType, 'content-range': `bytes ${start}-${end - 1}/${bytes.length}` },
          body: new Uint8Array(bytes.subarray(start, end)),
        });
      }
      const publishId = data.data.publish_id;
      const postId = await waitFor(env, async () => {
        const { data: s } = await call(env, `${API}/post/publish/status/fetch/`, { bearer: a.accessToken, json: { publish_id: publishId } });
        if (s.data.status === 'FAILED') throw new PlatformError('permanent', `TikTok rejected the video: ${s.data.fail_reason}`);
        return s.data.status === 'PUBLISH_COMPLETE' ? String(s.data.publicaly_available_post_id?.[0] ?? publishId) : undefined;
      }, 'TikTok video', 40, 5000).catch(e => {
        // The upload is complete, so re-sending could post twice.
        throw e.kind === 'permanent' ? e : new PlatformError('ambiguous', 'TikTok is still processing the video; check the app before retrying');
      });
      return { externalId: postId };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      const { data } = await call(env, `${API}/video/query/?fields=id,view_count,like_count,comment_count,share_count`, { bearer: a.accessToken, json: { filters: { video_ids: ids.slice(0, 20) } } });
      for (const v of data.data?.videos ?? []) out[v.id] = { views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count };
      return out;
    },
  };
}

export function pinterest(env: AdapterEnv): PlatformAdapter {
  const { PINTEREST_APP_ID: cid, PINTEREST_APP_SECRET: secret } = env.env;
  const API = 'https://api.pinterest.com/v5';
  const token = (form: Record<string, string | undefined>) => tokenRequest(env, `${API}/oauth/token`, form, [cid!, secret!]);
  return {
    platform: 'pinterest',
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }) => `https://www.pinterest.com/oauth/?${query({ client_id: cid, redirect_uri: redirectUri, state, response_type: 'code', scope: 'boards:read,pins:read,pins:write,user_accounts:read' })}`,
    async exchangeCode({ code, redirectUri }) {
      const t = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
      const { data } = await call(env, `${API}/user_account`, { bearer: t.accessToken });
      return [{ ...t, externalId: data.id ?? data.username, displayName: data.username }];
    },
    async refreshToken(a) {
      const t = await token({ grant_type: 'refresh_token', refresh_token: a.refreshToken });
      return { ...t, refreshToken: t.refreshToken ?? a.refreshToken };
    },
    async publish(a, input) {
      const image = input.media[0]!;
      const { data } = await call(env, `${API}/pins`, {
        bearer: a.accessToken, commit: true,
        json: {
          board_id: input.overrides.boardId, title: input.overrides.title, link: input.overrides.link || undefined, description: input.text,
          media_source: { source_type: 'image_base64', content_type: image.mimeType, data: (await image.read()).toString('base64') },
        },
      });
      return { externalId: data.id, url: `https://www.pinterest.com/pin/${data.id}/` };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      const now = env.now().getTime();
      for (const pin of ids) {
        const { data } = await call(env, `${API}/pins/${pin}/analytics?${query({ start_date: day(now - 89 * 864e5), end_date: day(now), metric_types: 'IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK' })}`, { bearer: a.accessToken });
        const m = data.all?.summary_metrics ?? {};
        out[pin] = { impressions: m.IMPRESSION, shares: m.SAVE, clicks: m.OUTBOUND_CLICK, platformSpecific: { pinClicks: m.PIN_CLICK } };
      }
      return out;
    },
  };
}

export function reddit(env: AdapterEnv): PlatformAdapter {
  const { REDDIT_CLIENT_ID: cid, REDDIT_CLIENT_SECRET: secret } = env.env;
  const ua = { 'user-agent': env.env.REDDIT_USER_AGENT ?? 'web:pulsegrid:v0.1' };
  const token = (form: Record<string, string | undefined>) => tokenRequest(env, 'https://www.reddit.com/api/v1/access_token', form, [cid!, secret!]);
  const api = async (t: string, path: string, form?: Record<string, string | undefined>, commit = false) =>
    (await call(env, `https://oauth.reddit.com${path}`, { bearer: t, headers: ua, ...(form ? { form, commit } : {}) })).data;
  const check = (r: any) => {
    const errors = r.json?.errors;
    if (errors?.length) throw new PlatformError(errors[0][0] === 'RATELIMIT' ? 'rate_limit' : 'permanent', errors[0][1], 600_000);
    return r.json.data;
  };
  return {
    platform: 'reddit',
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }) => `https://www.reddit.com/api/v1/authorize?${query({ client_id: cid, redirect_uri: redirectUri, state, response_type: 'code', duration: 'permanent', scope: 'identity submit edit read privatemessages' })}`,
    async exchangeCode({ code, redirectUri }) {
      const t = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
      const me = await api(t.accessToken, '/api/v1/me');
      return [{ ...t, externalId: me.id, displayName: `u/${me.name}` }];
    },
    async refreshToken(a) {
      const t = await token({ grant_type: 'refresh_token', refresh_token: a.refreshToken });
      return { ...t, refreshToken: a.refreshToken };
    },
    async publish(a, input) {
      const link = input.overrides.link || undefined;
      const data = check(await api(a.accessToken, '/api/submit', {
        api_type: 'json', sr: String(input.overrides.subreddit).replace(/^r\//, ''), title: String(input.overrides.title),
        kind: link ? 'link' : 'self', url: link, text: link ? undefined : input.text,
      }, true));
      return { externalId: data.name, url: data.url };
    },
    async fetchInbox(a, since) {
      const d = await api(a.accessToken, '/message/inbox?limit=50');
      return {
        items: (d.data?.children ?? []).filter((c: any) => c.data.created_utc * 1000 > since.getTime()).map((c: any): InboxItem => ({
          threadId: c.data.link_id ?? c.data.first_message_name ?? c.data.name, type: c.kind === 't1' ? 'comment' : 'message',
          messageId: c.data.name, author: c.data.author, body: c.data.body, at: new Date(c.data.created_utc * 1000),
        })),
      };
    },
    async reply(a, thread, body) {
      const data = check(await api(a.accessToken, '/api/comment', { api_type: 'json', thing_id: thread.lastMessageId, text: body }, true));
      return { externalId: data.things?.[0]?.data?.name ?? thread.lastMessageId };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      const d = await api(a.accessToken, `/api/info?id=${ids.slice(0, 100).join(',')}`);
      for (const c of d.data?.children ?? []) out[c.data.name] = { likes: c.data.score, comments: c.data.num_comments, platformSpecific: { upvoteRatio: c.data.upvote_ratio } };
      return out;
    },
  };
}

export function tumblr(env: AdapterEnv): PlatformAdapter {
  const { TUMBLR_CLIENT_ID: cid, TUMBLR_CLIENT_SECRET: secret } = env.env;
  const API = 'https://api.tumblr.com/v2';
  const token = (form: Record<string, string | undefined>) => tokenRequest(env, `${API}/oauth2/token`, { client_id: cid, client_secret: secret, ...form });
  return {
    platform: 'tumblr',
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }) => `https://www.tumblr.com/oauth2/authorize?${query({ client_id: cid, redirect_uri: redirectUri, state, response_type: 'code', scope: 'basic write offline_access' })}`,
    async exchangeCode({ code, redirectUri }) {
      const t = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
      const { data } = await call(env, `${API}/user/info`, { bearer: t.accessToken });
      return data.response.user.blogs.map((b: any) => ({ ...t, externalId: b.name, displayName: b.title || b.name }));
    },
    refreshToken: a => token({ grant_type: 'refresh_token', refresh_token: a.refreshToken }),
    async publish(a, input) {
      const content: unknown[] = input.media.map((m, i) => ({ type: 'image', media: [{ type: m.mimeType, identifier: `m${i}` }] }));
      if (input.text) content.unshift({ type: 'text', text: input.text });
      const body = { content, tags: String(input.overrides.tags ?? '') };
      let payload: { json: unknown } | { body: FormData } = { json: body };
      if (input.media.length) {
        const form = new FormData();
        form.set('json', blobOf(Buffer.from(JSON.stringify(body)), 'application/json'));
        for (const [i, m] of input.media.entries()) form.set(`m${i}`, blobOf(await m.read(), m.mimeType), m.filename);
        payload = { body: form };
      }
      const { data } = await call(env, `${API}/blog/${a.externalId}/posts`, { bearer: a.accessToken, commit: true, ...payload });
      return { externalId: data.response.id, url: `https://www.tumblr.com/${a.externalId}/${data.response.id}` };
    },
  };
}

/** No official API exists for these profiles: the app only reminds and pre-fills (design §15). */
export function assisted(): PlatformAdapter {
  return {
    platform: 'assisted',
    configured: () => true,
    async connect({ label }) {
      if (!label?.trim()) throw new PlatformError('permanent', 'Give this profile a name');
      return [{ externalId: sha256(label.trim().toLowerCase()).slice(0, 16), displayName: label.trim(), accessToken: 'none' }];
    },
    async publish() { throw new PlatformError('permanent', 'Assisted profiles are posted by a person'); },
  };
}

/** A fake platform for trying the product and for tests. Text markers trigger failure modes. */
export function sandbox(env: AdapterEnv): PlatformAdapter {
  const published = new Map<string, { text: string; at: Date; id: string }[]>();
  const flaky = new Set<string>();
  const refused = new Set<string>();
  return {
    platform: 'sandbox',
    configured: () => env.env.ENABLE_SANDBOX !== 'false',
    async connect({ label }) { return [{ externalId: sha256(label || 'sandbox').slice(0, 16), displayName: label || 'Sandbox account', accessToken: 'sandbox-token' }]; },
    async publish(a, input) {
      if (input.text.includes('[fail]')) throw new PlatformError('permanent', 'Sandbox: rejected on purpose');
      if (input.text.includes('[fail-once]') && !refused.has(input.idempotencyKey)) {
        refused.add(input.idempotencyKey);
        throw new PlatformError('permanent', 'Sandbox: rejected once on purpose');
      }
      if (input.text.includes('[flaky]') && !flaky.has(input.idempotencyKey)) {
        flaky.add(input.idempotencyKey);
        throw new PlatformError('transient', 'Sandbox: temporary error');
      }
      const postId = id('sbx');
      published.set(a.externalId, [...(published.get(a.externalId) ?? []), { text: input.text, at: env.now(), id: postId }]);
      if (input.text.includes('[ambiguous]')) throw new PlatformError('ambiguous', 'Sandbox: connection lost after sending');
      return { externalId: postId, url: `https://example.invalid/sandbox/${postId}` };
    },
    async findRecent(a, input, since) {
      const hit = published.get(a.externalId)?.find(p => p.text === input.text && p.at >= since);
      return hit && { externalId: hit.id };
    },
    async fetchInbox(a, _since, postIds) {
      return { items: postIds.map(p => ({ threadId: p, type: 'comment' as const, messageId: `${p}-c1`, author: 'sample_reader', body: 'Nice post! (sandbox comment)', at: env.now() })) };
    },
    async reply() { return { externalId: id('sbx') }; },
    async hide() {},
    async fetchInsights(_a, ids) {
      const n = (s: string, max: number) => parseInt(sha256(s).slice(0, 6), 16) % max;
      return Object.fromEntries(ids.map(p => [p, { impressions: 100 + n(p, 900), likes: n(p + 'l', 90), comments: n(p + 'c', 12), shares: n(p + 's', 9) }]));
    },
    async fetchFollowers() { return 120; },
  };
}

// LinkedIn and X.
import { blobOf, call, PlatformError, query, tokenRequest, waitFor } from './base.ts';
import type { AccountRef, AdapterEnv, InboxItem, MediaFile, Metrics, PlatformAdapter } from './types.ts';

export function linkedin(env: AdapterEnv): PlatformAdapter {
  const { LINKEDIN_CLIENT_ID: cid, LINKEDIN_CLIENT_SECRET: secret } = env.env;
  const pages = env.env.LINKEDIN_PAGES === 'true'; // Company Page scopes need LinkedIn approval.
  const headers = { 'linkedin-version': env.env.LINKEDIN_VERSION ?? '202611', 'x-restli-protocol-version': '2.0.0' };
  const api = <T = any>(a: { accessToken: string }, path: string, opts: Parameters<typeof call>[2] = {}) =>
    call<T>(env, `https://api.linkedin.com${path}`, { ...opts, bearer: a.accessToken, headers: { ...headers, ...(opts.headers as object) } });

  async function upload(a: AccountRef, owner: string, m: MediaFile): Promise<string> {
    const bytes = await m.read();
    if (m.mimeType.startsWith('image/')) {
      const { data } = await api(a, '/rest/images?action=initializeUpload', { json: { initializeUploadRequest: { owner } } });
      await call(env, data.value.uploadUrl, { method: 'PUT', bearer: a.accessToken, body: new Uint8Array(bytes) });
      return data.value.image;
    }
    const { data } = await api(a, '/rest/videos?action=initializeUpload', { json: { initializeUploadRequest: { owner, fileSizeBytes: bytes.length, uploadCaptions: false, uploadThumbnail: false } } });
    const parts: string[] = [];
    for (const p of data.value.uploadInstructions) {
      const r = await call(env, p.uploadUrl, { method: 'PUT', body: new Uint8Array(bytes.subarray(p.firstByte, p.lastByte + 1)) });
      parts.push(r.headers.get('etag')!);
    }
    await api(a, '/rest/videos?action=finalizeUpload', { json: { finalizeUploadRequest: { video: data.value.video, uploadToken: data.value.uploadToken, uploadedPartIds: parts } } });
    return data.value.video;
  }

  return {
    platform: 'linkedin',
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }) => `https://www.linkedin.com/oauth/v2/authorization?${query({
      response_type: 'code', client_id: cid, redirect_uri: redirectUri, state,
      scope: ['openid', 'profile', 'w_member_social', ...(pages ? ['w_organization_social', 'r_organization_social', 'rw_organization_admin'] : [])].join(' '),
    })}`,
    async exchangeCode({ code, redirectUri }) {
      const t = await tokenRequest(env, 'https://www.linkedin.com/oauth/v2/accessToken', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: cid, client_secret: secret });
      const { data: me } = await call(env, 'https://api.linkedin.com/v2/userinfo', { bearer: t.accessToken });
      const accounts = [{ ...t, externalId: `urn:li:person:${me.sub}`, displayName: me.name }];
      if (pages) {
        const { data } = await api(t, '/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED');
        for (const e of data.elements ?? []) {
          const orgId = String(e.organization).split(':').pop();
          const { data: org } = await api(t, `/rest/organizations/${orgId}`);
          accounts.push({ ...t, externalId: e.organization, displayName: `${org.localizedName} (Page)` });
        }
      }
      return accounts;
    },
    async refreshToken(a) {
      if (!a.refreshToken) throw new PlatformError('auth', 'Reconnect LinkedIn');
      return tokenRequest(env, 'https://www.linkedin.com/oauth/v2/accessToken', { grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: cid, client_secret: secret });
    },
    async publish(a, input) {
      const ids = [];
      for (const m of input.media) ids.push(await upload(a, a.externalId, m));
      const content = ids.length === 1 ? { media: { id: ids[0], altText: input.media[0]?.alt ?? '' } } : ids.length > 1 ? { multiImage: { images: ids.map((id, i) => ({ id, altText: input.media[i]?.alt ?? '' })) } } : undefined;
      const r = await api(a, '/rest/posts', {
        commit: true,
        json: {
          author: a.externalId,
          // "little text" format reserves these characters.
          commentary: input.text.replace(/[\\|{}@[\]()<>*_~]/g, '\\$&'),
          visibility: input.overrides.visibility ?? 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false, ...(content ? { content } : {}),
          ...(input.poll ? { content: { poll: { question: input.text.slice(0, 140), options: input.poll.options.map(text => ({ text })), settings: { duration: ({ 1440: 'ONE_DAY', 4320: 'THREE_DAYS', 10080: 'SEVEN_DAYS', 20160: 'FOURTEEN_DAYS' } as Record<number, string>)[input.poll.durationMinutes] ?? 'THREE_DAYS' } } } } : {}),
        },
      });
      const urn = r.headers.get('x-restli-id')!;
      return { externalId: urn, url: `https://www.linkedin.com/feed/update/${urn}/` };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      if (!a.externalId.startsWith('urn:li:organization:')) return out; // Member post analytics are not available.
      for (const urn of ids) {
        const key = urn.startsWith('urn:li:ugcPost:') ? 'ugcPosts' : 'shares';
        const { data } = await api(a, `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(a.externalId)}&${key}=List(${encodeURIComponent(urn)})`);
        const s = data.elements?.[0]?.totalShareStatistics;
        if (s) out[urn] = { impressions: s.impressionCount, reach: s.uniqueImpressionsCount, likes: s.likeCount, comments: s.commentCount, shares: s.shareCount, clicks: s.clickCount };
      }
      return out;
    },
  };
}

export function xTwitter(env: AdapterEnv): PlatformAdapter {
  const { X_CLIENT_ID: cid, X_CLIENT_SECRET: secret } = env.env;
  const API = 'https://api.x.com/2';
  const basic: [string, string] | undefined = secret ? [cid!, secret] : undefined;
  const tweetUrl = (id: string) => `https://x.com/i/web/status/${id}`;

  async function upload(a: AccountRef, m: MediaFile): Promise<string> {
    const bytes = await m.read();
    const video = m.mimeType.startsWith('video/');
    const { data: init } = await call(env, `${API}/media/upload/initialize`, { bearer: a.accessToken, json: { media_type: m.mimeType, total_bytes: bytes.length, media_category: video ? 'tweet_video' : 'tweet_image' } });
    const mediaId = init.data.id;
    const CHUNK = 4 * 1024 * 1024;
    for (let i = 0; i * CHUNK < bytes.length; i++) {
      const form = new FormData();
      form.set('segment_index', String(i));
      form.set('media', blobOf(bytes.subarray(i * CHUNK, (i + 1) * CHUNK), 'application/octet-stream'), 'chunk');
      await call(env, `${API}/media/upload/${mediaId}/append`, { bearer: a.accessToken, body: form });
    }
    const { data: done } = await call(env, `${API}/media/upload/${mediaId}/finalize`, { method: 'POST', bearer: a.accessToken });
    if (done.data?.processing_info) {
      await waitFor(env, async () => {
        const { data } = await call(env, `${API}/media/upload?command=STATUS&media_id=${mediaId}`, { bearer: a.accessToken });
        const state = data.data?.processing_info?.state;
        if (state === 'failed') throw new PlatformError('permanent', 'X could not process the video');
        return !state || state === 'succeeded' ? true : undefined;
      }, 'Video');
    }
    return mediaId;
  }

  async function tweet(a: AccountRef, body: Record<string, unknown>) {
    const { data } = await call(env, `${API}/tweets`, { bearer: a.accessToken, json: body, commit: true });
    return data.data.id as string;
  }

  return {
    platform: 'x',
    configured: () => !!cid,
    authUrl: ({ state, redirectUri, codeChallenge }) => `https://x.com/i/oauth2/authorize?${query({
      response_type: 'code', client_id: cid, redirect_uri: redirectUri, state, code_challenge: codeChallenge, code_challenge_method: 'S256',
      scope: 'tweet.read tweet.write users.read media.write offline.access',
    })}`,
    async exchangeCode({ code, redirectUri, codeVerifier }) {
      const t = await tokenRequest(env, `${API}/oauth2/token`, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier, client_id: cid }, basic);
      const { data } = await call(env, `${API}/users/me`, { bearer: t.accessToken });
      return [{ ...t, externalId: data.data.id, displayName: `@${data.data.username}` }];
    },
    async refreshToken(a) {
      return tokenRequest(env, `${API}/oauth2/token`, { grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: cid }, basic);
    },
    async publish(a, input) {
      const media = [];
      for (const m of input.media) {
        const mediaId = await upload(a, m);
        if (m.alt) await call(env, `${API}/media/metadata`, { bearer: a.accessToken, json: { id: mediaId, metadata: { alt_text: { text: m.alt.slice(0, 1000) } } } });
        media.push(mediaId);
      }
      const tweetId = await tweet(a, {
        text: input.text, ...(media.length ? { media: { media_ids: media } } : {}),
        ...(input.replyTo ? { reply: { in_reply_to_tweet_id: input.replyTo.parentId } } : {}),
        ...(input.poll ? { poll: { options: input.poll.options, duration_minutes: Math.min(input.poll.durationMinutes, 10080) } } : {}),
      });
      return { externalId: tweetId, url: tweetUrl(tweetId) };
    },
    async findRecent(a, input, since) {
      const { data } = await call(env, `${API}/users/${a.externalId}/tweets?${query({ max_results: '10', start_time: since.toISOString() })}`, { bearer: a.accessToken });
      const hit = data.data?.find((t: any) => t.text === input.text);
      return hit && { externalId: hit.id, url: tweetUrl(hit.id) };
    },
    async fetchInbox(a, since) {
      const { data } = await call(env, `${API}/users/${a.externalId}/mentions?${query({
        start_time: since.toISOString(), max_results: '50', 'tweet.fields': 'created_at,conversation_id,author_id', expansions: 'author_id',
      })}`, { bearer: a.accessToken });
      const users = new Map((data.includes?.users ?? []).map((u: any) => [u.id, u.username]));
      return {
        items: (data.data ?? []).map((t: any): InboxItem => ({
          threadId: t.conversation_id, type: 'comment', messageId: t.id, author: String(users.get(t.author_id) ?? t.author_id), body: t.text, at: new Date(t.created_at),
        })),
      };
    },
    async reply(a, thread, body) { return { externalId: await tweet(a, { text: body, reply: { in_reply_to_tweet_id: thread.lastMessageId } }) }; },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (let i = 0; i < ids.length; i += 100) {
        const { data } = await call(env, `${API}/tweets?${query({ ids: ids.slice(i, i + 100).join(','), 'tweet.fields': 'public_metrics' })}`, { bearer: a.accessToken });
        for (const t of data.data ?? []) {
          const p = t.public_metrics;
          out[t.id] = { impressions: p.impression_count, likes: p.like_count, comments: p.reply_count, shares: p.retweet_count + (p.quote_count ?? 0) };
        }
      }
      return out;
    },
    async fetchFollowers(a) {
      const { data } = await call(env, `${API}/users/me?user.fields=public_metrics`, { bearer: a.accessToken });
      return data.data.public_metrics.followers_count;
    },
  };
}

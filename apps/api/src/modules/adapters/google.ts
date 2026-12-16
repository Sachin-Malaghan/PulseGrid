// YouTube and Google Business Profile.
import { call, PlatformError, query, tokenRequest } from './base.ts';
import type { AccountRef, AdapterEnv, InboxItem, Metrics, PlatformAdapter, TokenSet } from './types.ts';

function googleAuth(env: AdapterEnv, scope: string) {
  const { GOOGLE_PLATFORM_CLIENT_ID: cid, GOOGLE_PLATFORM_CLIENT_SECRET: secret } = env.env;
  const TOKEN = 'https://oauth2.googleapis.com/token';
  return {
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri, codeChallenge }: { state: string; redirectUri: string; codeChallenge: string }) =>
      `https://accounts.google.com/o/oauth2/v2/auth?${query({ response_type: 'code', client_id: cid, redirect_uri: redirectUri, state, scope, access_type: 'offline', prompt: 'consent', code_challenge: codeChallenge, code_challenge_method: 'S256' })}`,
    token: (p: { code: string; redirectUri: string; codeVerifier: string }) =>
      tokenRequest(env, TOKEN, { grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri, code_verifier: p.codeVerifier, client_id: cid, client_secret: secret }),
    async refreshToken(a: AccountRef): Promise<TokenSet> {
      const t = await tokenRequest(env, TOKEN, { grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: cid, client_secret: secret });
      return { ...t, refreshToken: a.refreshToken };
    },
  };
}

export function youtube(env: AdapterEnv): PlatformAdapter {
  const auth = googleAuth(env, 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl');
  const API = 'https://www.googleapis.com/youtube/v3';
  const get = async (a: { accessToken: string }, path: string) => (await call(env, `${API}/${path}`, { bearer: a.accessToken })).data;
  return {
    platform: 'youtube',
    configured: auth.configured,
    authUrl: auth.authUrl,
    refreshToken: auth.refreshToken,
    async exchangeCode(p) {
      const t = await auth.token(p);
      const data = await get(t, 'channels?part=snippet&mine=true');
      if (!data.items?.length) throw new PlatformError('permanent', 'This Google account has no YouTube channel');
      return data.items.map((c: any) => ({ ...t, externalId: c.id, displayName: c.snippet.title }));
    },
    async publish(a, input) {
      const video = input.media[0]!;
      const bytes = await video.read();
      const session = await call(env, 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        bearer: a.accessToken,
        headers: { 'x-upload-content-length': String(bytes.length), 'x-upload-content-type': video.mimeType },
        json: {
          snippet: { title: String(input.overrides.title).slice(0, 100), description: input.text },
          status: { ...(input.publishAt ? { privacyStatus: 'private', publishAt: input.publishAt.toISOString() } : { privacyStatus: input.overrides.privacy ?? 'public' }), selfDeclaredMadeForKids: false },
        },
      });
      const location = session.headers.get('location');
      if (!location) throw new PlatformError('transient', 'YouTube did not open an upload session');
      const { data } = await call(env, location, { method: 'PUT', bearer: a.accessToken, headers: { 'content-type': video.mimeType }, body: new Uint8Array(bytes), commit: true });
      if (input.thumbnail) {
        // A rejected thumbnail must not fail a video that is already live.
        await call(env, `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${data.id}`, {
          method: 'POST', bearer: a.accessToken, headers: { 'content-type': input.thumbnail.mimeType }, body: new Uint8Array(await input.thumbnail.read()),
        }).catch(() => undefined);
      }
      return { externalId: data.id, url: `https://youtu.be/${data.id}` };
    },
    async fetchInbox(a, since) {
      const data = await get(a, `commentThreads?part=snippet&order=time&maxResults=50&allThreadsRelatedToChannelId=${a.externalId}`);
      const items: InboxItem[] = (data.items ?? []).map((t: any) => {
        const s = t.snippet.topLevelComment.snippet;
        return { threadId: t.id, type: 'comment', messageId: t.snippet.topLevelComment.id, author: s.authorDisplayName, body: s.textOriginal ?? s.textDisplay, at: new Date(s.publishedAt) };
      });
      return { items: items.filter(i => i.at > since) };
    },
    async reply(a, thread, body) {
      const { data } = await call(env, `${API}/comments?part=snippet`, { bearer: a.accessToken, json: { snippet: { parentId: thread.threadId, textOriginal: body } }, commit: true });
      return { externalId: data.id };
    },
    async hide(a, messageId) {
      await call(env, `${API}/comments/setModerationStatus?${query({ id: messageId, moderationStatus: 'heldForReview' })}`, { method: 'POST', bearer: a.accessToken });
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (let i = 0; i < ids.length; i += 50) {
        const data = await get(a, `videos?part=statistics&id=${ids.slice(i, i + 50).join(',')}`);
        for (const v of data.items ?? []) out[v.id] = { views: Number(v.statistics.viewCount), likes: Number(v.statistics.likeCount ?? 0), comments: Number(v.statistics.commentCount ?? 0) };
      }
      return out;
    },
    async fetchFollowers(a) {
      const data = await get(a, `channels?part=statistics&id=${a.externalId}`);
      return Number(data.items?.[0]?.statistics.subscriberCount);
    },
  };
}

export function googleBusiness(env: AdapterEnv): PlatformAdapter {
  const auth = googleAuth(env, 'https://www.googleapis.com/auth/business.manage');
  const V4 = 'https://mybusiness.googleapis.com/v4';
  return {
    platform: 'googlebusiness',
    configured: auth.configured,
    authUrl: auth.authUrl,
    refreshToken: auth.refreshToken,
    async exchangeCode(p) {
      const t = await auth.token(p);
      const { data } = await call(env, 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts', { bearer: t.accessToken });
      const out = [];
      for (const account of data.accounts ?? []) {
        const { data: locs } = await call(env, `https://mybusinessbusinessinformation.googleapis.com/v1/${account.name}/locations?readMask=name,title&pageSize=100`, { bearer: t.accessToken });
        for (const l of locs.locations ?? []) out.push({ ...t, externalId: `${account.name}/${l.name}`, displayName: l.title });
      }
      if (!out.length) throw new PlatformError('permanent', 'No business locations found for this Google account');
      return out;
    },
    async publish(a, input) {
      const { data } = await call(env, `${V4}/${a.externalId}/localPosts`, {
        bearer: a.accessToken, commit: true,
        json: { languageCode: 'en', topicType: 'STANDARD', summary: input.text, media: input.media.map(m => ({ mediaFormat: 'PHOTO', sourceUrl: m.publicUrl })) },
      });
      return { externalId: data.name, url: data.searchUrl };
    },
    async fetchInbox(a, since) {
      const { data } = await call(env, `${V4}/${a.externalId}/reviews`, { bearer: a.accessToken });
      return {
        items: (data.reviews ?? []).filter((r: any) => new Date(r.updateTime) > since).map((r: any): InboxItem => ({
          threadId: r.reviewId, type: 'review', messageId: r.reviewId, author: r.reviewer?.displayName ?? 'Reviewer', body: `${r.starRating}: ${r.comment ?? '(no text)'}`, at: new Date(r.updateTime),
        })),
      };
    },
    async reply(a, thread, body) {
      await call(env, `${V4}/${a.externalId}/reviews/${thread.threadId}/reply`, { method: 'PUT', bearer: a.accessToken, json: { comment: body } });
      return { externalId: `${thread.threadId}/reply` };
    },
  };
}

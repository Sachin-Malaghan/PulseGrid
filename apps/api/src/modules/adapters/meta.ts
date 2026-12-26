// Facebook Pages, Instagram and Threads. All need Meta app review before real users can connect.
import { call, PlatformError, query, tokenRequest, waitFor } from './base.ts';
import type { AccountRef, AdapterEnv, InboxItem, Metrics, PlatformAdapter } from './types.ts';

function metaLogin(env: AdapterEnv, scopes: string) {
  // Private answers to comments need pages_messaging, which Meta must approve first. Asking early would break sign-in.
  const messaging = env.env.META_PRIVATE_REPLIES === 'true';
  const scope = messaging ? `${scopes},pages_messaging` : scopes;
  const { META_APP_ID: cid, META_APP_SECRET: secret } = env.env;
  const G = `https://graph.facebook.com/${env.env.META_GRAPH_VERSION ?? 'v24.0'}`;
  const graph = async (token: string, path: string, params?: Record<string, string | undefined>, commit = false) =>
    (await call(env, `${G}/${path}`, { bearer: token, ...(params ? { form: params, commit } : {}) })).data;
  return {
    G, graph,
    /** One per comment, within 7 days of it. The Page token stands for the Page, also for its Instagram account. */
    privateReply: messaging ? async (a: AccountRef, commentId: string, body: string) => {
      const sent = await graph(a.accessToken, 'me/messages', { recipient: JSON.stringify({ comment_id: commentId }), message: JSON.stringify({ text: body }) }, true);
      return { externalId: String(sent.message_id) };
    } : undefined,
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }: { state: string; redirectUri: string }) =>
      `https://www.facebook.com/${env.env.META_GRAPH_VERSION ?? 'v24.0'}/dialog/oauth?${query({ client_id: cid, redirect_uri: redirectUri, state, scope, response_type: 'code' })}`,
    async pages(code: string, redirectUri: string) {
      const short = await tokenRequest(env, `${G}/oauth/access_token`, { client_id: cid, client_secret: secret, redirect_uri: redirectUri, code });
      // Page tokens derived from a long-lived user token do not expire on a schedule.
      const long = await tokenRequest(env, `${G}/oauth/access_token`, { grant_type: 'fb_exchange_token', client_id: cid, client_secret: secret, fb_exchange_token: short.accessToken });
      const data = await graph(long.accessToken, 'me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100');
      return data.data as any[];
    },
  };
}

export function facebook(env: AdapterEnv): PlatformAdapter {
  const meta = metaLogin(env, 'pages_show_list,pages_manage_posts,pages_read_engagement,pages_manage_engagement,pages_read_user_content');
  const { graph } = meta;
  return {
    platform: 'facebook',
    configured: meta.configured,
    authUrl: meta.authUrl,
    async exchangeCode({ code, redirectUri }) {
      const pages = await meta.pages(code, redirectUri);
      if (!pages.length) throw new PlatformError('permanent', 'No Facebook Pages found');
      return pages.map(p => ({ externalId: p.id, displayName: p.name, accessToken: p.access_token }));
    },
    async publish(a, input) {
      const page = a.externalId;
      const [first] = input.media;
      let result: any;
      const later: Record<string, string> = input.publishAt ? { published: 'false', scheduled_publish_time: String(Math.floor(input.publishAt.getTime() / 1000)) } : {};
      if (input.contentType === 'story') {
        const photo = await graph(a.accessToken, `${page}/photos`, { url: first!.publicUrl, published: 'false' });
        result = await graph(a.accessToken, `${page}/photo_stories`, { photo_id: photo.id }, true);
      } else if (first?.mimeType.startsWith('video/')) {
        result = await graph(a.accessToken, `${page}/videos`, { file_url: first.publicUrl, description: input.text, ...later }, true);
      } else if (input.media.length === 1) {
        result = await graph(a.accessToken, `${page}/photos`, { url: first!.publicUrl, caption: input.text, ...later }, true);
      } else {
        const params: Record<string, string> = { message: input.text, ...later };
        for (const [i, m] of input.media.entries()) {
          const photo = await graph(a.accessToken, `${page}/photos`, { url: m.publicUrl, published: 'false' });
          params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: photo.id });
        }
        result = await graph(a.accessToken, `${page}/feed`, params, true);
      }
      const externalId = result.post_id ?? result.id;
      return { externalId, url: `https://www.facebook.com/${externalId}` };
    },
    async fetchInbox(a, since) {
      const data = await graph(a.accessToken, `${a.externalId}/feed?fields=id,comments.limit(50){id,from,message,created_time}&limit=25`);
      const items: InboxItem[] = [];
      for (const post of data.data ?? []) for (const c of post.comments?.data ?? []) {
        if (c.from?.id === a.externalId || new Date(c.created_time) <= since) continue;
        items.push({ threadId: c.id, type: 'comment', messageId: c.id, author: c.from?.name ?? 'Facebook user', body: c.message ?? '', at: new Date(c.created_time) });
      }
      return { items };
    },
    async reply(a, thread, body) { return { externalId: (await graph(a.accessToken, `${thread.threadId}/comments`, { message: body }, true)).id }; },
    privateReply: meta.privateReply,
    async hide(a, messageId) { await graph(a.accessToken, messageId, { is_hidden: 'true' }); },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const pid of ids) {
        const d = await graph(a.accessToken, `${pid}?fields=reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares`);
        out[pid] = { likes: d.reactions?.summary.total_count, comments: d.comments?.summary.total_count, shares: d.shares?.count ?? 0 };
      }
      return out;
    },
    async fetchFollowers(a) { return (await graph(a.accessToken, `${a.externalId}?fields=followers_count`)).followers_count; },
  };
}

export function instagram(env: AdapterEnv): PlatformAdapter {
  const meta = metaLogin(env, 'pages_show_list,instagram_basic,instagram_content_publish,instagram_manage_comments,instagram_manage_insights');
  const { graph } = meta;
  async function ready(a: AccountRef, container: string) {
    await waitFor(env, async () => {
      const s = await graph(a.accessToken, `${container}?fields=status_code`);
      if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new PlatformError('permanent', 'Instagram rejected the media');
      return s.status_code === 'FINISHED' ? true : undefined;
    }, 'Instagram media');
  }
  return {
    platform: 'instagram',
    configured: meta.configured,
    authUrl: meta.authUrl,
    async exchangeCode({ code, redirectUri }) {
      const pages = (await meta.pages(code, redirectUri)).filter(p => p.instagram_business_account);
      if (!pages.length) throw new PlatformError('permanent', 'No Instagram Business or Creator account is linked to your Pages');
      return pages.map(p => ({ externalId: p.instagram_business_account.id, displayName: `@${p.instagram_business_account.username}`, accessToken: p.access_token }));
    },
    async publish(a, input) {
      const ig = a.externalId;
      const source = (m: (typeof input.media)[number]) => (m.mimeType.startsWith('video/') ? { video_url: m.publicUrl } : { image_url: m.publicUrl });
      let container: string;
      if (input.contentType === 'story') {
        container = (await graph(a.accessToken, `${ig}/media`, { ...source(input.media[0]!), media_type: 'STORIES' })).id;
      } else if (input.media.length === 1) {
        const m = input.media[0]!;
        const cover = input.overrides.coverSeconds;
        container = (await graph(a.accessToken, `${ig}/media`, { ...source(m), caption: input.text, ...(m.mimeType.startsWith('video/') ? { media_type: 'REELS', ...(cover ? { thumb_offset: String(Math.round(Number(cover) * 1000)) } : {}) } : {}) })).id;
      } else {
        const children = [];
        for (const m of input.media) {
          const child = (await graph(a.accessToken, `${ig}/media`, { ...source(m), is_carousel_item: 'true', ...(m.mimeType.startsWith('video/') ? { media_type: 'VIDEO' } : {}) })).id;
          await ready(a, child);
          children.push(child);
        }
        container = (await graph(a.accessToken, `${ig}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: input.text })).id;
      }
      await ready(a, container);
      const published = await graph(a.accessToken, `${ig}/media_publish`, { creation_id: container }, true);
      const info = await graph(a.accessToken, `${published.id}?fields=permalink`).catch(() => ({}));
      return { externalId: published.id, url: info.permalink };
    },
    async fetchInbox(a, since) {
      const data = await graph(a.accessToken, `${a.externalId}/media?fields=id,comments.limit(50){id,username,text,timestamp}&limit=25`);
      const items: InboxItem[] = [];
      for (const post of data.data ?? []) for (const c of post.comments?.data ?? []) {
        if (new Date(c.timestamp) > since) items.push({ threadId: c.id, type: 'comment', messageId: c.id, author: c.username, body: c.text, at: new Date(c.timestamp) });
      }
      return { items };
    },
    async reply(a, thread, body) { return { externalId: (await graph(a.accessToken, `${thread.threadId}/replies`, { message: body }, true)).id }; },
    privateReply: meta.privateReply,
    async hide(a, messageId) { await graph(a.accessToken, messageId, { hide: 'true' }); },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const mid of ids) {
        const d = await graph(a.accessToken, `${mid}/insights?metric=reach,likes,comments,shares,views,saved`);
        const v = Object.fromEntries((d.data ?? []).map((m: any) => [m.name, m.values?.[0]?.value]));
        out[mid] = { reach: v.reach, likes: v.likes, comments: v.comments, shares: v.shares, views: v.views, platformSpecific: { saved: v.saved } };
      }
      return out;
    },
    async fetchFollowers(a) { return (await graph(a.accessToken, `${a.externalId}?fields=followers_count`)).followers_count; },
  };
}

export function threads(env: AdapterEnv): PlatformAdapter {
  const { THREADS_APP_ID: cid, THREADS_APP_SECRET: secret } = env.env;
  const T = 'https://graph.threads.net';
  const api = async (token: string, path: string, params?: Record<string, string | undefined>, commit = false) =>
    (await call(env, `${T}/v1.0/${path}`, { bearer: token, ...(params ? { form: params, commit } : {}) })).data;

  async function create(a: AccountRef, params: Record<string, string>) {
    const container = (await api(a.accessToken, `${a.externalId}/threads`, params)).id;
    await waitFor(env, async () => {
      const s = await api(a.accessToken, `${container}?fields=status`);
      if (s.status === 'ERROR') throw new PlatformError('permanent', 'Threads rejected the post');
      return s.status === 'FINISHED' || s.status === 'PUBLISHED' ? true : undefined;
    }, 'Threads media');
    return container as string;
  }
  const publishContainer = async (a: AccountRef, creation_id: string) => (await api(a.accessToken, `${a.externalId}/threads_publish`, { creation_id }, true)).id as string;
  const mediaParams = (m: { mimeType: string; publicUrl: string }): Record<string, string> =>
    m.mimeType.startsWith('video/') ? { media_type: 'VIDEO', video_url: m.publicUrl } : { media_type: 'IMAGE', image_url: m.publicUrl };

  return {
    platform: 'threads',
    configured: () => !!(cid && secret),
    authUrl: ({ state, redirectUri }) => `https://threads.net/oauth/authorize?${query({ client_id: cid, redirect_uri: redirectUri, state, response_type: 'code', scope: 'threads_basic,threads_content_publish,threads_read_replies,threads_manage_replies,threads_manage_insights,threads_delete' })}`,
    async exchangeCode({ code, redirectUri }) {
      const short = await tokenRequest(env, `${T}/oauth/access_token`, { client_id: cid, client_secret: secret, grant_type: 'authorization_code', redirect_uri: redirectUri, code });
      const { data: long } = await call(env, `${T}/access_token?${query({ grant_type: 'th_exchange_token', client_secret: secret, access_token: short.accessToken })}`, { secretUrl: true });
      const me = await api(long.access_token, 'me?fields=id,username');
      return [{ externalId: me.id, displayName: `@${me.username}`, accessToken: long.access_token, expiresAt: new Date(env.now().getTime() + long.expires_in * 1000) }];
    },
    async refreshToken(a) {
      const { data } = await call(env, `${T}/refresh_access_token?${query({ grant_type: 'th_refresh_token', access_token: a.accessToken })}`, { secretUrl: true });
      return { accessToken: data.access_token, expiresAt: new Date(env.now().getTime() + data.expires_in * 1000) };
    },
    async publish(a, input) {
      let container: string;
      const reply: Record<string, string> = input.replyTo ? { reply_to_id: input.replyTo.parentId } : {};
      if (input.poll) reply.poll_attachment = JSON.stringify(Object.fromEntries(input.poll.options.map((o, i) => [`option_${'abcd'[i]}`, o])));
      if (!input.media.length) container = await create(a, { media_type: 'TEXT', text: input.text, ...reply });
      else if (input.media.length === 1) container = await create(a, { ...mediaParams(input.media[0]!), text: input.text, ...reply });
      else {
        const children = [];
        for (const m of input.media) children.push(await create(a, { ...mediaParams(m), is_carousel_item: 'true' }));
        container = await create(a, { media_type: 'CAROUSEL', children: children.join(','), text: input.text, ...reply });
      }
      const mid = await publishContainer(a, container);
      const info = await api(a.accessToken, `${mid}?fields=permalink`).catch(() => ({}));
      return { externalId: mid, url: info.permalink };
    },
    async fetchInbox(a, since, postIds) {
      const items: InboxItem[] = [];
      for (const pid of postIds) {
        const d = await api(a.accessToken, `${pid}/replies?fields=id,text,username,timestamp`);
        for (const r of d.data ?? []) {
          if (new Date(r.timestamp) > since) items.push({ threadId: pid, type: 'comment', messageId: r.id, author: r.username, body: r.text ?? '', at: new Date(r.timestamp) });
        }
      }
      return { items };
    },
    async reply(a, thread, body) {
      const container = await create(a, { media_type: 'TEXT', text: body, reply_to_id: thread.lastMessageId });
      return { externalId: await publishContainer(a, container) };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const mid of ids) {
        const d = await api(a.accessToken, `${mid}/insights?metric=views,likes,replies,reposts,quotes`);
        const v = Object.fromEntries((d.data ?? []).map((m: any) => [m.name, m.values?.[0]?.value]));
        out[mid] = { views: v.views, likes: v.likes, comments: v.replies, shares: (v.reposts ?? 0) + (v.quotes ?? 0) };
      }
      return out;
    },
  };
}

// Bluesky, Telegram and Mastodon: open APIs, connected with user-supplied credentials.
import { assertPublicUrl } from '../../lib/net.ts';
import { blobOf, call, PlatformError, query } from './base.ts';
import type { AccountRef, AdapterEnv, InboxItem, Metrics, PlatformAdapter, PublishInput } from './types.ts';

// ---- Bluesky (AT Protocol) ----
const BSKY = 'https://bsky.social/xrpc';

function linkFacets(text: string) {
  return [...text.matchAll(/https?:\/\/[^\s]+[^\s.,;:!?)]/g)].map(m => ({
    index: { byteStart: Buffer.byteLength(text.slice(0, m.index)), byteEnd: Buffer.byteLength(text.slice(0, m.index! + m[0].length)) },
    features: [{ $type: 'app.bsky.richtext.facet#link', uri: m[0] }],
  }));
}
const bskyUrl = (handle: string, uri: string) => `https://bsky.app/profile/${handle}/post/${uri.split('/').pop()}`;

export function bluesky(env: AdapterEnv): PlatformAdapter {
  const session = async (a: AccountRef) => a.accessToken;
  const get = async (a: AccountRef, method: string, params: string) => (await call(env, `${BSKY}/${method}?${params}`, { bearer: await session(a) })).data;
  return {
    platform: 'bluesky',
    configured: () => true,
    async connect({ identifier, appPassword }) {
      const { data } = await call(env, `${BSKY}/com.atproto.server.createSession`, { json: { identifier: identifier?.replace(/^@/, ''), password: appPassword } });
      // Access tokens are short-lived; the refresh token keeps the connection alive without storing the app password.
      return [{ externalId: data.did, displayName: data.handle, accessToken: data.accessJwt, refreshToken: data.refreshJwt, expiresAt: new Date(env.now().getTime() + 3600_000), meta: { handle: data.handle } }];
    },
    async refreshToken(a) {
      const { data } = await call(env, `${BSKY}/com.atproto.server.refreshSession`, { method: 'POST', bearer: a.refreshToken });
      return { accessToken: data.accessJwt, refreshToken: data.refreshJwt, expiresAt: new Date(env.now().getTime() + 3600_000) };
    },
    async publish(a, input) {
      const images = [];
      for (const m of input.media) {
        const { data } = await call(env, `${BSKY}/com.atproto.repo.uploadBlob`, { bearer: a.accessToken, headers: { 'content-type': m.mimeType }, body: new Uint8Array(await m.read()) });
        images.push({ alt: m.alt ?? '', image: data.blob });
      }
      let reply;
      if (input.replyTo) {
        const parent = (await get(a, 'app.bsky.feed.getPosts', query({ uris: input.replyTo.parentId }))).posts?.[0];
        if (!parent) throw new PlatformError('transient', 'The previous part of the thread is not visible yet');
        const ref = { uri: parent.uri, cid: parent.cid };
        reply = { root: parent.record.reply?.root ?? ref, parent: ref };
      }
      const { data } = await call(env, `${BSKY}/com.atproto.repo.createRecord`, {
        bearer: a.accessToken, commit: true,
        json: {
          repo: a.externalId, collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post', text: input.text, createdAt: env.now().toISOString(), facets: linkFacets(input.text), ...(reply ? { reply } : {}),
            ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {}),
          },
        },
      });
      return { externalId: data.uri, url: bskyUrl(a.meta.handle, data.uri) };
    },
    async findRecent(a, input, since) {
      const data = await get(a, 'app.bsky.feed.getAuthorFeed', query({ actor: a.externalId, limit: '20' }));
      const hit = data.feed?.find((f: any) => f.post.record.text === input.text && new Date(f.post.record.createdAt) >= since);
      return hit && { externalId: hit.post.uri, url: bskyUrl(a.meta.handle, hit.post.uri) };
    },
    async fetchInbox(a, since) {
      const data = await get(a, 'app.bsky.notification.listNotifications', query({ limit: '50' }));
      const items: InboxItem[] = (data.notifications ?? [])
        .filter((n: any) => (n.reason === 'reply' || n.reason === 'mention') && new Date(n.indexedAt) > since)
        .map((n: any) => ({ threadId: n.record?.reply?.root?.uri ?? n.uri, type: n.reason === 'reply' ? 'comment' : 'mention', messageId: n.uri, author: n.author.handle, body: n.record?.text ?? '', at: new Date(n.indexedAt) }));
      return { items };
    },
    async reply(a, thread, body) {
      const data = await get(a, 'app.bsky.feed.getPosts', query({ uris: thread.lastMessageId }));
      const parent = data.posts?.[0];
      if (!parent) throw new PlatformError('permanent', 'The post being replied to no longer exists');
      const ref = { uri: parent.uri, cid: parent.cid };
      const { data: out } = await call(env, `${BSKY}/com.atproto.repo.createRecord`, {
        bearer: a.accessToken, commit: true,
        json: { repo: a.externalId, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: body, createdAt: env.now().toISOString(), facets: linkFacets(body), reply: { root: parent.record.reply?.root ?? ref, parent: ref } } },
      });
      return { externalId: out.uri };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (let i = 0; i < ids.length; i += 25) {
        const params = ids.slice(i, i + 25).map(u => `uris=${encodeURIComponent(u)}`).join('&');
        const data = await get(a, 'app.bsky.feed.getPosts', params);
        for (const p of data.posts ?? []) out[p.uri] = { likes: p.likeCount, comments: p.replyCount, shares: (p.repostCount ?? 0) + (p.quoteCount ?? 0) };
      }
      return out;
    },
    async fetchFollowers(a) { return (await get(a, 'app.bsky.actor.getProfile', query({ actor: a.externalId }))).followersCount; },
  };
}

// ---- Telegram Bot API ----
export function telegram(env: AdapterEnv): PlatformAdapter {
  const tg = async (token: string, method: string, opts: Parameters<typeof call>[2] = {}) =>
    (await call(env, `https://api.telegram.org/bot${token}/${method}`, { method: 'POST', secretUrl: true, ...opts })).data.result;
  const link = (chat: any, messageId: number) => (chat?.username ? `https://t.me/${chat.username}/${messageId}` : undefined);
  return {
    platform: 'telegram',
    configured: () => true,
    async connect({ botToken, chatId }) {
      if (!/^\d+:[\w-]{30,}$/.test(botToken ?? '')) throw new PlatformError('permanent', 'That does not look like a bot token');
      const me = await tg(botToken!, 'getMe');
      const chat = await tg(botToken!, 'getChat', { json: { chat_id: chatId } });
      return [{ externalId: String(chat.id), displayName: chat.title ?? chat.username ?? String(chat.id), accessToken: botToken!, meta: { bot: me.username, username: chat.username } }];
    },
    async publish(a, input) {
      const chat_id = a.externalId;
      const silent = !!input.overrides.silent;
      let msg: any;
      if (input.poll) {
        // Telegram closes a timed poll after at most 10 minutes, so ours stay open.
        msg = await tg(a.accessToken, 'sendPoll', { json: { chat_id, question: input.text, options: input.poll.options.map(text => ({ text })), disable_notification: silent }, commit: true });
      } else if (!input.media.length) {
        msg = await tg(a.accessToken, 'sendMessage', { json: { chat_id, text: input.text, disable_notification: silent }, commit: true });
      } else {
        const form = new FormData();
        form.set('chat_id', chat_id);
        form.set('disable_notification', String(silent));
        const kind = (t: string) => (t.startsWith('video/') ? 'video' : 'photo');
        if (input.media.length === 1) {
          const m = input.media[0]!;
          form.set('caption', input.text);
          form.set(kind(m.mimeType), blobOf(await m.read(), m.mimeType), m.filename);
          msg = await tg(a.accessToken, kind(m.mimeType) === 'video' ? 'sendVideo' : 'sendPhoto', { body: form, commit: true });
        } else {
          const group = [];
          for (const [i, m] of input.media.entries()) {
            form.set(`f${i}`, blobOf(await m.read(), m.mimeType), m.filename);
            group.push({ type: kind(m.mimeType), media: `attach://f${i}`, ...(i === 0 ? { caption: input.text } : {}) });
          }
          form.set('media', JSON.stringify(group));
          msg = (await tg(a.accessToken, 'sendMediaGroup', { body: form, commit: true }))[0];
        }
      }
      return { externalId: String(msg.message_id), url: link(msg.chat, msg.message_id) };
    },
    async fetchInbox(a, _since) {
      // Comments arrive from the channel's linked discussion group, or directly in groups.
      const updates = await tg(a.accessToken, 'getUpdates', { json: { offset: a.meta.offset ?? 0, timeout: 0, allowed_updates: ['message'] } });
      const items: InboxItem[] = [];
      let offset = a.meta.offset ?? 0;
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message;
        if (!m?.text || m.is_automatic_forward) continue;
        items.push({
          threadId: `${m.chat.id}:${m.message_thread_id ?? m.reply_to_message?.message_id ?? m.message_id}`, type: 'comment',
          messageId: `${m.chat.id}:${m.message_id}`, author: m.from?.username ?? m.from?.first_name ?? 'unknown', body: m.text, at: new Date(m.date * 1000),
        });
      }
      return { items, meta: { offset } };
    },
    async reply(a, thread, body) {
      const [chat_id, message_id] = thread.lastMessageId.split(':');
      const msg = await tg(a.accessToken, 'sendMessage', { json: { chat_id, text: body, reply_parameters: { message_id: Number(message_id) } }, commit: true });
      return { externalId: `${chat_id}:${msg.message_id}` };
    },
    async fetchFollowers(a) { return tg(a.accessToken, 'getChatMemberCount', { json: { chat_id: a.externalId } }); },
  };
}

// ---- Mastodon ----
const stripHtml = (html: string) => html.replace(/<br\s*\/?>/g, '\n').replace(/<\/p><p>/g, '\n\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

export function mastodon(env: AdapterEnv, checkUrl: (u: string) => Promise<unknown> = assertPublicUrl): PlatformAdapter {
  // The instance host is user-supplied, so every call re-checks that it is public.
  const m = async (instance: string, path: string, opts: Parameters<typeof call>[2]) => {
    await checkUrl(instance + path);
    return (await call(env, instance + path, opts)).data;
  };
  const get = (a: AccountRef, path: string) => m(a.meta.instance, path, { bearer: a.accessToken });
  async function post(a: AccountRef, body: Record<string, unknown>, key: string) {
    // Mastodon de-duplicates on Idempotency-Key, so a plain retry is safe here.
    return m(a.meta.instance, '/api/v1/statuses', { bearer: a.accessToken, headers: { 'idempotency-key': key }, json: body });
  }
  return {
    platform: 'mastodon',
    configured: () => true,
    async connect({ instance, accessToken }) {
      const origin = new URL(/^https?:\/\//.test(instance ?? '') ? instance! : `https://${instance}`).origin;
      const me = await m(origin, '/api/v1/accounts/verify_credentials', { bearer: accessToken });
      return [{ externalId: `${me.id}@${new URL(origin).host}`, displayName: `@${me.username}@${new URL(origin).host}`, accessToken: accessToken!, meta: { instance: origin, accountId: me.id } }];
    },
    async publish(a, input: PublishInput) {
      const ids = [];
      for (const file of input.media) {
        const form = new FormData();
        form.set('file', blobOf(await file.read(), file.mimeType), file.filename);
        if (file.alt) form.set('description', file.alt);
        const uploaded = await m(a.meta.instance, '/api/v2/media', { bearer: a.accessToken, body: form });
        ids.push(uploaded.id);
      }
      const s = await post(a, { status: input.text, media_ids: ids, visibility: input.overrides.visibility ?? 'public', ...(input.poll ? { poll: { options: input.poll.options, expires_in: input.poll.durationMinutes * 60 } } : {}), ...(input.replyTo ? { in_reply_to_id: input.replyTo.parentId } : {}) }, input.idempotencyKey);
      return { externalId: s.id, url: s.url };
    },
    async fetchInbox(a, since) {
      const list = await get(a, '/api/v1/notifications?types[]=mention&limit=40');
      return {
        items: list.filter((n: any) => n.status && new Date(n.created_at) > since).map((n: any): InboxItem => ({
          threadId: n.status.in_reply_to_id ?? n.status.id, type: n.status.in_reply_to_id ? 'comment' : 'mention',
          messageId: n.status.id, author: n.account.acct, body: stripHtml(n.status.content), at: new Date(n.created_at),
        })),
      };
    },
    async reply(a, thread, body) {
      const original = await get(a, `/api/v1/statuses/${thread.lastMessageId}`);
      const s = await post(a, { status: `@${original.account.acct} ${body}`, in_reply_to_id: thread.lastMessageId, visibility: original.visibility }, `reply-${thread.lastMessageId}-${body.length}`);
      return { externalId: s.id };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const sid of ids) {
        const s = await get(a, `/api/v1/statuses/${sid}`);
        out[sid] = { likes: s.favourites_count, shares: s.reblogs_count, comments: s.replies_count };
      }
      return out;
    },
    async fetchFollowers(a) { return (await get(a, '/api/v1/accounts/verify_credentials')).followers_count; },
  };
}

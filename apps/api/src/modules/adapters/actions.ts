// What can be done to a post after it is out: delete, edit, comment on it. One place, per platform (update checklist sections 3-4).
import type { PlatformId } from '@pulsegrid/shared';
import { assertPublicUrl } from '../../lib/net.ts';
import { id } from '../../lib/crypto.ts';
import { call, PlatformError, query } from './base.ts';
import type { AccountRef, AdapterEnv, PlatformAdapter } from './types.ts';

export type PostActions = Pick<PlatformAdapter, 'remove' | 'edit' | 'comment' | 'repost'>;

export function actionsFor(env: AdapterEnv, checkUrl: (u: string) => Promise<unknown> = assertPublicUrl): Partial<Record<PlatformId, PostActions>> {
  const run = async (url: string, a: AccountRef, opts: Parameters<typeof call>[2] = {}) => call(env, url, { bearer: a.accessToken, ...opts });

  const li = (a: AccountRef, path: string, opts: Parameters<typeof call>[2] = {}) => run(`https://api.linkedin.com${path}`, a, {
    ...opts, headers: { 'linkedin-version': env.env.LINKEDIN_VERSION ?? '202611', 'x-restli-protocol-version': '2.0.0', ...(opts.headers as object) },
  });
  const G = `https://graph.facebook.com/${env.env.META_GRAPH_VERSION ?? 'v24.0'}`;
  const tg = async (a: AccountRef, method: string, json: unknown) =>
    (await call(env, `https://api.telegram.org/bot${a.accessToken}/${method}`, { method: 'POST', secretUrl: true, json })).data.result;
  const masto = async (a: AccountRef, path: string, opts: Parameters<typeof call>[2]) => {
    await checkUrl(a.meta.instance + path);
    return run(a.meta.instance + path, a, opts);
  };
  const YT = 'https://www.googleapis.com/youtube/v3';
  const reddit = async (a: AccountRef, path: string, form: Record<string, string>) => {
    const { data } = await run(`https://oauth.reddit.com${path}`, a, { headers: { 'user-agent': env.env.REDDIT_USER_AGENT ?? 'web:pulsegrid:v0.1' }, form });
    const errors = data?.json?.errors;
    if (errors?.length) throw new PlatformError('permanent', errors[0][1]);
  };

  return {
    x: {
      async remove(a, postId) { await run(`https://api.x.com/2/tweets/${postId}`, a, { method: 'DELETE' }); },
      async repost(a, postId) { await run(`https://api.x.com/2/users/${a.externalId}/retweets`, a, { json: { tweet_id: postId } }); },
    },
    bluesky: {
      async repost(a, uri) {
        const rkey = uri.split('/').pop()!;
        const { data } = await run(`https://bsky.social/xrpc/com.atproto.repo.getRecord?${query({ repo: a.externalId, collection: 'app.bsky.feed.post', rkey })}`, a);
        await run('https://bsky.social/xrpc/com.atproto.repo.createRecord', a, {
          json: { repo: a.externalId, collection: 'app.bsky.feed.repost', record: { $type: 'app.bsky.feed.repost', subject: { uri: data.uri, cid: data.cid }, createdAt: env.now().toISOString() } },
        });
      },
      async remove(a, uri) {
        await run('https://bsky.social/xrpc/com.atproto.repo.deleteRecord', a, { json: { repo: a.externalId, collection: 'app.bsky.feed.post', rkey: uri.split('/').pop() } });
      },
    },
    mastodon: {
      async repost(a, postId) { await masto(a, `/api/v1/statuses/${postId}/reblog`, { method: 'POST' }); },
      async remove(a, postId) { await masto(a, `/api/v1/statuses/${postId}`, { method: 'DELETE' }); },
      async edit(a, postId, text) { await masto(a, `/api/v1/statuses/${postId}`, { method: 'PUT', json: { status: text } }); },
    },
    linkedin: {
      async remove(a, urn) { await li(a, `/rest/posts/${encodeURIComponent(urn)}`, { method: 'DELETE' }); },
      async edit(a, urn, text) {
        await li(a, `/rest/posts/${encodeURIComponent(urn)}`, {
          method: 'POST', headers: { 'x-restli-method': 'PARTIAL_UPDATE' },
          json: { patch: { $set: { commentary: text.replace(/[\\|{}@[\]()<>*_~]/g, '\\$&') } } },
        });
      },
      async comment(a, urn, text) {
        const r = await li(a, `/rest/socialActions/${encodeURIComponent(urn)}/comments`, { json: { actor: a.externalId, object: urn, message: { text } }, commit: true });
        return { externalId: r.data?.$URN ?? r.data?.id ?? r.headers.get('x-restli-id') ?? id('cmt') };
      },
    },
    facebook: {
      async remove(a, postId) { await run(`${G}/${postId}`, a, { method: 'DELETE' }); },
      async edit(a, postId, text) { await run(`${G}/${postId}`, a, { form: { message: text } }); },
      async comment(a, postId, text) { return { externalId: (await run(`${G}/${postId}/comments`, a, { form: { message: text }, commit: true })).data.id }; },
    },
    instagram: {
      // The Instagram API cannot delete or edit a published post.
      async comment(a, mediaId, text) { return { externalId: (await run(`${G}/${mediaId}/comments`, a, { form: { message: text }, commit: true })).data.id }; },
    },
    threads: {
      async remove(a, mediaId) { await run(`https://graph.threads.net/v1.0/${mediaId}`, a, { method: 'DELETE' }); },
    },
    youtube: {
      async remove(a, videoId) { await run(`${YT}/videos?${query({ id: videoId })}`, a, { method: 'DELETE' }); },
      async edit(a, videoId, text) {
        const { data } = await run(`${YT}/videos?part=snippet&id=${videoId}`, a);
        const snippet = data.items?.[0]?.snippet;
        if (!snippet) throw new PlatformError('permanent', 'That video no longer exists');
        await run(`${YT}/videos?part=snippet`, a, { method: 'PUT', json: { id: videoId, snippet: { title: snippet.title, categoryId: snippet.categoryId, tags: snippet.tags, description: text } } });
      },
      async comment(a, videoId, text) {
        const { data } = await run(`${YT}/commentThreads?part=snippet`, a, { json: { snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } }, commit: true });
        return { externalId: data.id };
      },
    },
    telegram: {
      async remove(a, messageId) { await tg(a, 'deleteMessage', { chat_id: a.externalId, message_id: Number(messageId) }); },
      async edit(a, messageId, text, hasMedia) {
        await tg(a, hasMedia ? 'editMessageCaption' : 'editMessageText', { chat_id: a.externalId, message_id: Number(messageId), [hasMedia ? 'caption' : 'text']: text });
      },
    },
    reddit: {
      async remove(a, name) { await reddit(a, '/api/del', { id: name }); },
      async edit(a, name, text) { await reddit(a, '/api/editusertext', { api_type: 'json', thing_id: name, text }); },
    },
    pinterest: {
      async remove(a, pinId) { await run(`https://api.pinterest.com/v5/pins/${pinId}`, a, { method: 'DELETE' }); },
    },
    tumblr: {
      async remove(a, postId) { await run(`https://api.tumblr.com/v2/blog/${a.externalId}/post/delete`, a, { json: { id: postId } }); },
    },
    devto: {
      // DEV has no delete; articles can only be edited.
      async edit(a, articleId, text) {
        await call(env, `https://dev.to/api/articles/${articleId}`, { method: 'PUT', headers: { 'api-key': a.accessToken, accept: 'application/vnd.forem.api-v1+json', 'user-agent': 'pulsegrid/0.1' }, json: { article: { body_markdown: text } } });
      },
    },
    sandbox: {
      async repost() {},
      async remove() {},
      async edit(_a, _postId, text) { if (text.includes('[fail]')) throw new PlatformError('permanent', 'Sandbox: rejected on purpose'); },
      async comment() { return { externalId: id('cmt') }; },
    },
  };
}

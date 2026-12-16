// Discord, Slack, WordPress, Lemmy and Hashnode. Written from each platform's public API documentation.
import { assertPublicUrl } from '../../lib/net.ts';
import { id } from '../../lib/crypto.ts';
import { blobOf, call, PlatformError, query } from './base.ts';
import type { AccountRef, AdapterEnv, PlatformAdapter, PublishInput } from './types.ts';

type CheckUrl = (u: string) => Promise<unknown>;

/** Webhook addresses are secrets, and only the platform's own host is accepted. */
function webhook(value: string | undefined, pattern: RegExp, name: string) {
  const url = value?.trim() ?? '';
  if (!pattern.test(url)) throw new PlatformError('permanent', `That does not look like a ${name} webhook address`);
  return url;
}
const origin = (value: string | undefined) => {
  const v = value?.trim() ?? '';
  try { return new URL(/^https?:\/\//.test(v) ? v : `https://${v}`).origin; } catch { throw new PlatformError('permanent', 'Enter the site address'); }
};

export function discord(env: AdapterEnv): PlatformAdapter {
  const HOOK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
  const hook = async (url: string, path = '', opts: Parameters<typeof call>[2] = {}) => (await call(env, url + path, { secretUrl: true, ...opts })).data;
  return {
    platform: 'discord',
    configured: () => true,
    async connect({ webhookUrl }) {
      const url = webhook(webhookUrl, HOOK, 'Discord');
      const info = await hook(url);
      return [{ externalId: info.id, displayName: info.name ?? 'Discord channel', accessToken: url }];
    },
    async publish(a, input) {
      // Never let a post ping everyone.
      const payload = { content: input.text, allowed_mentions: { parse: [] as string[] } };
      let opts: Parameters<typeof call>[2] = { json: payload, commit: true };
      if (input.media.length) {
        const form = new FormData();
        form.set('payload_json', JSON.stringify({ ...payload, attachments: input.media.map((m, i) => ({ id: i, filename: m.filename, description: m.alt ?? '' })) }));
        for (const [i, m] of input.media.entries()) form.set(`files[${i}]`, blobOf(await m.read(), m.mimeType), m.filename);
        opts = { body: form, commit: true };
      }
      const msg = await hook(a.accessToken, '?wait=true', opts);
      return { externalId: msg.id };
    },
    async edit(a, messageId, text) { await hook(a.accessToken, `/messages/${messageId}`, { method: 'PATCH', json: { content: text, allowed_mentions: { parse: [] } } }); },
    async remove(a, messageId) { await hook(a.accessToken, `/messages/${messageId}`, { method: 'DELETE' }); },
    async preflight(a) { await hook(a.accessToken); return [{ id: 'webhook', label: 'Discord accepts the webhook', ok: true }]; },
  };
}

export function slack(env: AdapterEnv): PlatformAdapter {
  const HOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+$/;
  return {
    platform: 'slack',
    configured: () => true,
    // A webhook cannot be checked without posting, so only its shape is verified.
    async connect({ webhookUrl, label }) {
      const url = webhook(webhookUrl, HOOK, 'Slack');
      return [{ externalId: url.split('/').slice(-2)[0]!, displayName: label?.trim() || 'Slack channel', accessToken: url }];
    },
    async publish(a, input) {
      // Escaping <, > and & stops text from becoming a mention such as <!channel>.
      const text = input.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      await call(env, a.accessToken, { json: { text }, secretUrl: true, commit: true });
      // Incoming webhooks return no message id.
      return { externalId: id('slack') };
    },
  };
}

export function wordpress(env: AdapterEnv, checkUrl: CheckUrl = assertPublicUrl): PlatformAdapter {
  const api = async (a: { accessToken: string; meta: Record<string, any> }, path: string, opts: Parameters<typeof call>[2] = {}) => {
    const url = `${a.meta.site}/wp-json/wp/v2${path}`;
    await checkUrl(url);
    return (await call(env, url, { ...opts, headers: { authorization: `Basic ${a.accessToken}`, ...(opts.headers as object) } })).data;
  };
  const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').split(/\n{2,}/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('\n');
  return {
    platform: 'wordpress',
    configured: () => true,
    async connect({ site, username, appPassword }) {
      const home = origin(site);
      const accessToken = Buffer.from(`${username}:${appPassword}`).toString('base64');
      const me = await api({ accessToken, meta: { site: home } }, '/users/me');
      return [{ externalId: `${me.id}@${new URL(home).host}`, displayName: `${me.name} (${new URL(home).host})`, accessToken, meta: { site: home } }];
    },
    async publish(a, input) {
      const images: { id: number; source_url: string }[] = [];
      for (const m of input.media) {
        const uploaded = await api(a, '/media', {
          method: 'POST', body: new Uint8Array(await m.read()),
          headers: { 'content-type': m.mimeType, 'content-disposition': `attachment; filename="${m.filename.replace(/[^\w.-]/g, '_')}"` },
        });
        if (m.alt) await api(a, `/media/${uploaded.id}`, { json: { alt_text: m.alt } });
        images.push(uploaded);
      }
      const extra = images.slice(1).map(i => `<figure><img src="${i.source_url}" alt=""></figure>`).join('');
      const post = await api(a, '/posts', {
        commit: true,
        json: { title: String(input.overrides.title), content: html(input.text) + extra, status: input.overrides.publishStatus ?? 'publish', ...(images[0] ? { featured_media: images[0].id } : {}) },
      });
      return { externalId: String(post.id), url: post.link };
    },
    async edit(a, postId, text) { await api(a, `/posts/${postId}`, { json: { content: html(text) } }); },
    // Moves the post to the site's bin.
    async remove(a, postId) { await api(a, `/posts/${postId}`, { method: 'DELETE' }); },
    async preflight(a) { await api(a, '/users/me'); return [{ id: 'login', label: 'WordPress accepts the application password', ok: true }]; },
  };
}

export function lemmy(env: AdapterEnv, checkUrl: CheckUrl = assertPublicUrl): PlatformAdapter {
  const api = async (a: { accessToken?: string; meta: Record<string, any> }, path: string, opts: Parameters<typeof call>[2] = {}) => {
    const url = `${a.meta.instance}/api/v3${path}`;
    await checkUrl(url);
    return (await call(env, url, { ...opts, ...(a.accessToken ? { bearer: a.accessToken } : {}) })).data;
  };
  const communityId = async (a: AccountRef, name: string) => (await api(a, `/community?${query({ name: name.replace(/^!/, '') })}`)).community_view.community.id;
  const body = (input: PublishInput) => ({ name: String(input.overrides.title), body: input.text, ...(input.overrides.link ? { url: String(input.overrides.link) } : {}) });
  return {
    platform: 'lemmy',
    configured: () => true,
    async connect({ instance, username, password }) {
      const home = origin(instance);
      const session = await api({ meta: { instance: home } }, '/user/login', { json: { username_or_email: username, password } });
      if (!session.jwt) throw new PlatformError('auth', 'Lemmy did not accept that sign-in');
      return [{ externalId: `${username}@${new URL(home).host}`, displayName: `${username}@${new URL(home).host}`, accessToken: session.jwt, meta: { instance: home } }];
    },
    async publish(a, input) {
      const community_id = await communityId(a, String(input.overrides.community));
      const { post_view } = await api(a, '/post', { json: { ...body(input), community_id }, commit: true });
      return { externalId: String(post_view.post.id), url: post_view.post.ap_id };
    },
    async edit(a, postId, text) { await api(a, '/post', { method: 'PUT', json: { post_id: Number(postId), body: text } }); },
    async remove(a, postId) { await api(a, '/post/delete', { json: { post_id: Number(postId), deleted: true } }); },
  };
}

export function hashnode(env: AdapterEnv): PlatformAdapter {
  async function gql<T = any>(token: string, q: string, variables: unknown = {}, commit = false): Promise<T> {
    const { data } = await call(env, 'https://gql.hashnode.com', { json: { query: q, variables }, headers: { authorization: token }, commit });
    if (data.errors?.length) throw new PlatformError('permanent', data.errors[0].message);
    return data.data;
  }
  const publications = async (token: string) =>
    (await gql(token, 'query { me { publications(first: 10) { edges { node { id title } } } } }')).me.publications.edges.map((e: any) => e.node);
  return {
    platform: 'hashnode',
    configured: () => true,
    async connect({ token }) {
      if (!token?.trim()) throw new PlatformError('permanent', 'Paste your Hashnode access token');
      const found = await publications(token.trim());
      if (!found.length) throw new PlatformError('permanent', 'This Hashnode account has no blog');
      return found.map((p: any) => ({ externalId: p.id, displayName: p.title, accessToken: token.trim() }));
    },
    async publish(a, input) {
      const tags = String(input.overrides.tags ?? '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 5)
        .map(name => ({ name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') }));
      const out = await gql(a.accessToken, 'mutation Publish($input: PublishPostInput!) { publishPost(input: $input) { post { id url } } }',
        { input: { publicationId: a.externalId, title: String(input.overrides.title), contentMarkdown: input.text, tags } }, true);
      return { externalId: out.publishPost.post.id, url: out.publishPost.post.url };
    },
    async preflight(a) { await publications(a.accessToken); return [{ id: 'token', label: 'Hashnode accepts the token', ok: true }]; },
  };
}

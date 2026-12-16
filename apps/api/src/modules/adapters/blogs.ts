// Medium and DEV: long-form publishing with a personal token.
import { call, PlatformError } from './base.ts';
import type { AdapterEnv, Metrics, PlatformAdapter } from './types.ts';

const tagList = (v: unknown, max: number) => String(v ?? '').split(',').map(t => t.trim()).filter(Boolean).slice(0, max);

export function medium(env: AdapterEnv): PlatformAdapter {
  const API = 'https://api.medium.com/v1';
  const me = async (token: string) => (await call(env, `${API}/me`, { bearer: token })).data.data;
  return {
    platform: 'medium',
    configured: () => true,
    async connect({ token }) {
      if (!token?.trim()) throw new PlatformError('permanent', 'Paste your Medium integration token');
      const u = await me(token.trim());
      return [{ externalId: u.id, displayName: `@${u.username}`, accessToken: token.trim() }];
    },
    async publish(a, input) {
      const title = String(input.overrides.title);
      const { data } = await call(env, `${API}/users/${a.externalId}/posts`, {
        bearer: a.accessToken, commit: true,
        json: { title, contentFormat: 'markdown', content: `# ${title}\n\n${input.text}`, publishStatus: input.overrides.publishStatus ?? 'public', tags: tagList(input.overrides.tags, 5) },
      });
      return { externalId: data.data.id, url: data.data.url };
    },
    async preflight(a) { await me(a.accessToken); return [{ id: 'token', label: 'Medium accepts the token', ok: true }]; },
  };
}

export function devto(env: AdapterEnv): PlatformAdapter {
  const API = 'https://dev.to/api';
  const headers = (key: string) => ({ 'api-key': key, accept: 'application/vnd.forem.api-v1+json', 'user-agent': 'pulsegrid/0.1' });
  const get = async (key: string, path: string) => (await call(env, API + path, { headers: headers(key) })).data;
  return {
    platform: 'devto',
    configured: () => true,
    async connect({ apiKey }) {
      if (!apiKey?.trim()) throw new PlatformError('permanent', 'Paste your DEV API key');
      const u = await get(apiKey.trim(), '/users/me');
      return [{ externalId: String(u.id), displayName: `@${u.username}`, accessToken: apiKey.trim() }];
    },
    async publish(a, input) {
      const { data } = await call(env, `${API}/articles`, {
        headers: headers(a.accessToken), commit: true,
        json: { article: { title: String(input.overrides.title), body_markdown: input.text, published: input.overrides.publishStatus !== 'draft', tags: tagList(input.overrides.tags, 4) } },
      });
      return { externalId: String(data.id), url: data.url };
    },
    async findRecent(a, input, since) {
      const list = await get(a.accessToken, '/articles/me/all?per_page=10');
      const hit = list.find((x: any) => x.title === String(input.overrides.title) && new Date(x.published_at ?? x.created_at) >= since);
      return hit && { externalId: String(hit.id), url: hit.url };
    },
    async fetchInsights(a, ids) {
      const out: Record<string, Metrics> = {};
      for (const x of await get(a.accessToken, '/articles/me/all?per_page=100')) {
        if (ids.includes(String(x.id))) out[String(x.id)] = { views: x.page_views_count, likes: x.public_reactions_count, comments: x.comments_count };
      }
      return out;
    },
    async preflight(a) { await get(a.accessToken, '/users/me'); return [{ id: 'token', label: 'DEV accepts the API key', ok: true }]; },
  };
}

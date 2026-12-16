// Discord, Slack, WordPress, Lemmy, Hashnode, feeds and channel sets. Platforms are faked; no real account is used.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discord, hashnode, lemmy, slack, wordpress } from '../src/modules/adapters/community.ts';
import type { AccountRef, AdapterEnv, PublishInput } from '../src/modules/adapters/types.ts';
import { checkFeed, parseFeed } from '../src/modules/feeds.ts';
import { startTestApp, type TestApp } from './helpers.ts';

type Sent = { url: string; method: string; body: any; headers: Headers };
function fake(answers: unknown[]) {
  const sent: Sent[] = [];
  const env = {
    fetch: (async (url: any, init: any) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
      sent.push({ url: String(url), method: init?.method, body, headers: new Headers(init?.headers) });
      return new Response(JSON.stringify(answers.shift() ?? {}), { status: 200 });
    }) as typeof fetch,
    now: () => new Date(), sleep: async () => {}, env: {},
  } as AdapterEnv;
  return { env, sent };
}
const account = (accessToken: string, meta: Record<string, unknown> = {}) => ({ accessToken, externalId: 'ext', meta }) as unknown as AccountRef;
const input = (text: string, overrides: Record<string, unknown> = {}) => ({ text, media: [], overrides }) as unknown as PublishInput;
const open = async () => {};

describe('community platforms', () => {
  it('Discord: accepts only its own webhooks and never pings', async () => {
    const hook = 'https://discord.com/api/webhooks/123/abc-DEF';
    const { env, sent } = fake([{ id: '123', name: 'news' }, { id: 'm1' }]);
    await expect(discord(env).connect!({ webhookUrl: 'https://evil.example/api/webhooks/1/a' })).rejects.toThrow(/Discord webhook/);
    expect((await discord(env).connect!({ webhookUrl: hook }))[0]!.displayName).toBe('news');
    expect(await discord(env).publish(account(hook), input('hi @everyone'))).toEqual({ externalId: 'm1' });
    expect(sent[1]!.url).toBe(`${hook}?wait=true`);
    expect(sent[1]!.body.allowed_mentions).toEqual({ parse: [] });
  });
  it('Slack: escapes mention syntax', async () => {
    const { env, sent } = fake([{}]);
    await slack(env).publish(account('https://hooks.slack.com/services/T1/B1/x'), input('<!channel> a & b'));
    expect(sent[0]!.body.text).toBe('&lt;!channel&gt; a &amp; b');
  });
  it('WordPress: signs in with an application password and publishes', async () => {
    const { env, sent } = fake([{ id: 7, name: 'Ann' }, { id: 42, link: 'https://blog.example/p' }]);
    const wp = wordpress(env, open);
    const [a] = await wp.connect!({ site: 'blog.example/wp', username: 'ann', appPassword: 'pw' });
    expect(a!.externalId).toBe('7@blog.example');
    const out = await wp.publish(account(a!.accessToken, a!.meta!), input('one\n\n<b>two', { title: 'T' }));
    expect(out).toEqual({ externalId: '42', url: 'https://blog.example/p' });
    expect(sent[1]!.url).toBe('https://blog.example/wp-json/wp/v2/posts');
    expect(sent[1]!.body.content).toBe('<p>one</p>\n<p>&lt;b></p>'.replace('&lt;b>', '&lt;b>two'));
    expect(sent[1]!.headers.get('authorization')).toBe(`Basic ${Buffer.from('ann:pw').toString('base64')}`);
  });
  it('Lemmy: finds the community, then posts', async () => {
    const { env, sent } = fake([{ community_view: { community: { id: 5 } } }, { post_view: { post: { id: 9, ap_id: 'https://l.example/post/9' } } }]);
    const out = await lemmy(env, open).publish(account('jwt', { instance: 'https://l.example' }), input('body', { community: '!news', title: 'T' }));
    expect(out.externalId).toBe('9');
    expect(sent[0]!.url).toBe('https://l.example/api/v3/community?name=news');
    expect(sent[1]!.body).toEqual({ name: 'T', body: 'body', community_id: 5 });
  });
  it('Hashnode: reports errors returned with status 200', async () => {
    const { env } = fake([{ errors: [{ message: 'bad token' }] }]);
    await expect(hashnode(env).publish(account('t'), input('x', { title: 'T' }))).rejects.toThrow('bad token');
  });
});

const rss = (ids: number[]) => `<?xml version="1.0"?><rss><channel>${ids.map(i => `<item><title><![CDATA[Story ${i} & co]]></title><link>https://blog.example/${i}</link><guid>g${i}</guid></item>`).join('')}</channel></rss>`;

describe('feeds and sets', () => {
  let t: TestApp;
  let items = [1];
  const real = globalThis.fetch;
  beforeAll(async () => {
    t = await startTestApp({}, { fetch: (async (url: any, init?: any) => (String(url).startsWith('https://example.com/') ? new Response(rss(items)) : real(url, init))) as typeof fetch });
  });
  afterAll(async () => { await t.close(); });

  it('reads RSS and Atom', () => {
    expect(parseFeed(rss([1]))[0]).toMatchObject({ title: 'Story 1 & co', link: 'https://blog.example/1' });
    const atom = '<feed><entry><title>A</title><link rel="self" href="https://x.example/self"/><link rel="alternate" href="https://x.example/a"/><id>1</id></entry></feed>';
    expect(parseFeed(atom)[0]!.link).toBe('https://x.example/a');
    expect(parseFeed('<html></html>')).toEqual([]);
  });

  it('posts only new items, once, and at most three per check', async () => {
    const u = await t.signUp();
    const [a] = await u.post('/api/v1/accounts/sandbox', { label: 'feed' });
    const feed = await u.post('/api/v1/feeds', { url: 'https://example.com/feed.xml', accountIds: [a.id], mode: 'publish' });
    const posts = async () => { const r = await u.get('/api/v1/posts'); return (Array.isArray(r) ? r : r.items) as { segments: { text: string }[]; status: string }[]; };
    await checkFeed(t.services.ctx, feed.id);
    expect(await posts()).toHaveLength(0);
    items = [6, 5, 4, 3, 2, 1];
    await checkFeed(t.services.ctx, feed.id);
    await checkFeed(t.services.ctx, feed.id);
    await t.run();
    const made = await posts();
    expect(made).toHaveLength(3);
    expect(made.map(p => p.status)).toEqual(['published', 'published', 'published']);
    expect(made.map(p => p.segments[0]!.text).join()).toContain('Story 4 & co\n\nhttps://blog.example/4');
    expect((await u.get('/api/v1/feeds'))[0].lastError).toBeNull();
  });

  it('saves a set with only this workspace\'s accounts', async () => {
    const u = await t.signUp();
    const other = await t.signUp();
    const [mine] = await u.post('/api/v1/accounts/sandbox', { label: 'mine' });
    const [theirs] = await other.post('/api/v1/accounts/sandbox', { label: 'theirs' });
    await u.post('/api/v1/sets', { name: 'Launch', accountIds: [mine.id, theirs.id] });
    expect((await u.get('/api/v1/sets'))[0].accountIds).toEqual([mine.id]);
    expect(await other.get('/api/v1/sets')).toEqual([]);
  });
});

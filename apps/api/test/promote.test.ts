// Links that count clicks, and answers to a word in a comment. Networks are faked; no real account is used.
import { describe, expect, it } from 'vitest';
import { asksFor, hasAdLabel } from '@pulsegrid/shared';
import { ingest } from '../src/modules/inbox.ts';
import { facebook, instagram } from '../src/modules/adapters/meta.ts';
import type { AdapterEnv, InboxItem } from '../src/modules/adapters/types.ts';
import { startTestApp } from './helpers.ts';

const PERSON = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140';

describe('links', () => {
  it('counts people, not robots, and stops when deleted', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    const { id, short } = await u.post('/api/v1/links', { title: 'Tool', url: 'tool.example/?via=me', isAd: true });
    const visit = (method: string, agent: string) => fetch(short, { method, redirect: 'manual', headers: { 'user-agent': agent } });
    const first = await visit('GET', PERSON);
    expect([first.status, first.headers.get('location')]).toEqual([302, 'https://tool.example/?via=me']);
    await visit('GET', PERSON);
    await visit('HEAD', PERSON);
    await visit('GET', 'facebookexternalhit/1.1');
    expect((await u.get('/api/v1/links'))[0]).toMatchObject({ title: 'Tool', clicks: 2, clicksThisWeek: 2, isAd: true });
    for (const url of ['javascript:alert(1)', 'data:text/html,x', '']) expect((await u.request('POST', '/api/v1/links', { title: 'x', url })).status).toBe(400);
    const other = await app.signUp();
    expect((await other.request('DELETE', `/api/v1/links/${id}`)).status).toBe(404);
    await u.del(`/api/v1/links/${id}`);
    expect((await visit('GET', PERSON)).headers.get('location')).toBe('/');
  });

  it('asks for an ad label where a link earns money', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    const { short } = await u.post('/api/v1/links', { title: 'Tool', url: 'https://tool.example', isAd: true });
    const [account] = await u.post('/api/v1/accounts/sandbox', { label: 'Shop' });
    const warnings = async (text: string) => (await u.post('/api/v1/posts/validate', { text, targets: [{ accountId: account.id }] })).flatMap((t: any) => t.warnings).join();
    expect(await warnings(`Look ${short}`)).toContain('#ad');
    expect(await warnings(`#ad Look ${short}`)).not.toContain('#ad');
    expect((await u.request('POST', '/api/v1/keyword-replies', { word: 'AI', text: `Here: ${short}` })).status).toBe(400);
    expect((await u.request('POST', '/api/v1/keyword-replies', { word: 'two words', text: 'x' })).status).toBe(400);
    expect(hasAdLabel('#adventure')).toBe(false);
    expect(hasAdLabel('Lovely #AD')).toBe(true);
  });
});

describe('keyword replies', () => {
  it('knows a request from a conversation', () => {
    expect(['AI', 'ai please!', '“Ai”'].every(c => asksFor('AI', c))).toBe(true);
    expect(['I said so', 'I think that AI is going to change how all of us work', ''].some(c => asksFor('AI', c))).toBe(false);
    expect(asksFor('गाइड', 'गाइड भेजो')).toBe(true);
  });

  it('answers each person once a day, never itself, old comments or people from before', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    const [connected] = await u.post('/api/v1/accounts/sandbox', { label: 'Shop' });
    const { ctx, adapters } = app.services;
    const account = await ctx.db.one('select * from social_accounts where id = $1', [connected.id]);
    let n = 0;
    const say = (author: string, body: string, at = app.now()): InboxItem => { n++; return { threadId: `t${n}`, messageId: `m${n}`, type: 'comment', author, body, at }; };
    const early = say('early', 'AI');
    app.advance(1000);
    await u.post('/api/v1/keyword-replies', { word: 'AI', text: 'Here is the guide', accountIds: [connected.id] });
    app.advance(1000);
    await ingest(ctx, adapters, account, [early, say('ann', 'AI'), say('@Ann', 'ai pls'), say('Shop', 'AI'), say('ben', 'I said hello'), say('cy', 'ai!')]);
    await app.run();
    expect((await u.get('/api/v1/keyword-replies')).items[0]).toMatchObject({ word: 'AI', total: 2, sent: 2, failed: 0 });
    const closed = (await u.get('/api/v1/inbox?status=closed')).items;
    expect(closed).toHaveLength(2);
    expect(closed[0].labels).toContain('auto-reply');
    app.advance(25 * 3600_000);
    await ingest(ctx, adapters, account, [say('ann', 'AI')]);
    await app.run();
    expect((await u.get('/api/v1/keyword-replies')).items[0].sent).toBe(3);
  });

  it('sends a private message where the network allows it, then a short public answer', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    const [connected] = await u.post('/api/v1/accounts/sandbox', { label: 'Shop' });
    const { ctx, adapters } = app.services;
    const account = await ctx.db.one('select * from social_accounts where id = $1', [connected.id]);
    const sent: string[] = [];
    adapters.sandbox.privateReply = async (_a, commentId, body) => { sent.push(`private ${commentId}: ${body}`); return { externalId: 'dm1' }; };
    adapters.sandbox.reply = async (_a, _t, body) => { sent.push(`public: ${body}`); return { externalId: 'p1' }; };
    await u.post('/api/v1/keyword-replies', { word: 'menu', text: 'Our menu', publicText: 'Sent!' });
    app.advance(1000);
    await ingest(ctx, adapters, account, [{ threadId: 't', messageId: 'c1', type: 'comment', author: 'ann', body: 'Menu', at: app.now() }]);
    await app.run();
    expect(sent).toEqual(['private c1: Our menu', 'public: Sent!']);
    expect((await u.get('/api/v1/keyword-replies')).privateOn).toEqual(['sandbox']);
  });

  it('Meta: off until switched on, then uses the documented call', async () => {
    const calls: { url: string; body: URLSearchParams }[] = [];
    const env = (extra: Record<string, string>) => ({
      fetch: (async (url: any, init: any) => { calls.push({ url: String(url), body: new URLSearchParams(String(init.body)) }); return new Response('{"message_id":"dm9"}', { status: 200 }); }) as typeof fetch,
      now: () => new Date(), sleep: async () => {}, env: { META_APP_ID: '1', META_APP_SECRET: 's', ...extra },
    }) as unknown as AdapterEnv;
    const auth = { state: 's', redirectUri: 'https://x.example/cb', codeChallenge: 'c' };
    for (const make of [facebook, instagram]) {
      expect(make(env({})).privateReply).toBeUndefined();
      expect(make(env({})).authUrl!(auth)).not.toContain('pages_messaging');
      const on = make(env({ META_PRIVATE_REPLIES: 'true' }));
      expect(on.authUrl!(auth)).toContain('pages_messaging');
      expect(await on.privateReply!({ accessToken: 't' } as any, 'c7', 'Hi')).toEqual({ externalId: 'dm9' });
      expect(calls.at(-1)!.url).toMatch(/graph\.facebook\.com\/v[\d.]+\/me\/messages$/);
      expect(JSON.parse(calls.at(-1)!.body.get('recipient')!)).toEqual({ comment_id: 'c7' });
      expect(JSON.parse(calls.at(-1)!.body.get('message')!)).toEqual({ text: 'Hi' });
    }
  });
});

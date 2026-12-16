// The nine added networks, automations, outside tools and period analytics. Services are faked.
import { schnorr } from '@noble/curves/secp256k1.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORMS } from '@pulsegrid/shared';
import { dribbble, farcaster, kick, listmonk, moltbook, nostr, nostrEvent, twitch, vk, whop } from '../src/modules/adapters/networks.ts';
import type { AccountRef, AdapterEnv, PublishInput } from '../src/modules/adapters/types.ts';
import { automationHandler } from '../src/modules/automations.ts';
import { createAdapters } from '../src/modules/adapters/index.ts';
import { startTestApp, type TestApp } from './helpers.ts';

type Sent = { url: string; method: string; body: any; headers: Headers };
function fake(answers: unknown[], env: Record<string, string> = {}, responseHeaders: Record<string, string> = {}) {
  const sent: Sent[] = [];
  return {
    sent,
    env: {
      fetch: (async (url: any, init: any) => {
        const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
        sent.push({ url: String(url), method: init?.method, body, headers: new Headers(init?.headers) });
        return new Response(JSON.stringify(answers.shift() ?? {}), { status: 200, headers: responseHeaders });
      }) as typeof fetch,
      now: () => new Date('2026-12-16T00:00:00Z'), sleep: async () => {}, env,
    } as AdapterEnv,
  };
}
const account = (meta: Record<string, unknown> = {}, accessToken = 'tok', externalId = '42') => ({ accessToken, externalId, meta }) as unknown as AccountRef;
const input = (text: string, overrides: Record<string, unknown> = {}) => ({ text, media: [], overrides, idempotencyKey: 'k1' }) as unknown as PublishInput;
const open = async () => {};

describe('added networks', () => {
  it('VK: posts to a wall and reports errors sent with status 200', async () => {
    const { env, sent } = fake([{ response: { post_id: 7 } }, { error: { error_code: 5, error_msg: 'bad token' } }]);
    expect((await vk(env).publish(account({ ownerId: '-9' }), input('hi'))).url).toBe('https://vk.com/wall-9_7');
    expect(sent[0]!.body).toMatchObject({ owner_id: '-9', message: 'hi', from_group: '1' });
    await expect(vk(env).publish(account({ ownerId: '1' }), input('x'))).rejects.toMatchObject({ kind: 'auth' });
  });
  it('Listmonk: only sends the email when asked', async () => {
    const { env, sent } = fake([{ data: { id: 3 } }, { data: { id: 4 } }, {}]);
    const a = account({ site: 'https://m.example', listId: 2 });
    await listmonk(env, open).publish(a, input('news', { title: 'S' }));
    expect(sent).toHaveLength(1);
    await listmonk(env, open).publish(a, input('news', { title: 'S', publishStatus: 'send' }));
    expect(sent[2]!.url).toBe('https://m.example/api/campaigns/4/status');
    expect(sent[2]!.body).toEqual({ status: 'running' });
  });
  it('Moltbook, Whop and Farcaster send the documented fields', async () => {
    const m = fake([{ id: 'p1' }]);
    await moltbook(m.env).publish(account(), input('body', { community: 'general', title: 'T' }));
    expect(m.sent[0]!.body).toEqual({ submolt: 'general', title: 'T', content: 'body' });
    const w = fake([{ id: 'post_1' }]);
    expect((await whop(w.env).publish(account({}, 'tok', 'exp_1'), input('body'))).externalId).toBe('post_1');
    expect(w.sent[0]!.body).toEqual({ experience_id: 'exp_1', content: 'body' });
    const f = fake([{ cast: { hash: '0xabc' } }]);
    await farcaster(f.env).publish(account({ signerUuid: 's' }), input('cast'));
    expect(f.sent[0]!.headers.get('x-api-key')).toBe('tok');
    expect(f.sent[0]!.body).toMatchObject({ signer_uuid: 's', text: 'cast' });
  });
  it('Nostr: signs events that verify, and needs one relay to accept', async () => {
    const secret = Buffer.alloc(32, 7);
    const e = nostrEvent(secret, 1, 'hello', [], 1_800_000_000);
    expect(schnorr.verify(Buffer.from(e.sig, 'hex'), Buffer.from(e.id, 'hex'), Buffer.from(e.pubkey, 'hex'))).toBe(true);
    const relay = (url: string) => {
      const on: Record<string, (x?: any) => void> = {};
      queueMicrotask(() => (url.includes('down') ? on.error!() : on.open!()));
      return {
        addEventListener: (name: string, fn: any) => { on[name] = fn; },
        send: (raw: string) => queueMicrotask(() => on.message!({ data: JSON.stringify(['OK', JSON.parse(raw)[1].id, true, '']) })),
        close: () => {},
      } as any;
    };
    const adapter = nostr(fake([]).env, open, relay);
    await expect(adapter.publish(account({ relays: ['wss://down.example', 'wss://up.example'] }, secret.toString('hex')), input('hi'))).resolves.toHaveProperty('externalId');
    await expect(adapter.publish(account({ relays: ['wss://down.example'] }, secret.toString('hex')), input('hi'))).rejects.toThrow(/No relay/);
    await expect(adapter.connect!({ privateKey: 'nonsense' })).rejects.toThrow(/private key/);
  });
  it('Kick and Twitch treat an unsent message as a failure', async () => {
    const k = fake([{ data: { is_sent: true, message_id: 'm1' } }, { data: { is_sent: false } }]);
    expect((await kick(k.env).publish(account(), input('gg'))).externalId).toBe('m1');
    await expect(kick(k.env).publish(account(), input('gg'))).rejects.toThrow(/did not send/);
    const t = fake([{ data: [{ is_sent: false, drop_reason: { message: 'Held by AutoMod' } }] }]);
    await expect(twitch(t.env).publish(account(), input('gg'))).rejects.toThrow('Held by AutoMod');
  });
  it('Dribbble: reads the new shot id from the Location header', async () => {
    const png = await (await import('sharp')).default({ create: { width: 100, height: 100, channels: 3, background: '#000' } }).png().toBuffer();
    const d = fake([{}], {}, { location: 'https://api.dribbble.com/v2/shots/471756' });
    const out = await dribbble(d.env).publish(account(), { ...input('d', { title: 'T' }), media: [{ read: async () => png }] } as unknown as PublishInput);
    expect(out.externalId).toBe('471756');
  });
  it('lists Skool and MeWe as assisted', () => {
    expect([PLATFORMS.skool.publish, PLATFORMS.mewe.publish]).toEqual(['assisted', 'assisted']);
  });
});

describe('automations, tools and analytics', () => {
  let t: TestApp;
  const real = globalThis.fetch;
  beforeAll(async () => {
    t = await startTestApp({}, { fetch: (async (url: any, init?: any) => (String(url) === 'https://api.dub.co/links'
      ? new Response(JSON.stringify({ shortLink: `https://dub.sh/${JSON.parse(init.body).url.length}` }))
      : real(url, init))) as typeof fetch });
  });
  afterAll(async () => { await t.close(); });

  async function published() {
    const u = await t.signUp();
    const [a] = await u.post('/api/v1/accounts/sandbox', { label: `a-${u.userId}` });
    const [b] = await u.post('/api/v1/accounts/sandbox', { label: `b-${u.userId}` });
    const post = await u.post('/api/v1/posts', { text: 'launch', targets: [{ accountId: a.id }] });
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    return { u, a, b, post };
  }

  it('acts once when a post reaches the threshold, without chaining', async () => {
    const { u, a, b, post } = await published();
    await u.post('/api/v1/automations', { name: 'thanks', metric: 'likes', threshold: 1, action: 'comment', text: 'Thank you' });
    await u.post('/api/v1/automations', { name: 'share', metric: 'likes', threshold: 1, action: 'crosspost', accountIds: [a.id], targetAccountIds: [b.id], mode: 'publish' });
    await u.post('/api/v1/automations', { name: 'never', metric: 'likes', threshold: 1_000_000, action: 'notify' });
    t.advance(3600_000 + 1000);
    await t.run();
    await t.run();
    const rules = await u.get('/api/v1/automations');
    expect(rules.map((r: any) => r.runs.map((x: any) => x.status))).toEqual([['done'], ['done'], []]);
    const targetId = (await u.get(`/api/v1/posts/${post.id}`)).targets[0].id;
    await automationHandler(t.services.ctx, createAdapters(t.services.ctx))({ payload: { targetId } } as any);
    expect((await u.get('/api/v1/automations'))[1].runs).toHaveLength(1);
  });

  it('shortens links with the saved key and never returns the key', async () => {
    const u = await t.signUp();
    await expect(u.post('/api/v1/tools/shorten', { text: 'see https://example.com/a' })).rejects.toThrow(/Connect Dub/);
    await u.put('/api/v1/tools/dub', { apiKey: 'test-key-123' });
    expect(JSON.stringify(await u.get('/api/v1/tools'))).not.toContain('test-key');
    const out = await u.post('/api/v1/tools/shorten', { text: 'see https://example.com/a. and https://example.com/a/long' });
    expect(out).toEqual({ text: 'see https://dub.sh/21. and https://dub.sh/26', shortened: 2 });
  });

  it('compares a period with the one before and breaks it down', async () => {
    const { u } = await published();
    t.advance(3600_000 + 1000);
    await t.run();
    const r = await u.get('/api/v1/analytics?days=7');
    expect(r.summary.posts).toBe(1);
    expect(r.previous.posts).toBe(0);
    expect(r.byContent[0]).toMatchObject({ key: 'text', posts: 1 });
    expect(r.byAccount).toHaveLength(1);
    expect(r.heatmap).toHaveLength(1);
  });
});

describe('paid services', () => {
  it('are hidden and refused unless switched on', async () => {
    for (const [env, shown] of [[{}, false], [{ SHOW_PAID_SERVICES: 'true' }, true]] as const) {
      const app = await startTestApp(env);
      const u = await app.signUp();
      const ids = (await u.get('/api/v1/platforms')).map((p: { id: string }) => p.id);
      expect([ids.includes('x'), ids.includes('hashnode'), ids.includes('mastodon')]).toEqual([shown, shown, true]);
      expect((await u.get('/api/v1/tools/available')).includes('heygen')).toBe(shown);
      if (!shown) await expect(u.put('/api/v1/tools/heygen', { apiKey: 'test-key-123' })).rejects.toThrow(/paid/);
      await app.close();
    }
  });
});

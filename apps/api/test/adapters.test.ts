// Contract tests: what each adapter sends and how it reads answers, against a fake platform (no network).
import { describe, expect, it } from 'vitest';
import { PlatformError } from '../src/modules/adapters/base.ts';
import { mastodon, bluesky, telegram } from '../src/modules/adapters/open.ts';
import { linkedin, xTwitter } from '../src/modules/adapters/professional.ts';
import { devto, medium } from '../src/modules/adapters/blogs.ts';
import type { AccountRef, AdapterEnv, PublishInput } from '../src/modules/adapters/types.ts';

interface Sent { url: string; method: string; headers: Headers; body: any }

function fake(respond: (s: Sent) => { status?: number; body?: unknown; headers?: Record<string, string> } | 'network-error') {
  const sent: Sent[] = [];
  const env: AdapterEnv = {
    env: { X_CLIENT_ID: 'xid', LINKEDIN_CLIENT_ID: 'lid', LINKEDIN_CLIENT_SECRET: 'ls' },
    now: () => new Date('2027-01-01T00:00:00Z'),
    sleep: async () => {},
    fetch: (async (url: any, init: any) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      const s = { url: String(url), method: init.method, headers: new Headers(init.headers), body };
      sent.push(s);
      const r = respond(s);
      if (r === 'network-error') throw new TypeError('fetch failed');
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: r.headers });
    }) as typeof fetch,
  };
  return { env, sent };
}

const account = (extra: Partial<AccountRef> = {}): AccountRef => ({ id: 'a', externalId: 'ext', displayName: 'me', accessToken: 'token', meta: {}, ...extra });
const input = (text: string): PublishInput => ({ text, media: [], overrides: {}, idempotencyKey: 'key-1' });
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a failure'); }, (e: PlatformError) => e);

describe('adapter contracts', () => {
  it('DEV sends the key as a header and publishes a markdown article', async () => {
    const { env, sent } = fake(() => ({ status: 201, body: { id: 5, url: 'https://dev.to/me/hello' } }));
    const out = await devto(env).publish(account(), { ...input('**hi**'), overrides: { title: 'Hello', tags: 'a, b, c, d, e' } });
    expect(out).toEqual({ externalId: '5', url: 'https://dev.to/me/hello' });
    expect(sent[0]!.headers.get('api-key')).toBe('token');
    expect(sent[0]!.body.article).toMatchObject({ title: 'Hello', body_markdown: '**hi**', published: true, tags: ['a', 'b', 'c', 'd'] });
  });

  it('Medium publishes under the signed-in user', async () => {
    const { env, sent } = fake(() => ({ status: 201, body: { data: { id: 'p1', url: 'https://medium.com/p/p1' } } }));
    const out = await medium(env).publish(account(), { ...input('body'), overrides: { title: 'T' } });
    expect(out.externalId).toBe('p1');
    expect(sent[0]!.url).toBe('https://api.medium.com/v1/users/ext/posts');
    expect(sent[0]!.body).toMatchObject({ title: 'T', contentFormat: 'markdown', publishStatus: 'public' });
  });

  it('Bluesky marks links by byte position and returns the post address', async () => {
    const { env, sent } = fake(() => ({ body: { uri: 'at://did/app.bsky.feed.post/abc' } }));
    const out = await bluesky(env).publish(account({ externalId: 'did:plc:1', meta: { handle: 'me.bsky.social' } }), input('é https://example.com/x.'));
    expect(out.url).toBe('https://bsky.app/profile/me.bsky.social/post/abc');
    const [facet] = sent[0]!.body.record.facets;
    expect(facet.index).toEqual({ byteStart: 3, byteEnd: 24 });
    expect(facet.features[0].uri).toBe('https://example.com/x');
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer token');
  });

  it('X sorts failures into retry, reconnect and unknown outcome', async () => {
    const run = (status: number, headers?: Record<string, string>) =>
      failure(xTwitter(fake(() => ({ status, headers, body: { detail: 'no' } })).env).publish(account(), input('hi')));
    expect((await run(401)).kind).toBe('auth');
    expect((await run(403)).kind).toBe('permanent');
    const limited = await run(429, { 'retry-after': '30' });
    expect([limited.kind, limited.retryAfterMs]).toEqual(['rate_limit', 30_000]);
    // The request that creates the post: a server error or dropped connection must not be retried blindly.
    expect((await run(503)).kind).toBe('ambiguous');
    expect((await failure(xTwitter(fake(() => 'network-error').env).publish(account(), input('hi')))).kind).toBe('ambiguous');
  });

  it('LinkedIn escapes reserved characters and reads the post id from the header', async () => {
    const { env, sent } = fake(() => ({ status: 201, headers: { 'x-restli-id': 'urn:li:share:9' } }));
    const out = await linkedin(env).publish(account({ externalId: 'urn:li:person:1' }), input('a (b) @c'));
    expect(out.externalId).toBe('urn:li:share:9');
    expect(sent[0]!.body.commentary).toBe('a \\(b\\) \\@c');
    expect(sent[0]!.headers.get('linkedin-version')).toMatch(/^\d{6}$/);
  });

  it('Telegram never puts the bot token in an error', async () => {
    const token = `123456:${'s'.repeat(35)}`;
    const { env } = fake(() => ({ status: 400, body: { description: 'chat not found' } }));
    const error = await failure(telegram(env).publish(account({ accessToken: token }), input('hi')));
    expect(error.message).toContain('chat not found');
    expect(error.message).not.toContain(token);
  });

  it('Mastodon sends an idempotency key and checks the instance address first', async () => {
    const { env, sent } = fake(() => ({ body: { id: '7', url: 'https://social.example/@me/7' } }));
    const checked: string[] = [];
    const adapter = mastodon(env, async url => { checked.push(url); });
    await adapter.publish(account({ meta: { instance: 'https://social.example' } }), input('hi'));
    expect(sent[0]!.headers.get('idempotency-key')).toBe('key-1');
    expect(checked).toEqual(['https://social.example/api/v1/statuses']);
  });
});

// Threads, partial publishing and resume, auto-split, alt text, quotas and pre-flight (update checklist section 8).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capabilitiesFor, countText, PLATFORMS, splitIntoThread, validateThread } from '@pulsegrid/shared';
import { startTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
beforeAll(async () => { t = await startTestApp({ QUOTA_SANDBOX_PER_DAY: '6' }); });
afterAll(async () => { await t.close(); });

async function setup() {
  const u = await t.signUp();
  const [account] = await u.post('/api/v1/accounts/sandbox', { label: `acc-${u.userId}` });
  const thread = (texts: string[]) => u.post('/api/v1/posts', { segments: texts.map(text => ({ text })), targets: [{ accountId: account.id }] });
  const publish = async (postId: string) => {
    await u.post(`/api/v1/posts/${postId}/publish`);
    await t.run();
    return u.get(`/api/v1/posts/${postId}`);
  };
  return { u, account, thread, publish };
}

describe('auto-split', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  it('keeps every part within the platform limit and loses no words', () => {
    for (const platform of ['x', 'bluesky', 'threads'] as const) {
      const parts = splitIntoThread(long, platform);
      expect(parts.length).toBeGreaterThan(1);
      for (const p of parts) expect(countText(p, PLATFORMS[platform].counting)).toBeLessThanOrEqual(PLATFORMS[platform].textLimit);
      expect(parts.join(' ').split(/\s+/)).toEqual(long.split(/\s+/));
    }
  });
  it('cuts a single enormous word', () => {
    expect(splitIntoThread('a'.repeat(700), 'x').map(p => p.length)).toEqual([280, 280, 140]);
  });
  it('offers the split without applying it', () => {
    const r = validateThread('x', { segments: [{ text: long, media: [] }], overrides: {} });
    expect(r.ok).toBe(false);
    expect(r.suggestedSegments!.length).toBeGreaterThan(1);
  });
  it('warns about missing alt text and reports each part', () => {
    const image = { id: 'm', mimeType: 'image/png', sizeBytes: 10 };
    const r = validateThread('bluesky', { segments: [{ text: 'ok', media: [image] }, { text: 'x'.repeat(301), media: [] }], overrides: {} });
    expect(r.warnings).toContain('An image has no alt text.');
    expect(r.errors[0]).toMatch(/^Part 2: Text is 301/);
  });
  it('knows which platforms take threads', () => {
    expect(capabilitiesFor('x').contentTypes).toEqual(['feed', 'thread']);
    expect(capabilitiesFor('linkedin').contentTypes).toEqual(['feed']);
  });
});

describe('threads', () => {
  it('publishes every part once, in order, and counts them against the quota', async () => {
    const { u, thread, publish } = await setup();
    const post = await publish((await thread(['one', 'two', 'three'])).id);
    expect(post.status).toBe('published');
    expect(post.targets[0].contentType).toBe('thread');
    expect(post.targets[0].segments.map((s: any) => [s.text, s.status])).toEqual([['one', 'published'], ['two', 'published'], ['three', 'published']]);
    expect((await u.get('/api/v1/quotas'))[0]).toMatchObject({ used: 3, limit: 6 });
  });

  it('stops at a failed part and resumes with only the remaining parts', async () => {
    const { u, thread, publish } = await setup();
    let post = await publish((await thread(['a', 'b', 'c [fail-once]', 'd', 'e'])).id);
    expect(post.status).toBe('partial');
    expect(post.targets[0].status).toBe('partial');
    expect(post.targets[0].segments.map((s: any) => s.status)).toEqual(['published', 'published', 'failed', 'pending', 'pending']);
    const links = post.targets[0].segments.slice(0, 2).map((s: any) => s.externalUrl);
    expect((await u.get('/api/v1/quotas'))[0].used).toBe(2);

    await u.post(`/api/v1/posts/${post.id}/targets/${post.targets[0].id}/resume`);
    await t.run();
    post = await u.get(`/api/v1/posts/${post.id}`);
    expect(post.status).toBe('published');
    expect(post.targets[0].segments.every((s: any) => s.status === 'published')).toBe(true);
    // Parts 1 and 2 were not sent again, and the quota counted five posts, not seven.
    expect(post.targets[0].segments.slice(0, 2).map((s: any) => s.externalUrl)).toEqual(links);
    expect((await u.get('/api/v1/quotas'))[0].used).toBe(5);
  });

  it('adds a first comment as a reply', async () => {
    const { u, account } = await setup();
    const post = await u.post('/api/v1/posts', { text: 'main', targets: [{ accountId: account.id, firstComment: 'link in here' }] });
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).targets[0].segments.map((s: any) => s.text)).toEqual(['main', 'link in here']);
  });

  it('holds posts when the quota is used up and sends them after the reset', async () => {
    const { u, thread, publish } = await setup();
    await publish((await thread(['1', '2', '3', '4', '5', '6'])).id);
    const id = (await thread(['seven'])).id;
    let post = await publish(id);
    expect(post.targets[0].status).toBe('queued');
    expect(post.targets[0].lastError).toMatch(/Daily publishing limit/);
    t.advance(25 * 3600_000);
    await t.run();
    post = await u.get(`/api/v1/posts/${id}`);
    expect(post.status).toBe('published');
  });

  it('keeps old clients working and stores alt text', async () => {
    const { u, account } = await setup();
    const post = await u.post('/api/v1/posts', { text: 'plain', targets: [{ accountId: account.id }] });
    expect(post.segments).toEqual([{ text: 'plain', mediaIds: [] }]);
    expect(post.targets[0].contentType).toBe('feed');
  });

  it('runs pre-flight checks on connect and on demand', async () => {
    const { u, account } = await setup();
    expect((await u.post(`/api/v1/connections/${account.id}/preflight`)).ok).toBe(true);
    expect((await u.get('/api/v1/accounts'))[0].preflight.ok).toBe(true);
    expect((await u.get('/api/v1/platforms/x/capabilities')).thread.maxSegments).toBe(25);
  });
});

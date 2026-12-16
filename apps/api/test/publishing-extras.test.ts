// Comments, polls, stories, native scheduling, edit/delete on the platform, and cropping.
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateThread } from '@pulsegrid/shared';
import { actionsFor } from '../src/modules/adapters/actions.ts';
import type { AccountRef, AdapterEnv } from '../src/modules/adapters/types.ts';
import { crop, createStorage, upload } from '../src/modules/media.ts';
import { sweep } from '../src/modules/publisher.ts';
import { startTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
beforeAll(async () => { t = await startTestApp(); });
afterAll(async () => { await t.close(); });

async function setup() {
  const u = await t.signUp();
  const [account] = await u.post('/api/v1/accounts/sandbox', { label: `x-${u.userId}` });
  const create = (body: Record<string, unknown>, target: Record<string, unknown> = {}) => u.post('/api/v1/posts', { text: 'hello', targets: [{ accountId: account.id, ...target }], ...body });
  const publish = async (postId: string, at?: Date) => {
    await u.post(`/api/v1/posts/${postId}/publish`, at ? { at: at.toISOString() } : {});
    await t.run();
    return u.get(`/api/v1/posts/${postId}`);
  };
  return { u, account, create, publish };
}

const check = (platform: Parameters<typeof validateThread>[0], extra: Partial<Parameters<typeof validateThread>[1]>, media: { mimeType: string }[] = []) =>
  validateThread(platform, { segments: [{ text: 'question', media: media.map(m => ({ id: 'm', sizeBytes: 1, ...m })) }], overrides: {}, ...extra }).errors.join(' ');

describe('rules', () => {
  const poll = { options: ['yes', 'no'], durationMinutes: 1440 };
  it('checks polls per platform', () => {
    expect(check('x', { overrides: { poll } })).toBe('');
    expect(check('bluesky', { overrides: { poll } })).toMatch(/does not take polls/);
    expect(check('x', { overrides: { poll: { ...poll, options: ['same', 'same'] } } })).toMatch(/must differ/);
    expect(check('x', { overrides: { poll } }, [{ mimeType: 'image/png' }])).toMatch(/cannot have images/);
  });
  it('checks stories, reels and platform scheduling', () => {
    expect(check('instagram', { contentType: 'story' }, [{ mimeType: 'image/png' }])).toBe('');
    expect(check('instagram', { contentType: 'reel' }, [{ mimeType: 'image/png' }])).toMatch(/must be a video/);
    expect(check('x', { contentType: 'story' })).toMatch(/no story posts/);
    expect(check('x', { scheduleMode: 'platform' })).toMatch(/cannot schedule/);
    expect(check('youtube', { contentType: 'short', overrides: { title: 't' } }, [{ mimeType: 'video/mp4' }])).toBe('');
  });
});

describe('published posts', () => {
  it('edits and deletes on the platform', async () => {
    const { u, create, publish } = await setup();
    let post = await publish((await create({ segments: [{ text: 'one' }, { text: 'two' }] })).id);
    const url = `/api/v1/posts/${post.id}/targets/${post.targets[0].id}/remote`;
    post = await u.put(url, { text: 'one, corrected' });
    expect(post.targets[0].status).toBe('edited');
    expect(post.targets[0].segments[0].text).toBe('one, corrected');
    expect(post.status).toBe('published');
    post = await u.del(url);
    expect(post.targets[0].status).toBe('deleted');
    expect(post.targets[0].segments.map((s: any) => s.status)).toEqual(['deleted', 'deleted']);
    expect(post.status).toBe('cancelled');
  });

  it('keeps the status and text when the platform refuses an edit', async () => {
    const { u, create, publish } = await setup();
    const post = await publish((await create({})).id);
    await expect(u.put(`/api/v1/posts/${post.id}/targets/${post.targets[0].id}/remote`, { text: '[fail]' })).rejects.toThrow();
    expect((await u.get(`/api/v1/posts/${post.id}`)).targets[0]).toMatchObject({ status: 'published' });
  });

  it('lets the platform hold a scheduled post, and refuses to cancel behind its back', async () => {
    const { u, create, publish } = await setup();
    const at = new Date(t.now().getTime() + 3600_000);
    let post = await publish((await create({}, { scheduleMode: 'platform' })).id, at);
    expect(post.targets[0].status).toBe('scheduled_on_platform');
    expect(post.status).toBe('scheduled');
    await expect(u.post(`/api/v1/posts/${post.id}/cancel`)).rejects.toThrow();
    t.advance(2 * 3600_000);
    await sweep(t.services.ctx);
    post = await u.get(`/api/v1/posts/${post.id}`);
    expect(post.status).toBe('published');
  });
});

describe('actions per platform', () => {
  it('LinkedIn comments on the post it is given', async () => {
    const sent: { url: string; body: any }[] = [];
    const env = {
      env: {}, now: () => new Date(), sleep: async () => {},
      fetch: (async (url: any, init: any) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response('{"id":"c1"}', { status: 201 }); }) as typeof fetch,
    } satisfies AdapterEnv;
    const account = { id: 'a', externalId: 'urn:li:person:1', displayName: 'me', accessToken: 'token', meta: {} } as AccountRef;
    const out = await actionsFor(env).linkedin!.comment!(account, 'urn:li:share:9', 'link inside');
    expect(out.externalId).toBe('c1');
    expect(sent[0]!.url).toBe('https://api.linkedin.com/rest/socialActions/urn%3Ali%3Ashare%3A9/comments');
    expect(sent[0]!.body).toEqual({ actor: 'urn:li:person:1', object: 'urn:li:share:9', message: { text: 'link inside' } });
  });
});

describe('cropping', () => {
  it('cuts to the ratio around the focal point', async () => {
    const u = await t.signUp();
    const storage = await createStorage(t.services.ctx);
    const actor = { type: 'user' as const, id: u.userId, userId: u.userId, workspaceId: u.workspaceId, role: 'owner' as const, scopes: [] };
    const png = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#336699' } }).png().toBuffer();
    const original = await upload(t.services.ctx, storage, actor, 'wide.png', png);
    const square = await crop(t.services.ctx, storage, actor, original.id, '1:1', 0.9, 0.5);
    expect([square.width, square.height]).toEqual([200, 200]);
    const tall = await crop(t.services.ctx, storage, actor, original.id, '9:16');
    expect([tall.width, tall.height]).toEqual([113, 200]);
  });
});

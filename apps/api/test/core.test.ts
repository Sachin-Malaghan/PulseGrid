// Sign-in, connections, publishing pipeline, approvals, media, inbox, analytics and tenant isolation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { startTestApp, type TestApp } from './helpers.ts';
import { totpCode } from '../src/modules/auth/service.ts';

let t: TestApp;
beforeAll(async () => { t = await startTestApp(); });
afterAll(async () => { await t.close(); });

async function setup() {
  const u = await t.signUp();
  const [account] = await u.post('/api/v1/accounts/sandbox', { label: `acc-${u.userId}` });
  const draft = (text: string, extra: object = {}) => u.post('/api/v1/posts', { text, targets: [{ accountId: account.id }], ...extra });
  return { u, account, draft };
}

describe('sign-in', () => {
  it('creates a workspace on first email sign-in and refuses a reused code', async () => {
    const u = await t.signUp('first@example.com');
    expect((await u.get('/api/v1/me')).role).toBe('owner');
    const again = await t.client().request('POST', '/auth/email/verify', { email: u.email, code: u.code });
    expect(again.status).toBe(401);
  });

  it('stops code guessing after five attempts', async () => {
    const c = t.client();
    await c.post('/auth/email/start', { email: 'guess@example.com' });
    const real = t.mails.at(-1)!.subject.slice(0, 6);
    const wrong = real === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await c.request('POST', '/auth/email/verify', { email: 'guess@example.com', code: wrong })).status).toBe(401);
    expect((await c.request('POST', '/auth/email/verify', { email: 'guess@example.com', code: real })).status).toBe(401);
  });

  it('asks for the second factor once TOTP is on', async () => {
    const u = await t.signUp('totp@example.com');
    t.advance(16 * 60_000);
    expect((await u.request('POST', '/auth/totp/begin', {})).status).toBe(403); // needs step-up
    expect((await u.request('POST', '/api/v1/api-keys', { name: 'k', scopes: ['read'] })).status).toBe(403);
    await u.post('/auth/email/start', { email: u.email });
    await u.post('/auth/step-up', { emailCode: t.mails.at(-1)!.subject.slice(0, 6) });
    const { secret } = await u.post('/auth/totp/begin');
    await u.post('/auth/totp/confirm', { code: totpCode(secret, t.now().getTime()) });
    const c = t.client();
    await c.post('/auth/email/start', { email: u.email });
    const first = await c.post('/auth/email/verify', { email: u.email, code: t.mails.at(-1)!.subject.slice(0, 6) });
    expect(first.needsSecondFactor).toBe(true);
    expect((await c.request('GET', '/api/v1/me')).status).toBe(401);
    await c.post('/auth/2fa', { code: totpCode(secret, t.now().getTime()) });
    expect((await c.get('/api/v1/me')).user.email).toBe(u.email);
  });

  it('refuses cross-site cookie writes', async () => {
    const u = await t.signUp();
    const r = await u.request('POST', '/api/v1/agents/kill-switch', {}, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });
});

describe('publishing', () => {
  it('publishes now and reports the link', async () => {
    const { u, draft } = await setup();
    const post = await draft('Hello world');
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    const after = await u.get(`/api/v1/posts/${post.id}`);
    expect(after.status).toBe('published');
    expect(after.targets[0].externalUrl).toContain('sandbox');
  });

  it('stores tokens encrypted', async () => {
    await setup();
    const rows = await t.services.ctx.db.many('select access_token_enc from social_accounts');
    for (const r of rows) expect(r.access_token_enc).toMatch(/^v1\./);
    expect(JSON.stringify(rows)).not.toContain('sandbox-token');
  });

  it('waits for the schedule time', async () => {
    const { u, draft } = await setup();
    const post = await draft('Later');
    await u.post(`/api/v1/posts/${post.id}/publish`, { at: new Date(t.now().getTime() + 3600_000).toISOString() });
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('scheduled');
    t.advance(3600_000);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('published');
  });

  it('recovers a lost job through the scheduler sweep', async () => {
    const { u, draft } = await setup();
    const post = await draft('Lost job');
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.services.ctx.db.query('delete from jobs');
    t.advance(120_000);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('published');
  });

  it('keeps targets independent: partial success, then manual retry', async () => {
    const { u, account } = await setup();
    const [second] = await u.post('/api/v1/accounts/sandbox', { label: `second-${u.userId}` });
    const post = await u.post('/api/v1/posts', { text: 'fine', targets: [{ accountId: account.id }, { accountId: second.id, text: 'broken [fail]' }] });
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    const after = await u.get(`/api/v1/posts/${post.id}`);
    expect(after.status).toBe('partial');
    const failed = after.targets.find((x: any) => x.status === 'failed');
    expect(failed.lastError).toContain('rejected');
    await u.post(`/api/v1/posts/${post.id}/targets/${failed.id}/retry`);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('partial');
  });

  it('retries a transient error', async () => {
    const { u, draft } = await setup();
    const post = await draft('try me [flaky]');
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).targets[0].status).toBe('queued');
    t.advance(10 * 60_000);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('published');
  });

  it('does not post twice after an ambiguous failure', async () => {
    const { u, draft } = await setup();
    const post = await draft('once only [ambiguous]');
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    t.advance(10 * 60_000);
    await t.run();
    const after = await u.get(`/api/v1/posts/${post.id}`);
    expect(after.status).toBe('published');
    expect(after.targets[0].attempts).toBe(1);
  });

  it('cancels and edits scheduled posts', async () => {
    const { u, account, draft } = await setup();
    const post = await draft('cancel me');
    const at = new Date(t.now().getTime() + 3600_000).toISOString();
    await u.post(`/api/v1/posts/${post.id}/publish`, { at });
    await u.post(`/api/v1/posts/${post.id}/cancel`);
    t.advance(2 * 3600_000);
    await t.run();
    expect((await u.get(`/api/v1/posts/${post.id}`)).status).toBe('cancelled');
    const edited = await u.request('PUT', `/api/v1/posts/${post.id}`, { text: 'new', targets: [{ accountId: account.id }] });
    expect(edited.data.status).toBe('draft');
  });

  it('honours Idempotency-Key', async () => {
    const { u, account } = await setup();
    const body = { text: 'same', targets: [{ accountId: account.id }] };
    const a = await u.post('/api/v1/posts', body, { 'idempotency-key': 'k-12345678' });
    const b = await u.post('/api/v1/posts', body, { 'idempotency-key': 'k-12345678' });
    expect(b.id).toBe(a.id);
    const c = await u.request('POST', '/api/v1/posts', { ...body, text: 'different' }, { 'idempotency-key': 'k-12345678' });
    expect(c.status).toBe(422);
  });

  it('validates per platform before publishing', async () => {
    const { u, draft } = await setup();
    const post = await draft('x'.repeat(501));
    const r = await u.request('POST', `/api/v1/posts/${post.id}/publish`, {});
    expect(r.status).toBe(400);
    expect(r.data.error.message).toContain('501/500');
  });

  it('turns assisted profiles into a reminder the person completes', async () => {
    const u = await t.signUp();
    const [profile] = await u.post('/api/v1/accounts/assisted', { label: 'Personal' });
    const post = await u.post('/api/v1/posts', { text: 'By hand', targets: [{ accountId: profile.id }] });
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    const waiting = await u.get(`/api/v1/posts/${post.id}`);
    expect(waiting.targets[0].status).toBe('action_required');
    const done = await u.post(`/api/v1/posts/${post.id}/targets/${waiting.targets[0].id}/posted`, { url: 'https://example.com/p/1' });
    expect(done.targets[0].status).toBe('published');
  });

  it('repeats evergreen posts', async () => {
    const { u, draft } = await setup();
    const post = await draft('evergreen', { repeatEveryDays: 2 });
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    t.advance(2 * 86400_000 + 60_000);
    await t.run();
    await t.run();
    const { items } = await u.get('/api/v1/posts');
    expect(items.filter((p: any) => p.text === 'evergreen' && p.status === 'published')).toHaveLength(2);
  });
});

describe('teams and isolation', () => {
  it('sends editor posts to an approver', async () => {
    const { u: owner, account } = await setup();
    const invite = async (role: string) => {
      const person = await t.signUp();
      await owner.post('/api/v1/invites', { email: person.email, role });
      const token = /token=([\w-]+)/.exec(t.mails.at(-1)!.text)![1];
      await person.post('/api/v1/invites/accept', { token });
      return person;
    };
    const editor = await invite('editor');
    const approver = await invite('approver');
    const as = { 'x-workspace-id': owner.workspaceId };
    const post = await editor.post('/api/v1/posts', { text: 'please review', targets: [{ accountId: account.id }] }, as);
    const out = await editor.post(`/api/v1/posts/${post.id}/publish`, {}, as);
    expect(out.approvalRequired).toBeTruthy();
    const [pending] = (await approver.request('GET', '/api/v1/approvals', undefined, as)).data;
    expect((await editor.request('POST', `/api/v1/approvals/${pending.id}`, { approve: true }, as)).status).toBe(403);
    await approver.post(`/api/v1/approvals/${pending.id}`, { approve: true }, as);
    await t.run();
    expect((await owner.get(`/api/v1/posts/${post.id}`)).status).toBe('published');
  });

  it('never shows one workspace another workspace data', async () => {
    const a = await setup();
    const b = await setup();
    const post = await a.draft('private');
    expect((await b.u.request('GET', `/api/v1/posts/${post.id}`)).status).toBe(404);
    expect((await b.u.request('POST', '/api/v1/posts', { text: 'x', targets: [{ accountId: a.account.id }] })).status).toBe(404);
    expect((await b.u.request('DELETE', `/api/v1/accounts/${a.account.id}`)).status).toBe(404);
    expect((await b.u.request('GET', '/api/v1/posts', undefined, { 'x-workspace-id': a.u.workspaceId })).status).toBe(403);
  });
});

describe('media', () => {
  it('uploads, strips into a thumbnail, serves by signed URL and rejects disguised files', async () => {
    const { u } = await setup();
    const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#f00' } }).png().toBuffer();
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'red.png');
    const media = await u.post('/api/v1/media', form);
    expect(media).toMatchObject({ mimeType: 'image/png', width: 40, height: 20 });
    expect((await t.client().request('GET', media.url)).status).toBe(200);
    expect((await t.client().request('GET', media.url.replace(/sig=\w+/, 'sig=0'))).status).toBe(403);
    const bad = new FormData();
    bad.set('file', new Blob(['<script>alert(1)</script>'], { type: 'image/png' }), 'evil.png');
    expect((await u.request('POST', '/api/v1/media', bad)).status).toBe(400);
  });

  it('resumes a chunked upload from the server offset', async () => {
    const { u } = await setup();
    const jpg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#0f0' } }).jpeg().toBuffer();
    const { uploadId } = await u.post('/api/v1/uploads', { filename: 'g.jpg', size: jpg.length });
    await u.request('PUT', `/api/v1/uploads/${uploadId}?offset=0`, jpg.subarray(0, 100));
    const wrong = await u.request('PUT', `/api/v1/uploads/${uploadId}?offset=0`, jpg.subarray(0, 100));
    expect(wrong.status).toBe(409);
    const { offset } = await u.get(`/api/v1/uploads/${uploadId}`);
    const done = await u.request('PUT', `/api/v1/uploads/${uploadId}?offset=${offset}`, jpg.subarray(offset));
    expect(done.data.media.mimeType).toBe('image/jpeg');
  });
});

describe('inbox and analytics', () => {
  it('ingests comments, applies rules, replies, and reports metrics', async () => {
    const { u, draft } = await setup();
    await u.post('/api/v1/inbox-rules', { name: 'tag', conditions: { contains: ['nice'] }, actions: { label: 'praise' } });
    const post = await draft('measure me');
    await u.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    const account = (await u.get('/api/v1/accounts'))[0];
    await t.services.ctx.queue.add('inbox-sync', { accountId: account.id });
    await t.run();
    const [thread] = (await u.get('/api/v1/inbox')).items;
    expect(thread.labels).toContain('praise');
    await u.post(`/api/v1/inbox/${thread.id}/reply`, { body: 'Thank you' });
    await t.run();
    const full = await u.get(`/api/v1/inbox/${thread.id}`);
    expect(full.messages.at(-1)).toMatchObject({ direction: 'out', state: 'sent' });

    t.advance(3700_000);
    await t.run();
    const report = await u.get('/api/v1/analytics?days=7');
    expect(report.posts[0].metrics.likes).toBeGreaterThanOrEqual(0);
    expect(report.posts[0].metrics.reach).toBeNull();
    expect((await u.request('GET', '/api/v1/analytics.csv')).text.split('\r\n').length).toBeGreaterThan(1);
  });

  it('exports and deletes an account', async () => {
    const { u, draft } = await setup();
    await draft('bye');
    expect((await u.get('/api/v1/export')).posts).toHaveLength(1);
    await u.post('/auth/password', { password: 'irrelevant-because-not-stepped-up' }).catch(() => undefined);
    const del = await u.request('DELETE', '/api/v1/me');
    expect(del.status).toBe(200); // a session created by sign-in counts as recently confirmed
    expect((await u.request('GET', '/api/v1/me')).status).toBe(401);
  });
});

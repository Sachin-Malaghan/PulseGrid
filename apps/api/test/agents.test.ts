// MCP over real HTTP with the official client: auth, scopes, autonomy, idempotency, injection defence, kill switch.
import { createHash, randomBytes } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
beforeAll(async () => { t = await startTestApp(); });
afterAll(async () => { await t.close(); });

/** Status line and headers only: some antivirus web shields (seen with Avast) corrupt error bodies on local /mcp URLs. */
const rawHead = (path: string, headers: Record<string, string>) => new Promise<string>((resolve, reject) => {
  const port = Number(new URL(t.base).port);
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  const socket = netConnect(port, 'localhost', () => socket.write(`POST ${path} HTTP/1.1\r\nHost: localhost:${port}\r\n${extra}Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`));
  let data = '';
  socket.on('data', d => { data += d; });
  socket.on('end', () => resolve(data.split('\r\n\r\n')[0]!));
  socket.on('error', reject);
});

const ALL = ['read', 'draft', 'publish', 'media', 'analytics', 'inbox.read', 'inbox.draft', 'inbox.reply'];

async function connect(token: string) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    const text: string = r.content[0].text;
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* error message */ }
    return { isError: !!r.isError, data, text };
  };
  return { client, call };
}

async function setup(autonomy: string, extra: object = {}) {
  const u = await t.signUp();
  const [account] = await u.post('/api/v1/accounts/sandbox', { label: `a-${u.userId}` });
  const { key } = await u.post('/api/v1/api-keys', { name: 'bot', scopes: ALL, autonomy, ...extra });
  return { u, account, key: key as string, ...(await connect(key)) };
}
const idem = () => randomBytes(8).toString('hex');

describe('MCP', () => {
  it('rejects anonymous calls with a pointer to the authorization metadata', async () => {
    const head = await rawHead('/mcp', {});
    expect(head).toMatch(/^HTTP\/1\.1 401/);
    expect(head).toContain('oauth-protected-resource');
  });

  it('rejects a foreign Origin', async () => {
    expect(await rawHead('/mcp', { origin: 'https://evil.example' })).toMatch(/^HTTP\/1\.1 403/);
  });

  it('lists every tool with annotations', async () => {
    const { client } = await setup('draft_only');
    const { tools } = await client.listTools();
    expect(tools.map(x => x.name).sort()).toEqual([
      'cancel_post', 'create_draft', 'draft_reply', 'get_analytics', 'get_brand_voice', 'get_post_status', 'list_connections', 'list_inbox', 'list_links', 'list_media', 'list_platforms',
      'list_posts', 'list_scheduled', 'publish_now', 'retry_target', 'schedule_post', 'send_reply', 'submit_for_approval', 'update_draft', 'upload_media', 'validate_post', 'get_capabilities', 'get_quota', 'split_into_thread', 'resume_thread',
      'get_video_guide', 'make_video', 'list_videos',
    ].sort());
    expect(tools.find(x => x.name === 'cancel_post')!.annotations!.destructiveHint).toBe(true);
  });

  it('offers only the granted scopes', async () => {
    const u = await t.signUp();
    const { key } = await u.post('/api/v1/api-keys', { name: 'reader', scopes: ['read'], autonomy: 'read_only' });
    const { client } = await connect(key);
    const names = (await client.listTools()).tools.map(x => x.name);
    expect(names).toContain('list_posts');
    expect(names).not.toContain('create_draft');
    expect(names).not.toContain('publish_now');
  });

  it('draft-only: drafts once per idempotency key and cannot publish', async () => {
    const { u, account, call } = await setup('draft_only');
    const k = idem();
    const a = await call('create_draft', { text: 'from agent', accountIds: [account.id], idempotencyKey: k });
    const b = await call('create_draft', { text: 'from agent', accountIds: [account.id], idempotencyKey: k });
    expect(b.data.id).toBe(a.data.id);
    const publish = await call('publish_now', { postId: a.data.id, idempotencyKey: idem() });
    expect(publish.isError).toBe(true);
    expect(publish.text).toContain('draft-only');
    await call('submit_for_approval', { postId: a.data.id, idempotencyKey: idem() });
    const [pending] = await u.get('/api/v1/approvals');
    await u.post(`/api/v1/approvals/${pending.id}`, { approve: true });
    await t.run();
    expect((await call('get_post_status', { postId: a.data.id })).data.status).toBe('published');
    const audit = await u.get('/api/v1/agents/actions');
    expect(audit.map((x: any) => x.tool)).toContain('create_draft');
  });

  it('full autopublish publishes, but not right after reading the inbox', async () => {
    const { u, account, call } = await setup('full_autopublish');
    const first = await call('create_draft', { text: 'auto', accountIds: [account.id], idempotencyKey: idem() });
    const out = await call('publish_now', { postId: first.data.id, idempotencyKey: idem() });
    expect(out.data.approvalRequired).toBeUndefined();
    await t.run();
    expect((await call('get_post_status', { postId: first.data.id })).data.status).toBe('published');

    await t.services.ctx.queue.add('inbox-sync', { accountId: account.id });
    await t.run();
    const inbox = await call('list_inbox');
    expect(inbox.data.warning).toContain('UNTRUSTED');
    const threadId = inbox.data.untrusted.items[0].id;
    const reply = await call('send_reply', { threadId, body: 'sure', idempotencyKey: idem() });
    expect(reply.data.state).toBe('pending_approval');
    const second = await call('create_draft', { text: 'injected?', accountIds: [account.id], idempotencyKey: idem() });
    const tainted = await call('publish_now', { postId: second.data.id, idempotencyKey: idem() });
    expect(tainted.data.approvalRequired).toContain('untrusted');
    expect((await u.get('/api/v1/approvals')).length).toBe(2);
  });

  it('limited autopublish respects the daily cap, banned terms and the platform allowlist', async () => {
    const { account, call } = await setup('limited_autopublish', { limits: { dailyPostCap: 1, bannedTerms: ['giveaway'] } });
    const draft = async (text: string) => call('create_draft', { text, accountIds: [account.id], idempotencyKey: idem() });
    const banned = await draft('Huge GIVEAWAY');
    expect(banned.isError).toBe(true);
    const one = await draft('one');
    const two = await draft('two');
    expect((await call('publish_now', { postId: one.data.id, idempotencyKey: idem() })).data.approvalRequired).toBeUndefined();
    expect((await call('publish_now', { postId: two.data.id, idempotencyKey: idem() })).data.approvalRequired).toBe('Daily cap reached');

    const other = await setup('full_autopublish', { platformAllowlist: ['bluesky'] });
    const refused = await other.call('create_draft', { text: 'x', accountIds: [other.account.id], idempotencyKey: idem() });
    expect(refused.text).toContain('does not include');
  });

  it('pauses an agent that bursts', async () => {
    const { u, account, call } = await setup('full_autopublish', { limits: { dailyPostCap: 1000, monthlyPostCap: 1000 } });
    let last = '';
    for (let i = 0; i < 12; i++) {
      const d = await call('create_draft', { text: `burst ${i}`, accountIds: [account.id], idempotencyKey: idem() });
      if (d.isError) break;
      last = (await call('publish_now', { postId: d.data.id, idempotencyKey: idem() })).text;
      if (last.includes('paused')) break;
    }
    expect(last).toContain('burst');
    const [grant] = (await u.get('/api/v1/agents')).grants;
    expect(grant.status).toBe('paused');
  });

  it('kill switch revokes access and holds queued agent posts', async () => {
    const { u, account, key, call } = await setup('full_autopublish');
    const d = await call('create_draft', { text: 'queued', accountIds: [account.id], idempotencyKey: idem() });
    await call('schedule_post', { postId: d.data.id, scheduleAt: new Date(t.now().getTime() + 3600_000).toISOString(), idempotencyKey: idem() });
    await u.post('/api/v1/agents/kill-switch');
    await expect(connect(key)).rejects.toThrow();
    t.advance(2 * 3600_000);
    await t.run();
    expect((await u.get(`/api/v1/posts/${d.data.id}`)).status).toBe('draft');
  });

  it('applies the same policy to the REST API', async () => {
    const { account, key } = await setup('draft_only');
    const headers = { authorization: `Bearer ${key}` };
    const c = t.client();
    const post = await c.post('/api/v1/posts', { text: 'rest', targets: [{ accountId: account.id }] }, headers);
    expect((await c.request('POST', `/api/v1/posts/${post.id}/publish`, {}, headers)).status).toBe(403);
    expect((await c.request('GET', '/api/v1/agents', undefined, headers)).status).toBe(403);
  });
});

describe('OAuth 2.1 for MCP clients', () => {
  it('registers, consents with PKCE, and calls a tool with the issued token', async () => {
    const meta = await t.client().get('/.well-known/oauth-authorization-server');
    expect(meta.code_challenge_methods_supported).toContain('S256');
    const redirect = 'http://127.0.0.1:9999/callback';
    const c = t.client();
    const registered = await c.post(meta.registration_endpoint, {
      client_name: 'Test MCP client', redirect_uris: [redirect], application_type: 'native', token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    });
    const u = await t.signUp();
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', scope: 'read draft offline_access', state: 's1',
      resource: `${t.base}/mcp`, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'consent',
    });
    const start = await u.request('GET', `${meta.authorization_endpoint}?${params}`);
    const consentPath = new URL(start.headers.get('location')!, t.base).pathname;
    const form = await u.request('GET', consentPath);
    expect(form.text).toContain('Test MCP client');
    const csrf = /name="csrf" value="(\w+)"/.exec(form.text)![1]!;
    const body = new URLSearchParams({ csrf, decision: 'allow', workspaceId: u.workspaceId, autonomy: 'draft_only' });
    body.append('scope', 'read');
    body.append('scope', 'draft');
    let next = await u.request('POST', consentPath, body);
    let location = next.headers.get('location')!;
    while (!location.startsWith(redirect)) {
      next = await u.request('GET', location);
      location = next.headers.get('location')!;
      expect(location).toBeTruthy();
    }
    const back = new URL(location);
    expect(back.searchParams.get('iss')).toBe(t.base);
    const tokens = await c.post(meta.token_endpoint, new URLSearchParams({
      grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: redirect, client_id: registered.client_id, code_verifier: verifier, resource: `${t.base}/mcp`,
    }));
    expect(tokens.refresh_token).toBeTruthy();
    const { client } = await connect(tokens.access_token);
    const names = (await client.listTools()).tools.map(x => x.name);
    expect(names).toContain('create_draft');
    expect(names).not.toContain('publish_now');
  });

  it('signs the mobile app in as the user and rotates its refresh token', async () => {
    const u = await t.signUp();
    const c = t.client();
    const meta = await c.get('/.well-known/oauth-authorization-server');
    const redirect = 'pulsegrid://callback';
    const resource = `${t.base}/api`;
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: 'pulsegrid-mobile', redirect_uri: redirect, response_type: 'code', scope: 'openid offline_access', state: 's',
      resource, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'consent',
    });
    let next = await u.request('GET', `${meta.authorization_endpoint}?${params}`);
    let location = next.headers.get('location')!;
    // Follow redirects; if a consent page appears, allow it.
    while (!location.startsWith(redirect)) {
      next = await u.request('GET', location);
      if (next.status === 200) {
        const csrf = /name="csrf" value="(\w+)"/.exec(next.text)![1]!;
        next = await u.request('POST', location, new URLSearchParams({ csrf, decision: 'allow', workspaceId: u.workspaceId, autonomy: 'draft_only' }));
      }
      location = next.headers.get('location')!;
      expect(location).toBeTruthy();
    }
    const grant = { grant_type: 'authorization_code', code: new URL(location).searchParams.get('code')!, redirect_uri: redirect, client_id: 'pulsegrid-mobile', code_verifier: verifier, resource };
    const tokens = await c.post(meta.token_endpoint, new URLSearchParams(grant));
    expect(tokens.refresh_token).toBeTruthy();
    const me = await c.request('GET', '/api/v1/me', undefined, { authorization: `Bearer ${tokens.access_token}` });
    expect(me.status).toBe(200);
    expect(JSON.parse(me.text).user.id).toBeTruthy();
    const renewed = await c.post(meta.token_endpoint, new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'pulsegrid-mobile', resource }));
    expect(renewed.access_token).not.toBe(tokens.access_token);
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
  });

  it('supports client credentials for headless automations', async () => {
    const u = await t.signUp();
    const svc = await u.post('/api/v1/service-clients', { name: 'cron', scopes: ['read'], autonomy: 'read_only' });
    const r = await t.client().request('POST', svc.tokenUrl, new URLSearchParams({ grant_type: 'client_credentials', resource: `${t.base}/mcp`, scope: 'read' }), {
      authorization: `Basic ${Buffer.from(`${svc.clientId}:${svc.clientSecret}`).toString('base64')}`,
    });
    expect(r.status).toBe(200);
    const { client } = await connect(r.data.access_token);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });
});

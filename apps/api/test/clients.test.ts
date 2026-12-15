// The SDK, CLI, stdio bridge and webhook signatures against a live server.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { PulseGrid, verifyWebhook } from '../../../packages/sdk/src/index.ts';
import { startTestApp, type TestApp } from './helpers.ts';

const run = promisify(execFile);
const file = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
let t: TestApp;
let key: string;
let accountId: string;
let user: Awaited<ReturnType<TestApp['signUp']>>;
const delivered: { body: string; signature: string }[] = [];

beforeAll(async () => {
  t = await startTestApp({}, {
    // Capture outbound webhooks; everything else goes to the network as usual.
    fetch: async (input, init) => {
      if (String(input).startsWith('https://93.184.216.34/')) {
        delivered.push({ body: String(init!.body), signature: (init!.headers as Record<string, string>)['x-pulsegrid-signature']! });
        return new Response('ok');
      }
      return fetch(input, init);
    },
  });
  user = await t.signUp();
  accountId = (await user.post('/api/v1/accounts/sandbox', { label: 'cli' }))[0].id;
  key = (await user.post('/api/v1/api-keys', { name: 'cli', scopes: ['read', 'draft', 'publish', 'media'], autonomy: 'full_autopublish' })).key;
});
afterAll(async () => { await t.close(); });

describe('clients', () => {
  it('SDK creates and publishes', async () => {
    const api = new PulseGrid({ baseUrl: t.base, token: key });
    const post = await api.createPost({ text: 'from sdk', targets: [{ accountId }] }, 'sdk-key-1');
    await api.publish(post.id);
    await t.run();
    expect((await api.post(post.id)).status).toBe('published');
  });

  it('CLI lists accounts and saves a draft', async () => {
    const env = { ...process.env, PULSEGRID_URL: t.base, PULSEGRID_API_KEY: key };
    const cli = (...args: string[]) => run(process.execPath, [file('packages/cli/bin.js'), ...args], { env });
    expect((await cli('accounts')).stdout).toContain('sandbox');
    expect((await cli('post', 'create', '--text', 'from cli', '--to', accountId)).stdout).toContain('draft');
  });

  it('stdio bridge relays MCP to the server', async () => {
    const client = new Client({ name: 'desktop', version: '1.0.0' });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [file('packages/mcp-stdio/bin.js')],
      env: { ...(process.env as Record<string, string>), PULSEGRID_URL: t.base, PULSEGRID_API_KEY: key },
    }));
    expect((await client.listTools()).tools.map(x => x.name)).toContain('create_draft');
    const out: any = await client.callTool({ name: 'list_connections', arguments: {} });
    expect(out.content[0].text).toContain(accountId);
    await client.close();
  });

  it('delivers signed webhooks and refuses private URLs', async () => {
    const hook = await user.post('/api/v1/webhooks', { url: 'https://93.184.216.34/hook', events: ['post.published'] });
    const bad = await user.request('POST', '/api/v1/webhooks', { url: 'https://127.0.0.1/hook', events: ['post.published'] });
    expect(bad.status).toBe(400);
    const post = await user.post('/api/v1/posts', { text: 'hooked', targets: [{ accountId }] });
    await user.post(`/api/v1/posts/${post.id}/publish`);
    await t.run();
    expect(delivered).toHaveLength(1);
    expect(await verifyWebhook(hook.secret, delivered[0]!.signature, delivered[0]!.body)).toBe(true);
    expect(await verifyWebhook('wrong', delivered[0]!.signature, delivered[0]!.body)).toBe(false);
  });
});

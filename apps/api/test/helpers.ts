// A real server on a free port with an in-memory Postgres, a controllable clock and captured email.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildApp, createServices, type Overrides } from '../src/app.ts';
import { tick } from '../src/worker-core.ts';
import type { Mail } from '../src/context.ts';

const freePort = () => new Promise<number>(resolve => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

export async function startTestApp(env: Record<string, string> = {}, overrides: Overrides = {}) {
  const port = await freePort();
  const dir = await mkdtemp(join(tmpdir(), 'pulsegrid-'));
  const config = loadConfig({
    NODE_ENV: 'test', PORT: String(port), DATA_DIR: dir, BASE_URL: `http://localhost:${port}`,
    MASTER_KEY: randomBytes(32).toString('base64'), COOKIE_SECRET: randomBytes(32).toString('base64'), ...env,
  });
  let offset = 0;
  const mails: Mail[] = [];
  const services = await createServices(config, { now: () => new Date(Date.now() + offset), mail: async m => { mails.push(m); }, ...overrides });
  const app = await buildApp(services);
  await app.listen({ port, host: 'localhost' });
  const base = config.baseUrl;

  /** A browser-like client that keeps cookies. */
  function client() {
    const jar = new Map<string, string>();
    async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const h: Record<string, string> = { ...headers };
      if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let payload: any = body;
      if (body !== undefined && !(body instanceof FormData) && !(body instanceof URLSearchParams) && !Buffer.isBuffer(body)) {
        h['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      if (Buffer.isBuffer(body)) h['content-type'] = 'application/octet-stream';
      const res = await fetch(path.startsWith('http') ? path : base + path, { method, headers: h, body: payload, redirect: 'manual' });
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const i = pair!.indexOf('=');
        const value = pair!.slice(i + 1);
        if (value) jar.set(pair!.slice(0, i), value);
        else jar.delete(pair!.slice(0, i));
      }
      const text = await res.text();
      let data: any = text;
      try { data = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, data, headers: res.headers, text };
    }
    return {
      request,
      get: async (p: string) => ok(await request('GET', p), `GET ${p}`),
      put: async (p: string, b: unknown) => ok(await request('PUT', p, b), `PUT ${p}`),
      del: async (p: string) => ok(await request('DELETE', p), `DELETE ${p}`),
      post: async (p: string, b: unknown = {}, h?: Record<string, string>) => ok(await request('POST', p, b, h), `POST ${p}`),
    };
  }
  const ok = (r: { status: number; data: any }, what: string) => {
    if (r.status >= 400) throw new Error(`${what} -> ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };

  async function signUp(email = `u${randomBytes(4).toString('hex')}@example.com`) {
    const c = client();
    await c.post('/auth/email/start', { email });
    const code = mails.filter(m => m.to === email).at(-1)!.subject.slice(0, 6);
    await c.post('/auth/email/verify', { email, code });
    const me = await c.get('/api/v1/me');
    return { ...c, email, userId: me.user.id as string, workspaceId: me.workspaceId as string, code };
  }

  return {
    base, services, mails, client, signUp,
    advance: (ms: number) => { offset += ms; },
    now: () => new Date(Date.now() + offset),
    run: () => tick(services.ctx),
    async close() {
      app.server.closeAllConnections();
      await app.close();
      await services.ctx.db.close();
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
export type TestApp = Awaited<ReturnType<typeof startTestApp>>;

// HTTP and error handling shared by adapters.
import type { AdapterEnv, TokenSet } from './types.ts';

export type FailureKind = 'transient' | 'permanent' | 'auth' | 'rate_limit' | 'ambiguous';
export class PlatformError extends Error {
  constructor(public kind: FailureKind, message: string, public retryAfterMs?: number) { super(message); }
}

export interface CallOptions extends Omit<RequestInit, 'body'> {
  json?: unknown;
  form?: Record<string, string | undefined>;
  body?: any;
  bearer?: string;
  /** This request creates the public post: if we never learn the outcome, do not blindly retry. */
  commit?: boolean;
  /** Never include this URL in errors (it carries a token). */
  secretUrl?: boolean;
}

export async function call<T = any>(env: AdapterEnv, url: string, opts: CallOptions = {}): Promise<{ data: T; headers: Headers }> {
  const headers = new Headers(opts.headers);
  let body = opts.body;
  if (opts.json !== undefined) { headers.set('content-type', 'application/json'); body = JSON.stringify(opts.json); }
  if (opts.form) body = new URLSearchParams(Object.entries(opts.form).filter((e): e is [string, string] => e[1] !== undefined));
  if (opts.bearer) headers.set('authorization', `Bearer ${opts.bearer}`);
  const where = opts.secretUrl ? new URL(url).hostname : new URL(url).origin + new URL(url).pathname;
  let res: Response;
  try {
    res = await env.fetch(url, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, redirect: 'manual', signal: AbortSignal.timeout(body ? 300_000 : 30_000) });
  } catch (e: any) {
    throw new PlatformError(opts.commit ? 'ambiguous' : 'transient', `Network error calling ${where}: ${e.name}`);
  }
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  if (res.ok || res.status === 308) return { data, headers: res.headers };
  const detail = String(data?.error?.message ?? data?.error_description ?? data?.message ?? data?.detail ?? data?.description ?? data?.error ?? text).slice(0, 300);
  const message = `${res.status} from ${where}: ${detail}`;
  if (res.status === 401) throw new PlatformError('auth', message);
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after') ?? data?.parameters?.retry_after ?? 60);
    throw new PlatformError('rate_limit', message, (Number.isFinite(after) ? after : 60) * 1000);
  }
  if (res.status >= 500) throw new PlatformError(opts.commit ? 'ambiguous' : 'transient', message);
  if (data?.error === 'ExpiredToken') throw new PlatformError('auth', message);
  throw new PlatformError('permanent', message);
}

export async function tokenRequest(env: AdapterEnv, url: string, form: Record<string, string | undefined>, basic?: [string, string]): Promise<TokenSet & { raw: any }> {
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'pulsegrid/0.1' };
  if (basic) headers.authorization = `Basic ${Buffer.from(basic.join(':')).toString('base64')}`;
  const { data } = await call(env, url, { form, headers });
  if (!data.access_token) throw new PlatformError('auth', `Token exchange failed: ${String(data.error_description ?? data.error ?? data.message ?? 'no token returned')}`);
  return {
    accessToken: data.access_token, refreshToken: data.refresh_token, scopes: data.scope,
    expiresAt: data.expires_in ? new Date(env.now().getTime() + Number(data.expires_in) * 1000) : undefined, raw: data,
  };
}

export const query = (params: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();

export const blobOf = (buf: Buffer, type: string) => new Blob([new Uint8Array(buf)], { type });

/** Poll an asynchronous platform-side processing step that happens before the post becomes public. */
export async function waitFor<T>(env: AdapterEnv, check: () => Promise<T | undefined>, what: string, tries = 40, everyMs = 3000): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await check();
    if (v !== undefined) return v;
    await env.sleep(everyMs);
  }
  throw new PlatformError('transient', `${what} is still processing`);
}

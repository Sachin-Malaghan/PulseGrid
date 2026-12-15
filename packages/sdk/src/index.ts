// TypeScript SDK for the REST API (design §7). Works in Node, browsers and React Native.
import type { Account, MediaAsset, Post, PostInput } from '@pulsegrid/shared';

export type { Account, MediaAsset, Post, PostInput };

export class PulseGridError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) { super(message); }
}

export interface ClientOptions {
  baseUrl: string;
  /** API key or OAuth access token. A function lets apps refresh tokens. */
  token: string | (() => string | Promise<string>);
  fetch?: typeof fetch;
}

export class PulseGrid {
  constructor(private options: ClientOptions) {}

  async request<T = unknown>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const token = typeof this.options.token === 'function' ? await this.options.token() : this.options.token;
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await (this.options.fetch ?? fetch)(`${this.options.baseUrl.replace(/\/$/, '')}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    if (!res.ok) throw new PulseGridError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `HTTP ${res.status}`, data?.error?.requestId);
    return data as T;
  }

  me = () => this.request<{ user: { id: string; email: string | null }; workspaceId: string; role: string }>('GET', '/me');
  accounts = () => this.request<Account[]>('GET', '/accounts');
  posts = (status?: string) => this.request<{ items: Post[]; nextCursor: string | null }>('GET', `/posts${status ? `?status=${encodeURIComponent(status)}` : ''}`);
  post = (id: string) => this.request<Post>('GET', `/posts/${id}`);
  createPost = (input: PostInput, idempotencyKey?: string) =>
    this.request<Post>('POST', '/posts', input, idempotencyKey ? { 'idempotency-key': idempotencyKey } : {});
  publish = (id: string, at?: string) => this.request<{ post: Post; approvalRequired?: string }>('POST', `/posts/${id}/publish`, at ? { at } : {});
  cancel = (id: string) => this.request<Post>('POST', `/posts/${id}/cancel`, {});
  uploadUrl = (url: string) => this.request<MediaAsset>('POST', '/media', { url });
  upload = (file: Blob, filename: string) => {
    const form = new FormData();
    form.set('file', file, filename);
    return this.request<MediaAsset>('POST', '/media', form);
  };
}

/** Verify the signature of an incoming webhook. `rawBody` must be the exact bytes received. */
export async function verifyWebhook(secret: string, signatureHeader: string, rawBody: string, toleranceSeconds = 300): Promise<boolean> {
  const parts = Object.fromEntries(signatureHeader.split(',').map(p => p.split('=') as [string, string]));
  if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signature = new Uint8Array((parts.v1.match(/../g) ?? []).map(h => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', key, signature, new TextEncoder().encode(`${parts.t}.${rawBody}`));
}

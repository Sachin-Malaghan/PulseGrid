// Same-origin API client. Sensitive calls that need step-up open the confirm dialog and retry once.
import { useCallback, useEffect, useState } from 'react';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let stepUp: () => Promise<boolean> = async () => false;
export const onStepUp = (fn: () => Promise<boolean>) => { stepUp = fn; };

export async function api<T = any>(path: string, method = 'GET', body?: unknown, retried = false): Promise<T> {
  const url = path.startsWith('/auth') ? path : `/api/v1${path}`;
  const workspace = localStorage.getItem('workspace');
  const isForm = body instanceof FormData;
  const raw = body instanceof Blob;
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined && !isForm ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}),
      ...(workspace ? { 'x-workspace-id': workspace } : {}),
    },
    body: body === undefined ? undefined : isForm || raw ? (body as BodyInit) : JSON.stringify(body),
  }).catch(() => { throw new ApiError(0, 'offline', 'PulseGrid cannot be reached. Check your connection and try again.'); });
  const text = await res.text();
  const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  if (!res.ok) {
    if (data?.error?.code === 'step_up_required' && !retried && await stepUp()) return api<T>(path, method, body, true);
    throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? data?.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function useData<T>(path: string | null) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<number>();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>(path).then(d => { if (live) { setData(d); setError(undefined); } }, e => { if (live) { setError(e.message); setStatus(e.status); } });
    return () => { live = false; };
  }, [path, version]);
  // Server events (publish results, new comments) refresh whatever is on screen.
  useEffect(() => {
    window.addEventListener('pulsegrid:event', reload);
    return () => window.removeEventListener('pulsegrid:event', reload);
  }, [reload]);
  return { data, error, status, loading: !!path && data === undefined && !error, reload };
}

/** Run an action and surface its failure instead of losing it. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try { await fn(); return true; }
    catch (e: any) { setError(e.message); return false; }
    finally { setBusy(false); }
  }, []);
  return { busy, error, run };
}

/** A calendar day such as 2026-12-16, written for people. */
export const dayLabel = (key: string) => (/^\d{4}-\d\d-\d\d$/.test(key) ? new Date(`${key}T00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' }) : key);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

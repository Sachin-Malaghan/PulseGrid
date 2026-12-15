// Sign-in (OAuth 2.1 with PKCE in the system browser) and the API client.
import * as AuthSession from 'expo-auth-session';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';

WebBrowser.maybeCompleteAuthSession();

export const API: string = (Constants.expoConfig?.extra?.apiUrl as string) ?? 'http://localhost:4000';
const CLIENT_ID = 'pulsegrid-mobile';
const RESOURCE = `${API}/api`;
const discovery = { authorizationEndpoint: `${API}/oauth/authorize`, tokenEndpoint: `${API}/oauth/token`, revocationEndpoint: `${API}/oauth/revoke` };

interface Tokens { access: string; refresh?: string; expiresAt: number }
let tokens: Tokens | null = null;
let onSignedOut = () => {};
export const onSignOut = (fn: () => void) => { onSignedOut = fn; };

async function store(t: AuthSession.TokenResponse, previousRefresh?: string) {
  tokens = { access: t.accessToken, refresh: t.refreshToken ?? previousRefresh, expiresAt: Date.now() + (t.expiresIn ?? 3600) * 1000 };
  await SecureStore.setItemAsync('tokens', JSON.stringify(tokens));
}

export async function restore(): Promise<boolean> {
  const raw = await SecureStore.getItemAsync('tokens');
  tokens = raw ? (JSON.parse(raw) as Tokens) : null;
  return !!tokens;
}

export async function signIn(): Promise<boolean> {
  const redirectUri = AuthSession.makeRedirectUri({ scheme: 'pulsegrid', path: 'callback' });
  const request = new AuthSession.AuthRequest({
    clientId: CLIENT_ID, redirectUri, scopes: ['openid', 'offline_access'], usePKCE: true,
    // prompt=consent is what makes the server issue a refresh token.
    extraParams: { resource: RESOURCE, prompt: 'consent' },
  });
  const result = await request.promptAsync(discovery);
  if (result.type !== 'success') return false;
  await store(await AuthSession.exchangeCodeAsync(
    { clientId: CLIENT_ID, code: result.params.code!, redirectUri, extraParams: { code_verifier: request.codeVerifier!, resource: RESOURCE } }, discovery));
  return true;
}

export async function signOut() {
  if (tokens?.refresh) await AuthSession.revokeAsync({ clientId: CLIENT_ID, token: tokens.refresh }, discovery).catch(() => {});
  tokens = null;
  await SecureStore.deleteItemAsync('tokens');
  onSignedOut();
}

let refreshing: Promise<void> | null = null;
async function refresh() {
  // One refresh at a time: the server rotates refresh tokens.
  refreshing ??= (async () => {
    if (!tokens?.refresh) throw new Error('Signed out');
    await store(await AuthSession.refreshAsync({ clientId: CLIENT_ID, refreshToken: tokens.refresh, extraParams: { resource: RESOURCE } }, discovery), tokens.refresh);
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (!tokens) throw new Error('Signed out');
  if (Date.now() > tokens.expiresAt - 60_000) await refresh().catch(signOut);
  if (!tokens) throw new Error('Signed out');
  const isForm = body instanceof FormData;
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens.access}`, ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) await signOut();
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data as T;
}

export function useData<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await api<T>(path)); setError(undefined); }
    catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload };
}

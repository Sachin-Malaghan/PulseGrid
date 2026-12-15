// Outbound requests to user-supplied URLs (webhooks, Mastodon instances, media import) must not reach private networks.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { badRequest } from './errors.ts';

const blocked = new BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) blocked.addSubnet(a, p, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]!);
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw badRequest('Invalid URL'); }
  if (url.protocol !== 'https:') throw badRequest('URL must use https');
  if (url.username || url.password) throw badRequest('URL must not contain credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map(a => a.address);
  if (!addresses.length) throw badRequest('Host does not resolve');
  if (addresses.some(isPrivateAddress)) throw badRequest('URL points to a private network');
  return url;
}

/**
 * Fetch a user-supplied URL: https only, public addresses only, no redirects.
 * DNS can still change between check and connect; block private egress at the firewall too (see deploy/).
 */
export async function safeFetch(raw: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  await assertPublicUrl(raw);
  return fetchImpl(raw, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(15_000) });
}

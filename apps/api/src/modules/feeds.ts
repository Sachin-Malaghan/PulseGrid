// Auto-posting from RSS and Atom feeds. Drafts by default; publishing goes through the normal policy checks.
import { PLATFORMS, splitIntoThread, type PlatformId } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id, sha256 } from '../lib/crypto.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { assertPublicUrl, safeFetch } from '../lib/net.ts';
import { requireHuman } from './auth/guard.ts';
import { createPost, publishPost } from './posts.ts';

const MAX_BYTES = 2_000_000;
/** At most this many new items are posted per check, so a feed that rewrites its ids cannot flood an account. */
const PER_CHECK = 3;
const REMEMBER = 500;

export interface FeedItem { key: string; title: string; link: string }

const decode = (s: string) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').replace(/<[^>]+>/g, '')
  .replace(/&#(x?)([0-9a-f]+);/gi, (_m, hex, n) => String.fromCodePoint(Math.min(parseInt(n, hex ? 16 : 10), 0x10ffff)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

/** Reads the title, link and id of each entry. Enough for RSS 2.0 and Atom; anything else yields nothing. */
export function parseFeed(xml: string): FeedItem[] {
  const out: FeedItem[] = [];
  for (const [, , block] of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const tag = (name: string) => decode(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(block!)?.[1] ?? '');
    const atom = /<link\b(?![^>]*rel=["'](?!alternate)[^"']*["'])[^>]*href=["']([^"']+)["']/.exec(block!)?.[1];
    const link = tag('link') || decode(atom ?? '');
    const key = tag('guid') || tag('id') || link;
    if (key && /^https?:\/\//i.test(link)) out.push({ key: sha256(key), title: tag('title'), link });
  }
  return out;
}

async function fetchItems(ctx: Ctx, url: string) {
  const res = await safeFetch(url, {}, ctx.fetch);
  if (!res.ok) throw new Error(`The feed answered ${res.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as any) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('The feed is larger than 2 MB');
    chunks.push(chunk);
  }
  return parseFeed(Buffer.concat(chunks).toString('utf8'));
}

export interface FeedInput { url: string; accountIds: string[]; template: string; mode: 'draft' | 'publish' }

const toFeed = (r: any) => ({
  id: r.id, url: r.url, accountIds: r.account_ids as string[], template: r.template, mode: r.mode as FeedInput['mode'],
  lastCheckedAt: r.last_checked_at ? new Date(r.last_checked_at).toISOString() : null, lastError: r.last_error as string | null,
});

export async function listFeeds(ctx: Ctx, workspaceId: string) {
  return (await ctx.db.many('select * from feeds where workspace_id = $1 order by created_at', [workspaceId])).map(toFeed);
}

/** Only a person can set up automatic posting. Items already in the feed are remembered, not posted. */
export async function createFeed(ctx: Ctx, actor: Actor, input: FeedInput) {
  requireHuman(actor, 'owner', 'admin');
  await assertPublicUrl(input.url);
  for (const accountId of input.accountIds) {
    if (!(await ctx.db.one('select 1 from social_accounts where id = $1 and workspace_id = $2', [accountId, actor.workspaceId]))) throw notFound(`Account ${accountId}`);
  }
  const items = await fetchItems(ctx, input.url).catch(e => { throw badRequest(`Could not read that feed. ${e.message}`); });
  if (!items.length) throw badRequest('No entries were found at that address. Is it an RSS or Atom feed?');
  const feedId = id('feed');
  await ctx.db.query(
    'insert into feeds (id, workspace_id, url, account_ids, template, mode, seen, created_by, last_checked_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [feedId, actor.workspaceId, input.url, JSON.stringify(input.accountIds), input.template, input.mode, JSON.stringify(items.map(i => i.key).slice(0, REMEMBER)), actor.userId, ctx.now()]);
  await audit(ctx, actor, 'feed.created', { feedId, url: input.url, mode: input.mode });
  return toFeed(await ctx.db.one('select * from feeds where id = $1', [feedId]));
}

export async function deleteFeed(ctx: Ctx, actor: Actor, feedId: string) {
  requireHuman(actor, 'owner', 'admin');
  const r = await ctx.db.query('delete from feeds where id = $1 and workspace_id = $2', [feedId, actor.workspaceId]);
  if (!r.rowCount) throw notFound('Feed');
  await audit(ctx, actor, 'feed.deleted', { feedId });
}

/** Cuts the title, never the link, to the smallest limit among the chosen accounts. */
function compose(template: string, item: FeedItem, platforms: PlatformId[]) {
  const platform = platforms.reduce((a, b) => (PLATFORMS[b].textLimit < PLATFORMS[a].textLimit ? b : a));
  const render = (title: string) => template.replaceAll('{title}', title).replaceAll('{link}', item.link);
  let title = item.title;
  while (title && splitIntoThread(render(title), platform).length > 1) title = title.length > 12 ? `${title.replace(/…$/, '').slice(0, -10).trimEnd()}…` : '';
  return render(title);
}

export async function checkFeed(ctx: Ctx, feedId: string) {
  const f = await ctx.db.one('select * from feeds where id = $1', [feedId]);
  if (!f) return;
  const note = async (error: string | null) => {
    await ctx.db.query('update feeds set last_checked_at = $2, last_error = $3 where id = $1', [feedId, ctx.now(), error?.slice(0, 500) ?? null]);
  };
  try {
    // The person who set the feed up must still be allowed to post here.
    const member = await ctx.db.one('select role from workspace_members where workspace_id = $1 and user_id = $2', [f.workspace_id, f.created_by]);
    if (!member || !['owner', 'admin'].includes(member.role)) return await note('Paused: the person who added this feed no longer has access.');
    const actor: Actor = { type: 'user', id: f.created_by, userId: f.created_by, workspaceId: f.workspace_id, role: member.role, scopes: ['read', 'draft', 'publish', 'media'] };
    const accounts = await ctx.db.many('select id, platform from social_accounts where workspace_id = $1', [f.workspace_id]);
    const targets = accounts.filter(a => (f.account_ids as string[]).includes(a.id));
    if (!targets.length) return await note('None of the chosen accounts is connected any more.');

    const seen = new Set<string>(f.seen);
    const fresh = (await fetchItems(ctx, f.url)).filter(i => !seen.has(i.key));
    // Remember before posting: a crash part-way must not post the same item twice.
    // Everything found is remembered, including items over the per-check limit.
    if (fresh.length) await ctx.db.query('update feeds set seen = $2 where id = $1', [feedId, JSON.stringify([...fresh.map(i => i.key), ...seen].slice(0, REMEMBER))]);
    let error: string | null = null;
    // Feeds list newest first; post the older ones first.
    for (const item of fresh.slice(0, PER_CHECK).reverse()) {
      try {
        const post = await createPost(ctx, actor, {
          text: compose(f.template, item, targets.map(t => t.platform)),
          targets: targets.map(t => ({ accountId: t.id, overrides: PLATFORMS[t.platform as PlatformId].overrides.some(o => o.name === 'title') ? { title: item.title.slice(0, 100) } : {} })),
        } as any);
        if (f.mode === 'publish') await publishPost(ctx, actor, post.id);
      } catch (e: any) {
        error = `"${item.title.slice(0, 60)}": ${e.message}`;
      }
    }
    await note(error);
  } catch (e: any) {
    await note(e.message);
  }
}

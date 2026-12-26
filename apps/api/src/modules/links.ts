// Short links that count clicks. Only a daily total is kept: nothing about the person who clicked.
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { hasAdLabel } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { notFound } from '../lib/errors.ts';
import { requireHuman } from './auth/guard.ts';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // none that look alike
export const linkInput = z.object({
  title: z.string().trim().min(1, 'Give the link a name').max(100),
  url: z.string().trim().max(2000).transform(s => (/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`))
    .refine(s => /^https?:\/\//i.test(s) && URL.canParse(s), 'That address does not look right'),
  isAd: z.boolean().default(false),
});

const address = (ctx: Ctx, code: string) => `${ctx.config.baseUrl}/l/${code}`;

export async function listLinks(ctx: Ctx, workspaceId: string) {
  const rows = await ctx.db.many(
    `select l.*, coalesce(sum(c.clicks), 0)::int as clicks, coalesce(sum(c.clicks) filter (where c.date > $2), 0)::int as week
       from links l left join link_clicks c on c.link_id = l.id where l.workspace_id = $1 group by l.id order by l.created_at desc`,
    [workspaceId, new Date(ctx.now().getTime() - 7 * 864e5).toISOString().slice(0, 10)]);
  return rows.map(r => ({ id: r.id as string, title: r.title as string, url: r.url as string, short: address(ctx, r.code), isAd: r.is_ad as boolean, clicks: r.clicks as number, clicksThisWeek: r.week as number }));
}

export async function createLink(ctx: Ctx, actor: Actor, input: z.output<typeof linkInput>) {
  requireHuman(actor, 'owner', 'admin', 'editor');
  const code = Array.from({ length: 7 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  const linkId = id('lnk');
  await ctx.db.query('insert into links (id, workspace_id, code, title, url, is_ad, created_at) values ($1,$2,$3,$4,$5,$6,$7)', [linkId, actor.workspaceId, code, input.title, input.url, input.isAd, ctx.now()]);
  await audit(ctx, actor, 'link.created', { linkId });
  return { id: linkId, short: address(ctx, code) };
}

export async function deleteLink(ctx: Ctx, actor: Actor, linkId: string) {
  requireHuman(actor, 'owner', 'admin', 'editor');
  if (!(await ctx.db.query('delete from links where id = $1 and workspace_id = $2', [linkId, actor.workspaceId])).rowCount) throw notFound('Link');
  await audit(ctx, actor, 'link.deleted', { linkId });
}

/** Networks open links to draw a preview; those are not people. */
const ROBOT = /bot|crawl|spider|preview|facebookexternalhit|embed|slurp|whatsapp|telegram|headless|curl|wget|python|okhttp/i;

export async function followLink(ctx: Ctx, code: string, visit: { method: string; agent?: string }) {
  const link = await ctx.db.one<{ id: string; url: string }>('select id, url from links where code = $1', [code]);
  if (link && visit.method === 'GET' && visit.agent && !ROBOT.test(visit.agent)) {
    await ctx.db.query('insert into link_clicks (link_id, date, clicks) values ($1,$2,1) on conflict (link_id, date) do update set clicks = link_clicks.clicks + 1', [link.id, ctx.now().toISOString().slice(0, 10)]);
  }
  return link?.url;
}

/** Names the links in these texts that earn money while nothing tells the reader so. */
export async function unlabelledAds(ctx: Ctx, workspaceId: string, texts: string[]) {
  const open = texts.filter(t => t && !hasAdLabel(t));
  if (!open.length) return [];
  const ads = await ctx.db.many<{ code: string; title: string }>('select code, title from links where workspace_id = $1 and is_ad', [workspaceId]);
  return ads.filter(a => open.some(t => t.includes(address(ctx, a.code)))).map(a => a.title);
}

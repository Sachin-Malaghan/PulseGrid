// Demo requests, photos sent in by customers, brand voice and the view across locations.
import { z } from 'zod';
import type { Setup } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { id, token } from '../lib/crypto.ts';
import { badRequest, notFound, tooMany } from '../lib/errors.ts';
import { takeToken } from '../lib/ratelimit.ts';
import { requireHuman } from './auth/guard.ts';
import { sniff, toMedia, upload, type Storage } from './media.ts';

export const MAX_PHOTO = 15 * 1024 * 1024;
const HOUR = 3_600_000;

async function limit(ctx: Ctx, key: string, count: number, per: number) {
  if (!(await takeToken(ctx.db, key, count, per, ctx.now())).ok) throw tooMany('Too many requests. Try again later.');
}

const oneLine = (max: number) => z.string().trim().max(max).transform(s => s.replace(/[\r\n]+/g, ' '));
export const demoRequest = z.object({
  name: oneLine(100).pipe(z.string().min(1)), email: z.email().max(200),
  company: oneLine(150).default(''), plan: oneLine(60).default(''), message: z.string().trim().max(2000).default(''),
});

export async function requestDemo(ctx: Ctx, ip: string, input: z.output<typeof demoRequest>) {
  await limit(ctx, `demo-ip:${ip}`, 5, HOUR);
  await ctx.db.query('insert into leads (id, name, email, company, plan, message, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
    [id('lead'), input.name, input.email, input.company, input.plan, input.message, ctx.now()]);
  const to = ctx.config.env_.SALES_EMAIL;
  // The request is already saved, so a mail failure must not lose it or fail the visitor.
  if (to) await ctx.mail({ to, subject: `Demo request: ${input.plan || 'general'}`, text: `${input.name} <${input.email}>\n${input.company}\n\n${input.message}` })
    .catch(e => console.error(JSON.stringify({ level: 'error', msg: 'demo mail failed', error: (e as Error).message })));
}

export async function uploadLink(ctx: Ctx, workspaceId: string) {
  const r = await ctx.db.one('select token, message from upload_links where workspace_id = $1', [workspaceId]);
  return r ? { url: `${ctx.config.baseUrl}/share/${r.token}`, message: r.message as string } : { url: null, message: '' };
}

/** Creating again replaces the address, so an old printed link stops working. */
export async function createUploadLink(ctx: Ctx, actor: Actor, message: string) {
  requireHuman(actor, 'owner', 'admin');
  await ctx.db.query(`insert into upload_links (workspace_id, token, message) values ($1,$2,$3)
    on conflict (workspace_id) do update set token = excluded.token, message = excluded.message`, [actor.workspaceId, token(), message.slice(0, 300)]);
  await audit(ctx, actor, 'upload_link.created');
  return uploadLink(ctx, actor.workspaceId);
}

export async function removeUploadLink(ctx: Ctx, actor: Actor) {
  requireHuman(actor, 'owner', 'admin');
  await ctx.db.query('delete from upload_links where workspace_id = $1', [actor.workspaceId]);
  await audit(ctx, actor, 'upload_link.removed');
}

export async function sharePage(ctx: Ctx, key: string) {
  const r = await ctx.db.one<{ workspace_id: string; message: string; name: string }>(
    'select l.workspace_id, l.message, w.name from upload_links l join workspaces w on w.id = l.workspace_id where l.token = $1', [key]);
  if (!r) throw notFound('Page');
  return r;
}

export async function receivePhoto(ctx: Ctx, storage: Storage, ip: string, key: string, data: Buffer, fields: { handle?: string; note?: string; consent?: string }) {
  const page = await sharePage(ctx, key);
  await limit(ctx, `share-ip:${ip}`, 10, HOUR);
  await limit(ctx, `share:${page.workspace_id}`, 200, 24 * HOUR);
  if (fields.consent !== 'yes') throw badRequest('Tick the box to allow the photo to be posted');
  const type = sniff(data);
  if (!type?.mime.startsWith('image/')) throw badRequest('Send a JPEG, PNG, GIF or WebP photo');
  const handle = (fields.handle ?? '').trim().replace(/^@/, '');
  if (handle && !/^[\w.]{1,30}$/.test(handle)) throw badRequest('That handle does not look right');
  const actor = { type: 'guest', id: 'share-page', workspaceId: page.workspace_id } as unknown as Actor;
  const media = await upload(ctx, storage, actor, `customer.${type.ext}`, data, 'Customer photos');
  await ctx.db.query(`insert into customer_photos (media_id, workspace_id, handle, note, created_at) values ($1,$2,$3,$4,$5) on conflict (media_id) do nothing`,
    [media.id, page.workspace_id, handle, (fields.note ?? '').trim().slice(0, 500), ctx.now()]);
}

export async function customerPhotos(ctx: Ctx, workspaceId: string) {
  const rows = await ctx.db.many(
    `select m.*, c.handle, c.note from customer_photos c join media_assets m on m.id = c.media_id where c.workspace_id = $1 order by c.created_at desc limit 60`, [workspaceId]);
  return rows.map(r => ({ ...toMedia(ctx, r), handle: r.handle as string, note: r.note as string }));
}

export const brandVoice = async (ctx: Ctx, workspaceId: string) =>
  ({ text: (await ctx.db.one<{ brand_voice: string }>('select brand_voice from workspaces where id = $1', [workspaceId]))?.brand_voice ?? '' });

export async function setBrandVoice(ctx: Ctx, actor: Actor, text: string) {
  requireHuman(actor, 'owner', 'admin', 'editor');
  await ctx.db.query('update workspaces set brand_voice = $2 where id = $1', [actor.workspaceId, text]);
  await audit(ctx, actor, 'brand_voice.updated');
}

/** One row per workspace the person belongs to: each location or brand side by side. */
export const locations = (ctx: Ctx, userId: string) => ctx.db.many(
  `select w.id, w.name,
     (select count(*)::int from social_accounts a where a.workspace_id = w.id) as channels,
     (select count(*)::int from posts p where p.workspace_id = w.id and p.status = 'scheduled') as scheduled,
     (select count(*)::int from posts p where p.workspace_id = w.id and p.status = 'pending_approval') as waiting,
     (select count(*)::int from posts p where p.workspace_id = w.id and p.status = 'published' and p.created_at > $2) as published,
     (select count(*)::int from posts p where p.workspace_id = w.id and p.status in ('failed','partial')) as failed
   from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by w.name`,
  [userId, new Date(ctx.now().getTime() - 30 * 24 * HOUR)]);

/** Business details and progress for the guided account setup page. */
export async function setup(ctx: Ctx, workspaceId: string) {
  const saved = (await ctx.db.one<{ setup: Setup }>('select setup from workspaces where id = $1', [workspaceId]))?.setup ?? {};
  const logo = saved.logoId ? await ctx.db.one('select * from media_assets where id = $1 and workspace_id = $2', [saved.logoId, workspaceId]) : null;
  return { ...saved, logo: logo ? toMedia(ctx, logo) : null };
}

export async function saveSetup(ctx: Ctx, actor: Actor, changes: Setup) {
  requireHuman(actor, 'owner', 'admin', 'editor');
  if (changes.logoId && !await ctx.db.one('select 1 from media_assets where id = $1 and workspace_id = $2', [changes.logoId, actor.workspaceId])) throw notFound('Logo');
  await ctx.db.query('update workspaces set setup = setup || $2::jsonb where id = $1', [actor.workspaceId, JSON.stringify(changes)]);
  return setup(ctx, actor.workspaceId);
}

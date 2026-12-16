// Editing and deleting what is already on a platform. People only: agents and keys cannot call these.
import { capabilitiesFor, countText, PLATFORMS, type PlatformId, type Post } from '@pulsegrid/shared';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { PlatformError } from './adapters/base.ts';
import type { Adapters } from './adapters/index.ts';
import { getAccountRef } from './connections.ts';
import { requireHuman } from './auth/guard.ts';
import { getPost } from './posts.ts';
import { refreshPostStatus } from './publisher.ts';
import { readSegments } from './segments.ts';

async function load(ctx: Ctx, actor: Actor, postId: string, targetId: string) {
  requireHuman(actor);
  const t = await ctx.db.one('select * from post_targets where id = $1 and post_id = $2 and workspace_id = $3', [targetId, postId, actor.workspaceId]);
  if (!t) throw notFound('Target');
  const parts = await ctx.db.many(`select * from post_target_segments where target_id = $1 and status = 'published' order by position`, [targetId]);
  if (!parts.length) throw conflict('Nothing from this post is on the platform');
  return { t, parts, platform: t.platform as PlatformId };
}

/** Run a platform call, keep a record of it, and turn platform errors into readable ones. */
async function record(ctx: Ctx, t: any, type: string, payload: unknown, fn: () => Promise<unknown>) {
  const actionId = id('act');
  await ctx.db.query('insert into post_actions (id, workspace_id, target_id, type, payload) values ($1,$2,$3,$4,$5)', [actionId, t.workspace_id, t.id, type, payload]);
  try {
    await fn();
    await ctx.db.query(`update post_actions set status = 'done' where id = $1`, [actionId]);
  } catch (e: any) {
    await ctx.db.query(`update post_actions set status = 'failed', error = $2 where id = $1`, [actionId, String(e.message).slice(0, 500)]);
    await emit(ctx, t.workspace_id, 'post.action.failed', { postId: t.post_id, targetId: t.id, action: type, error: e.message });
    throw e instanceof PlatformError ? new AppError(502, 'platform_error', e.message) : e;
  }
}

export async function editPublished(ctx: Ctx, adapters: Adapters, actor: Actor, postId: string, targetId: string, text: string, position = 0): Promise<Post> {
  const { t, parts, platform } = await load(ctx, actor, postId, targetId);
  const adapter = adapters[platform];
  if (!adapter.edit) throw badRequest(`${PLATFORMS[platform].name} does not allow editing a published post`);
  const part = parts.find(p => p.position === position);
  if (!part) throw notFound('That part of the post');
  const { textLimit, counting } = PLATFORMS[platform];
  if (!text.trim() || countText(text, counting) > textLimit) throw badRequest(`Text must be 1 to ${textLimit} characters`);
  const segments = await readSegments(ctx, postId);
  const hasMedia = !!segments[part.segment_position ?? 0]?.media.length;
  const account = await getAccountRef(ctx, adapters, actor.workspaceId, t.social_account_id);
  await record(ctx, t, 'edit', { position, text }, () => adapter.edit!(account, part.external_id, text, hasMedia));
  await ctx.db.query('update post_target_segments set text = $2 where id = $1', [part.id, text]);
  if (t.status === 'published') await ctx.db.query(`update post_targets set status = 'edited' where id = $1`, [targetId]);
  await refreshPostStatus(ctx, postId);
  await audit(ctx, actor, 'post.remote_edited', { postId, targetId });
  await emit(ctx, actor.workspaceId, 'post.edited', { postId, targetId });
  return getPost(ctx, actor.workspaceId, postId);
}

/** Deletes every published part, newest first, so a failure never leaves replies without their start. */
export async function deletePublished(ctx: Ctx, adapters: Adapters, actor: Actor, postId: string, targetId: string): Promise<Post> {
  const { t, parts, platform } = await load(ctx, actor, postId, targetId);
  const adapter = adapters[platform];
  if (!adapter.remove) throw badRequest(`${PLATFORMS[platform].name} does not allow deleting a post from other apps`);
  const account = await getAccountRef(ctx, adapters, actor.workspaceId, t.social_account_id);
  for (const part of [...parts].reverse()) {
    // A first comment on a platform without threads goes away with its post.
    if (part.position > 0 && part.segment_position === null && !capabilitiesFor(platform).thread.supported) continue;
    await record(ctx, t, 'delete', { position: part.position }, () => adapter.remove!(account, part.external_id));
    await ctx.db.query(`update post_target_segments set status = 'deleted', external_url = null where id = $1`, [part.id]);
  }
  await ctx.db.query(`update post_target_segments set status = 'deleted', external_url = null where target_id = $1`, [targetId]);
  await ctx.db.query(`update post_targets set status = 'deleted', external_url = null where id = $1`, [targetId]);
  await refreshPostStatus(ctx, postId);
  await audit(ctx, actor, 'post.remote_deleted', { postId, targetId });
  await emit(ctx, actor.workspaceId, 'post.deleted', { postId, targetId });
  return getPost(ctx, actor.workspaceId, postId);
}

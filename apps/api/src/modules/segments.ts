// A post is one or more segments (a thread); each target keeps its own progress through them.
import { targetSegments, type PlatformId } from '@pulsegrid/shared';
import type { Ctx } from '../context.ts';
import { id, sha256 } from '../lib/crypto.ts';

/** Segments with their media rows. Posts without segment rows (bulk inserts) read as a single segment. */
export async function readSegments(ctx: Ctx, postId: string) {
  const rows = await ctx.db.many('select * from post_segments where post_id = $1 order by position', [postId]);
  const toMedia = (m: any) => ({ id: m.id as string, mimeType: m.mime_type as string, sizeBytes: Number(m.size_bytes), alt: (m.alt_text || undefined) as string | undefined, row: m });
  if (!rows.length) {
    const post = await ctx.db.one('select base_text from posts where id = $1', [postId]);
    const media = await ctx.db.many('select m.* from post_media p join media_assets m on m.id = p.media_id where p.post_id = $1 order by p.position', [postId]);
    return [{ text: (post?.base_text ?? '') as string, media: media.map(toMedia) }];
  }
  const out = [];
  for (const s of rows) {
    const media = await ctx.db.many('select m.*, s.alt_text from segment_media s join media_assets m on m.id = s.media_id where s.segment_id = $1 order by s.position', [s.id]);
    out.push({ text: s.text as string, media: media.map(toMedia) });
  }
  return out;
}

/** The parts to send for one target, creating their progress rows the first time. */
export async function ensureTargetSegments(ctx: Ctx, t: any) {
  const planned = targetSegments(t.platform as PlatformId, await readSegments(ctx, t.post_id), { text: t.text_override, firstComment: t.first_comment });
  let rows = await ctx.db.many('select * from post_target_segments where target_id = $1 order by position', [t.id]);
  if (!rows.length) {
    for (const [position, s] of planned.entries()) {
      await ctx.db.query('insert into post_target_segments (id, target_id, position, segment_position, text, idempotency_key) values ($1,$2,$3,$4,$5,$6)',
        [id('tseg'), t.id, position, s.segmentPosition, s.text, position ? sha256(`${t.idempotency_key}:${position}`) : t.idempotency_key]);
    }
    rows = await ctx.db.many('select * from post_target_segments where target_id = $1 order by position', [t.id]);
  }
  return rows.map(r => ({ ...r, media: planned[r.position]?.media ?? [] }));
}

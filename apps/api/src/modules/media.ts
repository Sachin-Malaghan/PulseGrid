// Media library: type sniffing, size limits, malware scan, metadata, thumbnails, signed URLs.
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { MediaAsset } from '@pulsegrid/shared';
import { audit, type Actor, type Ctx } from '../context.ts';
import { hmac, id, safeEqual, sha256 } from '../lib/crypto.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { safeFetch } from '../lib/net.ts';
import type { MediaFile } from './adapters/types.ts';
import { planLimit, recordUsage } from './billing.ts';

const run = promisify(execFile);
export const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;

export interface Storage {
  put(key: string, data: Buffer, type: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  stream(key: string, range?: { start: number; end: number }): Promise<Readable>;
  delete(key: string): Promise<void>;
}

export async function createStorage(ctx: Pick<Ctx, 'config'>): Promise<Storage> {
  const s3 = ctx.config.s3;
  if (s3) {
    const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = await import('@aws-sdk/client-s3');
    const client = new S3Client({ region: s3.region, endpoint: s3.endpoint, forcePathStyle: !!s3.endpoint });
    const object = async (Key: string, Range?: string) => (await client.send(new GetObjectCommand({ Bucket: s3.bucket, Key, Range }))).Body as Readable;
    return {
      async put(Key, Body, ContentType) { await client.send(new PutObjectCommand({ Bucket: s3.bucket, Key, Body, ContentType, ServerSideEncryption: s3.endpoint ? undefined : 'AES256' })); },
      async get(Key) { const chunks: Buffer[] = []; for await (const c of await object(Key)) chunks.push(c as Buffer); return Buffer.concat(chunks); },
      stream: (Key, r) => object(Key, r && `bytes=${r.start}-${r.end}`),
      async delete(Key) { await client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key })); },
    };
  }
  const root = join(ctx.config.dataDir, 'media');
  const path = (key: string) => join(root, key);
  return {
    async put(key, data) { await mkdir(dirname(path(key)), { recursive: true }); await writeFile(path(key), data); },
    get: key => readFile(path(key)),
    async stream(key, range) { await stat(path(key)); return createReadStream(path(key), range); },
    async delete(key) { await rm(path(key), { force: true }); },
  };
}

/** Trust the bytes, never the client's declared type. */
export function sniff(b: Buffer): { mime: string; ext: string } | undefined {
  if (b.length < 12) return undefined;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mime: 'image/png', ext: 'png' };
  if (b.subarray(0, 4).toString() === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (b.subarray(4, 8).toString() === 'ftyp') {
    const brand = b.subarray(8, 12).toString();
    if (/^(heic|heix|mif1|avif)/.test(brand)) return undefined;
    return brand === 'qt  ' ? { mime: 'video/quicktime', ext: 'mov' } : { mime: 'video/mp4', ext: 'mp4' };
  }
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { mime: 'video/webm', ext: 'webm' };
  return undefined;
}

/** ClamAV INSTREAM. Fails closed: if a scanner is configured and unreachable, the upload is refused. */
function scan(target: { host: string; port: number }, data: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const socket = connect(target.port, target.host);
    let reply = '';
    socket.setTimeout(60_000, () => socket.destroy(new Error('scan timed out')));
    socket.on('error', () => reject(badRequest('The virus scanner is unavailable; try again later')));
    socket.on('data', d => { reply += d; });
    socket.on('end', () => (reply.includes('OK') && !reply.includes('FOUND') ? resolve() : reject(badRequest('The file was rejected by the virus scanner'))));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let i = 0; i < data.length; i += 65536) {
        const chunk = data.subarray(i, i + 65536);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

/** Video duration, size and a poster frame. Needs ffmpeg; without it those fields stay empty. */
async function probeVideo(ctx: Ctx, data: Buffer, ext: string) {
  const ffmpeg = ctx.config.ffmpegPath ?? 'ffmpeg';
  const file = join(tmpdir(), `${id('v')}.${ext}`);
  const poster = `${file}.jpg`;
  try {
    await writeFile(file, data);
    const { stderr } = await run(ffmpeg, ['-hide_banner', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-y', poster]);
    const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
    const size = /Video:.*?, (\d{2,5})x(\d{2,5})/.exec(stderr);
    return {
      duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
      width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null,
      thumb: await readFile(poster).catch(() => undefined),
    };
  } catch {
    return { duration: null, width: null, height: null, thumb: undefined };
  } finally {
    await rm(file, { force: true });
    await rm(poster, { force: true });
  }
}

export function signedUrl(ctx: Ctx, mediaId: string, variant: 'file' | 'thumb' = 'file', ttlSeconds = 3600) {
  const exp = Math.floor(ctx.now().getTime() / 1000) + ttlSeconds;
  const sig = hmac(ctx.config.cookieSecret, `${mediaId}.${variant}.${exp}`);
  return `${ctx.config.baseUrl}/media/${mediaId}/${variant}?exp=${exp}&sig=${sig}`;
}
export function checkSignature(ctx: Ctx, mediaId: string, variant: string, exp: string, sig: string) {
  return Number(exp) * 1000 > ctx.now().getTime() && safeEqual(sig, hmac(ctx.config.cookieSecret, `${mediaId}.${variant}.${exp}`));
}

export const toMedia = (ctx: Ctx, r: any): MediaAsset => ({
  id: r.id, mimeType: r.mime_type, sizeBytes: Number(r.size_bytes), width: r.width, height: r.height, filename: r.filename, folder: r.folder,
  url: signedUrl(ctx, r.id), thumbUrl: r.thumb_key ? signedUrl(ctx, r.id, 'thumb') : null,
});

export async function upload(ctx: Ctx, storage: Storage, actor: Actor, filename: string, data: Buffer, folder = ''): Promise<MediaAsset> {
  if (!data.length) throw badRequest('The file is empty');
  if (data.length > MAX_UPLOAD) throw badRequest('The file is too large');
  const type = sniff(data);
  if (!type) throw badRequest('Unsupported file type. Use JPEG, PNG, GIF, WebP, MP4, MOV or WebM.');
  await planLimit(ctx, actor.workspaceId, 'storageBytes', data.length);
  if (ctx.config.clamav) await scan(ctx.config.clamav, data);
  const checksum = sha256(data);
  const existing = await ctx.db.one('select * from media_assets where workspace_id = $1 and checksum = $2', [actor.workspaceId, checksum]);
  if (existing) return toMedia(ctx, existing);

  const mediaId = id('med');
  let stored = data;
  let width: number | null = null, height: number | null = null, duration: number | null = null;
  let thumb: Buffer | undefined;
  if (type.mime.startsWith('image/')) {
    // limitInputPixels guards against decompression bombs.
    const meta = await sharp(data, { limitInputPixels: 100_000_000 }).metadata().catch(() => { throw badRequest('That image is damaged'); });
    width = meta.width ?? null; height = meta.height ?? null;
    // Re-encode photos so camera GPS and other private metadata are not published.
    if (type.mime === 'image/jpeg' || type.mime === 'image/png') stored = await sharp(data).rotate().toBuffer();
    thumb = await sharp(data).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  } else {
    const info = await probeVideo(ctx, data, type.ext);
    ({ width, height, duration, thumb } = info);
    const minutes = (duration ?? 0) / 60;
    if (minutes) await recordUsage(ctx, actor.workspaceId, 'media_minutes', minutes, mediaId);
  }
  const key = `${actor.workspaceId}/${mediaId}.${type.ext}`;
  const thumbKey = thumb ? `${actor.workspaceId}/${mediaId}.thumb.jpg` : null;
  await storage.put(key, stored, type.mime);
  if (thumb) await storage.put(thumbKey!, thumb, 'image/jpeg');
  const row = await ctx.db.one(
    `insert into media_assets (id, workspace_id, storage_key, thumb_key, filename, folder, mime_type, size_bytes, width, height, duration_s, checksum)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [mediaId, actor.workspaceId, key, thumbKey, filename.replace(/[^\w.\- ]/g, '_').slice(-150) || `upload.${type.ext}`, folder.slice(0, 100),
      type.mime, stored.length, width, height, duration, checksum]);
  await audit(ctx, actor, 'media.uploaded', { mediaId, bytes: stored.length });
  return toMedia(ctx, row);
}

export const CROP_RATIOS = { '1:1': 1, '4:5': 4 / 5, '9:16': 9 / 16, '16:9': 16 / 9 } as const;

/** A cropped copy, keeping the focal point (0 to 1 across and down) as near the middle as the edges allow. */
export async function crop(ctx: Ctx, storage: Storage, actor: Actor, mediaId: string, ratio: keyof typeof CROP_RATIOS, focalX = 0.5, focalY = 0.5) {
  const [r] = await getMediaRows(ctx, actor.workspaceId, [mediaId]);
  if (!r.mime_type.startsWith('image/') || r.mime_type === 'image/gif') throw badRequest('Only still images can be cropped');
  const original = await storage.get(r.storage_key);
  const { data, info } = await sharp(original).rotate().toBuffer({ resolveWithObject: true });
  const want = CROP_RATIOS[ratio];
  const width = Math.min(info.width, Math.round(info.height * want));
  const height = Math.min(info.height, Math.round(width / want));
  const at = (focal: number, size: number, max: number) => Math.round(Math.min(max - size, Math.max(0, focal * max - size / 2)));
  const out = await sharp(data).extract({ left: at(focalX, width, info.width), top: at(focalY, height, info.height), width, height }).toBuffer();
  return upload(ctx, storage, actor, `${ratio.replace(':', 'x')}-${r.filename}`, out, r.folder);
}

export async function uploadFromUrl(ctx: Ctx, storage: Storage, actor: Actor, url: string) {
  const res = await safeFetch(url, { signal: AbortSignal.timeout(120_000) }, ctx.fetch);
  if (!res.ok || !res.body) throw badRequest(`Could not download the file (${res.status})`);
  const limit = 512 * 1024 * 1024;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as any) {
    size += chunk.length;
    if (size > limit) throw badRequest('Files imported by URL are limited to 512 MB');
    chunks.push(chunk);
  }
  return upload(ctx, storage, actor, new URL(url).pathname.split('/').pop() || 'import', Buffer.concat(chunks));
}

export async function listMedia(ctx: Ctx, workspaceId: string, limit = 50, before?: string) {
  const rows = await ctx.db.many(
    `select * from media_assets where workspace_id = $1 and ($2::timestamptz is null or created_at < $2) order by created_at desc limit $3`,
    [workspaceId, before ?? null, Math.min(limit, 200)]);
  return { items: rows.map(r => toMedia(ctx, r)), nextCursor: rows.length === Math.min(limit, 200) ? new Date(rows.at(-1).created_at).toISOString() : null };
}

export async function getMediaRows(ctx: Ctx, workspaceId: string, mediaIds: string[]) {
  const rows = [];
  for (const mediaId of mediaIds) {
    const r = await ctx.db.one('select * from media_assets where id = $1 and workspace_id = $2', [mediaId, workspaceId]);
    if (!r) throw notFound('Media');
    rows.push(r);
  }
  return rows;
}

export const toMediaFile = (ctx: Ctx, storage: Storage, r: any): MediaFile => ({
  mimeType: r.mime_type, sizeBytes: Number(r.size_bytes), filename: r.filename,
  publicUrl: signedUrl(ctx, r.id, 'file', 6 * 3600), read: () => storage.get(r.storage_key),
});

export async function deleteMedia(ctx: Ctx, storage: Storage, actor: Actor, mediaId: string) {
  const used = await ctx.db.one('select 1 from post_media where media_id = $1 union select 1 from segment_media where media_id = $1', [mediaId]);
  if (used) throw conflict('This file is used by a post. Delete the post first.');
  const r = await ctx.db.one('delete from media_assets where id = $1 and workspace_id = $2 returning *', [mediaId, actor.workspaceId]);
  if (!r) throw notFound('Media');
  await storage.delete(r.storage_key);
  if (r.thumb_key) await storage.delete(r.thumb_key);
  await audit(ctx, actor, 'media.deleted', { mediaId });
}

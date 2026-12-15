// Resumable uploads (design §17): the client appends chunks and can resume from the reported offset.
// Partial files live on local disk, so with several API instances route one upload to one instance.
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor, Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { AppError, badRequest, notFound } from '../lib/errors.ts';
import { MAX_UPLOAD, upload, type Storage } from './media.ts';

const dir = (ctx: Ctx) => join(ctx.config.dataDir, 'uploads');
const paths = (ctx: Ctx, uploadId: string) => {
  if (!/^up_[\w-]+$/.test(uploadId)) throw notFound('Upload');
  return { data: join(dir(ctx), uploadId), meta: join(dir(ctx), `${uploadId}.json`) };
};

async function load(ctx: Ctx, actor: Actor, uploadId: string) {
  const p = paths(ctx, uploadId);
  const meta = await readFile(p.meta, 'utf8').then(JSON.parse).catch(() => undefined);
  if (!meta || meta.workspaceId !== actor.workspaceId) throw notFound('Upload');
  return { ...p, ...meta, offset: (await stat(p.data)).size } as { data: string; meta: string; filename: string; folder?: string; size: number; offset: number };
}

export async function beginUpload(ctx: Ctx, actor: Actor, filename: string, size: number, folder = '') {
  if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD) throw badRequest('Invalid file size');
  await mkdir(dir(ctx), { recursive: true });
  const uploadId = id('up');
  const p = paths(ctx, uploadId);
  await writeFile(p.data, '');
  await writeFile(p.meta, JSON.stringify({ workspaceId: actor.workspaceId, filename, size, folder }));
  return { uploadId, offset: 0 };
}

export async function uploadStatus(ctx: Ctx, actor: Actor, uploadId: string) {
  const u = await load(ctx, actor, uploadId);
  return { uploadId, offset: u.offset, size: u.size };
}

export async function appendChunk(ctx: Ctx, storage: Storage, actor: Actor, uploadId: string, offset: number, chunk: Buffer) {
  const u = await load(ctx, actor, uploadId);
  if (offset !== u.offset) throw new AppError(409, 'offset_mismatch', `Resume from offset ${u.offset}`, { offset: u.offset });
  if (u.offset + chunk.length > u.size) throw badRequest('More data than declared');
  await appendFile(u.data, chunk);
  const next = u.offset + chunk.length;
  if (next < u.size) return { uploadId, offset: next };
  try {
    return { uploadId, offset: next, media: await upload(ctx, storage, actor, u.filename, await readFile(u.data), u.folder) };
  } finally {
    await rm(u.data, { force: true });
    await rm(u.meta, { force: true });
  }
}

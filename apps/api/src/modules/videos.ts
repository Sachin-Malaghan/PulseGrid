// Makes videos step by step, saving each step so a stop or a used-up allowance only pauses the work, and plans daily ones.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PLATFORMS, VIDEO_TONES, videoPlanSchema, videoSeriesSchema, type PlatformId, type VideoPlan, type VideoRequest, type VideoSeriesInput } from '@pulsegrid/shared';
import { audit, emit, type Actor, type Ctx } from '../context.ts';
import { id } from '../lib/crypto.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { requireHuman } from './auth/guard.ts';
import { signedUrl, upload, type Storage } from './media.ts';
import { createPost, publishPost, submitForApproval } from './posts.ts';
import { load } from './tools.ts';
import * as agents from './video/agents.ts';
import { cleanSvg } from './video/draw.ts';
import { EXAMPLE, EXAMPLE_HINDI } from './video/example.ts';
import { ask, GeminiError, speak, type Source } from './video/gemini.ts';
import { localVoice, localVoiceAvailable } from './video/localvoice.ts';
import { film, readVoice } from './video/render.ts';
import { splitVoice } from './video/sound.ts';

/** Daily videos are started this long before they are due, which leaves time to review them. */
const AHEAD_MS = 20 * 3600_000;
const SHORTEST_NOTICE_MS = 60 * 60_000;
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 12;
const MAX_WAITING = 20;

interface Work { topic?: string; research?: agents.Research; script?: agents.Script; checked?: boolean; art?: string; draws?: Record<number, string>; tries?: Record<number, number>; reviewed?: boolean; plan?: VideoPlan; posting?: boolean; unchecked?: boolean }

const ownKey = async (ctx: Ctx, workspaceId: string) => !!(await ctx.db.one(`select 1 from workspace_tools where workspace_id = $1 and kind = 'gemini'`, [workspaceId]));
/** A key the site owner may set for everyone, so people need not bring their own. */
const siteKey = (ctx: Ctx) => ctx.config.env_.GEMINI_API_KEY?.trim() || undefined;
const hasKey = async (ctx: Ctx, workspaceId: string) => !!siteKey(ctx) || ownKey(ctx, workspaceId);
/** With the site's key everyone shares one allowance, so each workspace gets a fair part. */
const SHARED_PER_DAY = 4;
async function needKey(ctx: Ctx, workspaceId: string) {
  if (!(await hasKey(ctx, workspaceId))) throw badRequest('Add your free Google AI key first');
}

const show = (v: any) => ({
  id: v.id, seriesId: v.series_id, status: v.status, progress: v.progress, title: v.title ?? v.request.topic ?? 'Choosing a topic', mediaId: v.media_id, postId: v.post_id,
  publishAt: v.publish_at ? new Date(v.publish_at).toISOString() : null, note: v.note, error: v.error, createdAt: new Date(v.created_at).toISOString(),
  sources: (v.sources ?? []) as Source[], script: (v.lines ?? []) as string[],
});

export async function listVideos(ctx: Ctx, workspaceId: string) {
  const rows = await ctx.db.many(
    `select id, series_id, status, progress, title, request, media_id, post_id, publish_at, note, error, created_at,
        coalesce(work->'research'->'sources', work->'plan'->'sources') as sources, jsonb_path_query_array(coalesce(work->'plan', work->'script'), '$.scenes[*].say') as lines
       from videos where workspace_id = $1 order by created_at desc, publish_at desc limit 60`, [workspaceId]);
  return rows.map(v => ({ ...show(v), url: v.media_id ? signedUrl(ctx, v.media_id) : null }));
}

export async function videoSetup(ctx: Ctx, workspaceId: string) {
  const own = await ownKey(ctx, workspaceId);
  return { hasKey: own || !!siteKey(ctx), ownKey: own, localVoice: localVoiceAvailable() };
}

/** Asks the smallest possible question, so a wrong key is noticed now and not tomorrow morning. */
export async function testKey(ctx: Ctx, key: string) {
  try { await ask(ctx, key.trim(), 'Reply with the word ready.'); }
  catch (e) {
    if (e instanceof GeminiError && e.status === 429) return;
    if (e instanceof GeminiError) throw new AppError(400, 'ai_key', e.message);
    throw e;
  }
}

async function add(ctx: Ctx, actor: Actor, request: unknown, work: Work, title: string | null) {
  const waiting = await ctx.db.one(`select count(*)::int as n from videos where workspace_id = $1 and status not in ('ready', 'failed')`, [actor.workspaceId]);
  if (waiting!.n >= MAX_WAITING) throw conflict('Many videos are waiting already. Let some finish first');
  if (siteKey(ctx) && !(await ownKey(ctx, actor.workspaceId))) {
    const today = await ctx.db.one('select count(*)::int as n from videos where workspace_id = $1 and series_id is null and created_at > $2', [actor.workspaceId, new Date(ctx.now().getTime() - 864e5)]);
    if (today!.n >= SHARED_PER_DAY) throw conflict(`You can make ${SHARED_PER_DAY} single videos a day. Add your own free Google AI key to make more`);
  }
  const videoId = id('vid');
  await ctx.db.query('insert into videos (id, workspace_id, created_by, request, work, title, next_try_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$7)',
    [videoId, actor.workspaceId, actor.userId, JSON.stringify(request), JSON.stringify(work), title, ctx.now()]);
  await audit(ctx, actor, 'video.requested', { videoId });
  return { id: videoId };
}

export async function createVideo(ctx: Ctx, actor: Actor, request: VideoRequest) {
  await needKey(ctx, actor.workspaceId);
  return add(ctx, actor, request, { topic: request.topic }, null);
}

/** Films a plan that is already written and drawn, by an assistant or by us. Needs only a voice. */
export async function createFromPlan(ctx: Ctx, actor: Actor, input: { plan: VideoPlan; language?: VideoRequest['language']; voice?: VideoRequest['voice']; handle?: string }) {
  const language = input.language ?? 'indian_english';
  if (!(await hasKey(ctx, actor.workspaceId)) && !(localVoiceAvailable() && /english/.test(language))) throw badRequest('Add your free Google AI key first. It provides the voice');
  for (const [i, s] of input.plan.scenes.entries()) {
    let wrong: string | undefined;
    try { wrong = await agents.problem(cleanSvg(s.draw), cleanSvg(input.plan.art)); } catch (e: any) { wrong = e.message; }
    if (wrong) throw badRequest(`Scene ${i + 1} cannot be used: ${wrong}`);
  }
  return add(ctx, actor, { topic: input.plan.title, language, format: 'auto', voice: input.voice ?? 'Puck', seconds: 60, handle: input.handle ?? '' }, { plan: input.plan }, input.plan.title);
}
/** In Hindi when Google AI can speak it, otherwise in English with this PC's own voice. */
export const createExample = async (ctx: Ctx, actor: Actor) =>
  createFromPlan(ctx, actor, (await hasKey(ctx, actor.workspaceId)) ? { plan: EXAMPLE_HINDI, language: 'hindi' } : { plan: EXAMPLE });

export async function retryVideo(ctx: Ctx, actor: Actor, videoId: string) {
  const r = await ctx.db.query(`update videos set status = 'queued', error = null, attempts = 0, next_try_at = $3, lease_until = null where id = $1 and workspace_id = $2 and status = 'failed'`, [videoId, actor.workspaceId, ctx.now()]);
  if (!r.rowCount) throw notFound('Failed video');
}

export async function deleteVideo(ctx: Ctx, actor: Actor, videoId: string) {
  const r = await ctx.db.query('delete from videos where id = $1 and workspace_id = $2', [videoId, actor.workspaceId]);
  if (!r.rowCount) throw notFound('Video');
  await rm(folder(ctx, videoId), { recursive: true, force: true }).catch(() => undefined);
  await audit(ctx, actor, 'video.deleted', { videoId });
}

// ---- Daily plans ----

export async function listSeries(ctx: Ctx, workspaceId: string) {
  return (await ctx.db.many('select id, name, settings, enabled from video_series where workspace_id = $1 order by created_at', [workspaceId]))
    .map(({ settings: { firstAt: _, ...settings }, ...s }) => ({ ...(settings as VideoSeriesInput), id: s.id as string, name: s.name as string, enabled: s.enabled as boolean }));
}

/** Only an owner or admin: it keeps making, and perhaps publishing, videos without asking. */
export async function createSeries(ctx: Ctx, actor: Actor, input: VideoSeriesInput) {
  requireHuman(actor, 'owner', 'admin');
  await needKey(ctx, actor.workspaceId);
  try { zoned('2026-01-01', '12:00', input.timezone); } catch { throw badRequest('Unknown time zone'); }
  if (new Set(input.times).size !== input.times.length) throw badRequest('Use a different time for each video');
  if (!input.accountIds.length) throw badRequest('Choose at least one account');
  for (const accountId of input.accountIds) {
    const a = await ctx.db.one('select platform from social_accounts where id = $1 and workspace_id = $2', [accountId, actor.workspaceId]);
    if (!a) throw notFound(`Account ${accountId}`);
    if (!PLATFORMS[a.platform as PlatformId].media.maxVideos) throw badRequest(`${PLATFORMS[a.platform as PlatformId].name} does not take videos`);
  }
  const count = await ctx.db.one('select count(*)::int as n from video_series where workspace_id = $1', [actor.workspaceId]);
  if (count!.n >= 10) throw conflict('You can have up to 10 daily plans');
  await fairShare(ctx, actor.workspaceId, input.times.length);
  // The first possible time and the day it starts are fixed now, so the count of videos never shifts later.
  const firstAt = ctx.now().getTime() + SHORTEST_NOTICE_MS;
  const today = localDate(ctx.now().getTime(), input.timezone);
  const saved: Saved = { ...input, times: [...input.times].sort(), startDate: input.startDate && input.startDate > today ? input.startDate : today, firstAt };
  if (Date.parse(saved.startDate!) > ctx.now().getTime() + 366 * 864e5) throw badRequest('Choose a start within a year');
  const seriesId = id('ser');
  await ctx.db.query('insert into video_series (id, workspace_id, name, settings, created_by, created_at) values ($1,$2,$3,$4,$5,$6)', [seriesId, actor.workspaceId, input.name, JSON.stringify(saved), actor.userId, ctx.now()]);
  await audit(ctx, actor, 'video_series.created', { seriesId, mode: input.mode, perDay: input.times.length });
  return { id: seriesId };
}

type Saved = VideoSeriesInput & { firstAt: number };
const localDate = (at: number, timezone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(at);

async function fairShare(ctx: Ctx, workspaceId: string, more: number) {
  if (!siteKey(ctx) || (await ownKey(ctx, workspaceId))) return;
  const running = (await ctx.db.many('select settings from video_series where workspace_id = $1 and enabled', [workspaceId])).reduce((n, s) => n + s.settings.times.length, 0);
  if (running + more > SHARED_PER_DAY) throw conflict(`You can plan ${SHARED_PER_DAY} videos a day in all. Add your own free Google AI key to plan more`);
}

/** Every time this plan makes a video, up to `to`. */
function slots(set: Saved, from: number, to: number): Date[] {
  const out: Date[] = [];
  let made = 0;
  for (let day = Date.parse(`${set.startDate}T12:00:00Z`); day <= to + 2 * 864e5; day += 864e5) {
    for (const time of set.times) {
      const at = zoned(new Date(day).toISOString().slice(0, 10), time, set.timezone);
      if (at.getTime() < set.firstAt) continue;
      if (set.total && made >= set.total) return out;
      made++;
      if (at.getTime() >= from && at.getTime() <= to) out.push(at);
    }
  }
  return out;
}

/** What the calendar shows before there is a post: videos still to be made or being made. */
export async function plannedVideos(ctx: Ctx, workspaceId: string, from: string | undefined, to: string | undefined) {
  const now = ctx.now().getTime();
  const start = Date.parse(from ?? '') || now, end = Math.min(Date.parse(to ?? '') || now + 7 * 864e5, start + 45 * 864e5);
  const out: { at: string; seriesId: string; name: string; genre: string; accountIds: string[]; videoId: string | null; status: string; title: string | null }[] = [];
  for (const s of await ctx.db.many('select id, name, settings from video_series where workspace_id = $1 and enabled', [workspaceId])) {
    const made = new Map((await ctx.db.many('select id, status, title, post_id, publish_at from videos where series_id = $1 and publish_at between $2 and $3', [s.id, new Date(start), new Date(end)]))
      .map(v => [new Date(v.publish_at).getTime(), v]));
    for (const at of slots(s.settings, start, end)) {
      const v = made.get(at.getTime());
      // With a post, the calendar already has it. Without a video, a past time was missed.
      if (v?.post_id || (!v && at.getTime() < now)) continue;
      out.push({ at: at.toISOString(), seriesId: s.id, name: s.name, genre: s.settings.genre, accountIds: s.settings.accountIds, videoId: v?.id ?? null, status: v?.status ?? 'planned', title: v?.title ?? null });
    }
  }
  return out;
}

export async function switchSeries(ctx: Ctx, actor: Actor, seriesId: string, enabled: boolean) {
  requireHuman(actor, 'owner', 'admin');
  if (enabled) {
    const s = await ctx.db.one('select settings from video_series where id = $1 and workspace_id = $2 and not enabled', [seriesId, actor.workspaceId]);
    if (s) await fairShare(ctx, actor.workspaceId, s.settings.times.length);
  }
  const r = await ctx.db.query('update video_series set enabled = $3 where id = $1 and workspace_id = $2', [seriesId, actor.workspaceId, enabled]);
  if (!r.rowCount) throw notFound('Daily plan');
  if (!enabled) await dropWaiting(ctx, seriesId);
  await audit(ctx, actor, enabled ? 'video_series.started' : 'video_series.stopped', { seriesId });
}

export async function deleteSeries(ctx: Ctx, actor: Actor, seriesId: string) {
  requireHuman(actor, 'owner', 'admin');
  if (!(await ctx.db.one('select 1 from video_series where id = $1 and workspace_id = $2', [seriesId, actor.workspaceId]))) throw notFound('Daily plan');
  await dropWaiting(ctx, seriesId);
  await ctx.db.query('delete from video_series where id = $1 and workspace_id = $2', [seriesId, actor.workspaceId]);
  await audit(ctx, actor, 'video_series.deleted', { seriesId });
}
/** Videos not finished yet belong to the plan, so stopping it stops them too. */
const dropWaiting = (ctx: Ctx, seriesId: string) => ctx.db.query(`delete from videos where series_id = $1 and status <> 'ready'`, [seriesId]);

/** The moment a clock in `timezone` shows this date and time. */
export function zoned(date: string, time: string, timezone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'medium' });
  const shown = (t: number) => Date.parse(`${format.format(t).replace(' ', 'T')}Z`);
  let at = wanted - (shown(wanted) - wanted);
  at += wanted - shown(at);
  return new Date(at);
}

/** Adds the videos that are due within the next hours. The unique pair of plan and time prevents doubles. */
export async function planVideos(ctx: Ctx) {
  const now = ctx.now().getTime();
  for (const s of await ctx.db.many('select * from video_series where enabled')) {
    const { language, format, voice, tone, music, seconds, handle } = s.settings as Saved;
    for (const at of slots(s.settings, now + SHORTEST_NOTICE_MS, now + AHEAD_MS)) {
      await ctx.db.query(
        `insert into videos (id, workspace_id, series_id, created_by, request, publish_at, next_try_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$7) on conflict (series_id, publish_at) do nothing`,
        [id('vid'), s.workspace_id, s.id, s.created_by, JSON.stringify({ language, format, voice, tone, music, seconds, handle }), at, ctx.now()]);
    }
  }
}

// ---- Making one ----

const folder = (ctx: Ctx, videoId: string) => join(ctx.config.dataDir, 'videos', videoId);
class Gone extends Error {}

/** Takes the most urgent video and works on it to the end. One at a time, because filming uses the whole machine. */
export async function workVideos(ctx: Ctx, storage: Storage): Promise<boolean> {
  const now = ctx.now();
  const v = await ctx.db.one(
    `update videos set lease_until = $2, attempts = attempts + 1, error = null where id = (
       select id from videos where status not in ('ready', 'failed') and next_try_at <= $1 and (lease_until is null or lease_until < $1)
        order by coalesce(publish_at, created_at) limit 1 for update skip locked) returning *`, [now, new Date(now.getTime() + LEASE_MS)]);
  if (!v) return false;
  const beat = setInterval(() => { void ctx.db.query('update videos set lease_until = $2 where id = $1', [v.id, new Date(ctx.now().getTime() + LEASE_MS)]).catch(() => undefined); }, 60_000);
  beat.unref();
  try { await make(ctx, storage, v); }
  catch (e: any) {
    if (e instanceof Gone) return true;
    const wait = !(e instanceof GeminiError) ? v.attempts < 3 : e.retry && v.attempts < MAX_ATTEMPTS;
    // A used-up allowance comes back slowly, anything else is worth trying again soon.
    const minutes = e instanceof GeminiError && e.status === 429 ? Math.min(180, 15 * v.attempts) : 2;
    await ctx.db.query('update videos set status = $2, error = $3, next_try_at = $4, lease_until = null where id = $1',
      [v.id, wait ? v.status : 'failed', String(e.message).slice(0, 500), new Date(ctx.now().getTime() + minutes * 60_000)]);
    if (!wait) await emit(ctx, v.workspace_id, 'video.failed', { videoId: v.id });
  } finally { clearInterval(beat); }
  return true;
}

async function make(ctx: Ctx, storage: Storage, v: any) {
  const work: Work = v.work;
  const request = v.request as VideoRequest;
  const actor = await maker(ctx, v);
  const save = async (status: string, progress: number) => {
    const r = await ctx.db.query('update videos set work = $2, status = $3, progress = $4, title = $5 where id = $1',
      [v.id, JSON.stringify(work), status, progress, work.plan?.title ?? work.script?.title ?? work.topic ?? null]);
    // Deleted while we worked on it.
    if (!r.rowCount) throw new Gone();
    v.status = status;
  };
  const key = (await ownKey(ctx, v.workspace_id)) ? (await load(ctx, v.workspace_id, 'gemini')).key : siteKey(ctx);
  const series = v.series_id ? (await ctx.db.one('select settings from video_series where id = $1', [v.series_id]))?.settings as VideoSeriesInput | undefined : undefined;

  if (!v.media_id) {
    if (!work.plan) {
      if (!key) throw new GeminiError('Add your free Google AI key first', 0, false);
      await write(ctx, key, v, work, request, series, save);
    }
    const plan = work.plan!;
    const dir = folder(ctx, v.id);
    await mkdir(dir, { recursive: true });
    await save('speaking', 70);
    const ffmpeg = ctx.config.ffmpegPath ?? 'ffmpeg';
    const voices = await voiceFor(ctx, key, dir, ffmpeg, plan, request);
    await save('filming', 75);
    const devanagari = process.platform === 'win32' && !/english|hinglish/.test(request.language);
    const { file } = await film(plan, voices, {
      ffmpeg, dir, handle: request.handle, music: !!request.music, font: process.platform !== 'win32' ? 'Noto Sans' : devanagari ? 'Nirmala UI' : 'Segoe UI',
      seed: [...String(v.id)].reduce((n, c) => n + c.charCodeAt(0), 0) % 4, onProgress: p => save('filming', 75 + Math.round(p * 23)),
    });
    const media = await upload(ctx, storage, actor, `${plan.title.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').toLowerCase()}.mp4`, await readFile(file), 'Videos');
    v.media_id = media.id;
    await ctx.db.query('update videos set media_id = $2 where id = $1', [v.id, media.id]);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  let note = work.unchecked ? 'No web sources were available for this one. Check its facts before it goes out.' : null;
  if (series && v.publish_at && !v.post_id) {
    // Marked first. If we stop half way it is never posted a second time.
    if (work.posting) note = 'The video is ready, but PulseGrid stopped while adding the post. Look in Posts before adding it yourself.';
    else {
      work.posting = true;
      await save('filming', 99);
      try { note = [await addPost(ctx, actor, v, work.plan!, series, !!work.unchecked), note].filter(Boolean).join(' ') || null; }
      catch (e: any) { note = `The video is ready, but the post was not added: ${e.message}`; }
    }
  }
  await ctx.db.query(`update videos set status = 'ready', progress = 100, note = $2, error = null, lease_until = null, work = $3, title = $4 where id = $1`, [v.id, note?.slice(0, 500) ?? null, JSON.stringify(work), work.plan!.title]);
  await emit(ctx, v.workspace_id, 'video.ready', { videoId: v.id, mediaId: v.media_id });
}

async function maker(ctx: Ctx, v: any): Promise<Actor> {
  const member = await ctx.db.one('select role from workspace_members where workspace_id = $1 and user_id = $2', [v.workspace_id, v.created_by]);
  if (!member || member.role === 'viewer') throw new GeminiError('The person who asked for this video no longer has access', 0, false);
  return { type: 'user', id: v.created_by, userId: v.created_by, workspaceId: v.workspace_id, role: member.role, scopes: ['read', 'draft', 'publish', 'media'] };
}

async function write(ctx: Ctx, key: string, v: any, work: Work, request: VideoRequest, series: VideoSeriesInput | undefined, save: (status: string, progress: number) => Promise<void>) {
  if (!work.topic) {
    if (!series) throw new GeminiError('This video has no topic', 0, false);
    await save('researching', 2);
    const earlier = await ctx.db.many(`select work->>'topic' as topic from videos where workspace_id = $1 and work->>'topic' is not null order by created_at desc limit 80`, [v.workspace_id]);
    work.topic = await agents.pickTopic(ctx, key, series, earlier.map(r => r.topic));
  }
  const r = { ...request, topic: work.topic };
  if (!work.research) { await save('researching', 5); work.research = await agents.research(ctx, key, r.topic); work.unchecked = !work.research.sources.length; }
  if (!work.script) { await save('writing', 14); work.script = await agents.write(ctx, key, r, work.research.notes); }
  if (!work.checked) { await save('checking', 22); work.script = await agents.check(ctx, key, r, work.research.notes, work.script); work.checked = true; }
  const script = work.script;
  if (!work.art) { await save('drawing', 28); work.art = await agents.drawArt(ctx, key, script); }

  const draws = (work.draws ??= {}), tries = (work.tries ??= {});
  const notes: Record<number, string> = {};
  const drawAll = async (from: number, to: number) => {
    for (;;) {
      const todo = script.scenes.map((_, i) => i).filter(i => !draws[i]).slice(0, 3);
      if (!todo.length) return;
      await save('drawing', from + Math.round(((script.scenes.length - script.scenes.filter((_, i) => !draws[i]).length) / script.scenes.length) * (to - from)));
      const done = await agents.drawScenes(ctx, key, script, work.art!, todo, notes);
      for (const i of todo) {
        const wrong = done[i] ? await agents.problem(done[i]!, work.art!) : 'it was missing';
        if (!wrong) { draws[i] = done[i]!; continue; }
        notes[i] = wrong;
        tries[i] = (tries[i] ?? 0) + 1;
        // After three tries hold the picture before it, which keeps the story going.
        if (tries[i]! >= 3) {
          const near = draws[i - 1] ?? Object.values(draws)[0];
          if (!near) throw new GeminiError('The drawings did not work out', 200, true);
          draws[i] = near;
        }
      }
    }
  };
  await drawAll(32, 60);
  const plan = () => videoPlanSchema.parse({
    title: script.title, kicker: script.kicker, description: script.description, hashtags: script.hashtags, sources: work.research!.sources, art: work.art,
    cover: Math.floor(script.scenes.length * 0.7), scenes: script.scenes.map((s, i) => ({ say: s.say, key: s.key, camera: s.camera, draw: draws[i] })),
  });
  if (!work.reviewed) {
    await save('drawing', 62);
    try {
      const fixes = await agents.review(ctx, key, plan());
      const before = { ...draws };
      for (const [i, why] of Object.entries(fixes)) { delete draws[Number(i)]; notes[Number(i)] = why; tries[Number(i)] = 1; }
      try { await drawAll(63, 68); } catch (e) { if (e instanceof Gone) throw e; for (const i of Object.keys(before)) draws[Number(i)] ??= before[Number(i)]!; }
    } catch (e) { if (e instanceof Gone) throw e; /* The review is a bonus: the drawings already passed the basic checks. */ }
    work.reviewed = true;
  }
  work.plan = plan();
  // The plan holds these now.
  delete work.art; delete work.draws; delete work.tries;
  await save('speaking', 69);
}

async function voiceFor(ctx: Ctx, key: string | undefined, dir: string, ffmpeg: string, plan: VideoPlan, request: VideoRequest): Promise<Float32Array[]> {
  const says = plan.scenes.map(s => s.say);
  if (!key) {
    if (!localVoiceAvailable() || !/english/.test(request.language)) throw new GeminiError('Add your free Google AI key for a voice in this language', 0, false);
    return Promise.all((await localVoice(dir, says, ['Puck', 'Charon', 'Fenrir', 'Orus'].includes(request.voice))).map(b => readVoice(ffmpeg, b)));
  }
  // One request for the whole script sounds more natural and uses little of the free allowance. Kept, so a failed filming does not ask again.
  const kept = join(dir, 'voice.wav');
  const data = await readFile(kept).catch(() => undefined) ?? await speak(ctx, key, says.join('\n<short pause>\n'), request.voice, VIDEO_TONES[request.tone ?? 'curious'].style);
  await writeFile(kept, data);
  try { return splitVoice(await readVoice(ffmpeg, data), says.map(s => [...s].length + 6)); }
  catch (e: any) { await rm(kept, { force: true }); throw new GeminiError(e.message, 200, true); }
}

async function addPost(ctx: Ctx, actor: Actor, v: any, plan: VideoPlan, series: VideoSeriesInput, unchecked: boolean): Promise<string | null> {
  const accounts = (await ctx.db.many('select id, platform from social_accounts where workspace_id = $1', [v.workspace_id])).filter(a => series.accountIds.includes(a.id));
  if (!accounts.length) throw new Error('none of the chosen accounts is connected any more');
  const tags = plan.hashtags.map(h => `#${h}`).join(' ');
  const room = Math.min(...accounts.map(a => PLATFORMS[a.platform as PlatformId].textLimit));
  const text = [plan.description || plan.title, tags].filter(Boolean).join('\n\n');
  const sources = plan.sources.slice(0, 4).map(s => s.url).filter(u => u.length < 200).join('\n');
  const full = sources && [...text].length + sources.length + 12 <= room ? `${text}\n\nSources:\n${sources}` : [...text].slice(0, room).join('');
  const title = [plan.title, plan.kicker].filter(Boolean).join(': ').slice(0, 100);
  const now = ctx.now().getTime();
  const due = new Date(v.publish_at).getTime();
  const at = new Date(Math.max(due, now + 5 * 60_000));
  const post = await createPost(ctx, actor, {
    text: full, mediaIds: [v.media_id], scheduledAt: at.toISOString(), timezone: series.timezone,
    targets: accounts.map(a => {
      const fields = PLATFORMS[a.platform as PlatformId].overrides.map(o => o.name);
      return { accountId: a.id, overrides: { ...(fields.includes('title') ? { title } : {}), ...(a.platform === 'youtube' ? { privacy: 'public' } : {}) } };
    }),
  } as any);
  await ctx.db.query('update videos set post_id = $2 where id = $1', [v.id, post.id]);
  if (series.mode === 'publish' && !unchecked && now < due + 6 * 3600_000) {
    const out = await publishPost(ctx, actor, post.id, at);
    return out.approvalRequired ? 'Waiting in Approvals.' : null;
  }
  await submitForApproval(ctx, actor, post.id);
  return 'Waiting in Approvals.';
}

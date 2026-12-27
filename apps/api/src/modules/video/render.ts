// Turns a finished plan and its recordings into an MP4 with ffmpeg.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { VIDEO_H, VIDEO_W, type VideoPlan } from '@pulsegrid/shared';
import { captionFile, lines } from './captions.ts';
import { cleanSvg, pixels, pose, titleCard, view, wrapSvg } from './draw.ts';
import { fromPcm, mix, RATE, trimQuiet, wav } from './sound.ts';

/** Drawings move 15 times a second, as hand-drawn animation does, inside a 30 frame video. */
const DRAW_FPS = 15;
const CARD = 1.1;

export function run(cmd: string, args: string[], opts: { cwd?: string; input?: Buffer; timeoutMs?: number } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, timeout: opts.timeoutMs ?? 120_000 });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => { err = (err + d).slice(-2000); });
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} failed: ${err.trim().split('\n').slice(-3).join(' ')}`))));
    p.stdin.on('error', () => undefined);
    p.stdin.end(opts.input);
  });
}

/** Any recording to our own sample rate, with the silence at its ends removed. */
export async function readVoice(ffmpeg: string, data: Buffer): Promise<Float32Array> {
  const s = trimQuiet(fromPcm(await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { input: data })));
  if (s.length < RATE * 0.15) throw new Error('A recording came back silent');
  return s;
}

export interface FilmOptions { ffmpeg: string; dir: string; font: string; handle: string; music?: boolean; seed?: number; threads?: number; onProgress?: (done: number) => Promise<void> | void }

export async function film(plan: VideoPlan, voices: Float32Array[], o: FilmOptions): Promise<{ file: string; seconds: number }> {
  if (voices.length !== plan.scenes.length) throw new Error('Every scene needs a recording');
  const art = cleanSvg(plan.art);
  const drawings = plan.scenes.map(s => cleanSvg(s.draw));
  const { audio, cues, seconds } = mix(voices, CARD, o.music, o.seed);
  await writeFile(join(o.dir, 'sound.wav'), wav(audio));
  await writeFile(join(o.dir, 'captions.ass'), captionFile(lines(plan.scenes, cues), { font: o.font, handle: o.handle, from: CARD, to: seconds }));

  const cover = Math.min(plan.cover, drawings.length - 1);
  const card = titleCard(plan, o.handle);
  const total = Math.round(seconds * DRAW_FPS);
  const frame = (n: number) => {
    const t = n / DRAW_FPS;
    // The card shows a settled drawing, so parts that arrive late are already there.
    if (t < CARD) return pixels(wrapSvg(`<g>${pose(drawings[cover]!, 6 + t)}</g>${card}`, pose(art, t), [0, 0, VIDEO_W, VIDEO_H]));
    const i = Math.max(0, cues.findLastIndex(c => c.start <= t + 1e-6));
    const local = t - cues[i]!.start;
    return pixels(wrapSvg(pose(drawings[i]!, local), pose(art, local), view(plan.scenes[i]!.camera, local / (cues[i]!.end - cues[i]!.start), local)));
  };

  const file = join(o.dir, 'video.mp4');
  const ff = spawn(o.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${VIDEO_W}x${VIDEO_H}`, '-r', String(DRAW_FPS), '-i', 'pipe:0', '-i', 'sound.wav',
    '-vf', 'fps=30,ass=captions.ass,format=yuv420p', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-ar', '48000',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '10M', '-bufsize', '20M', '-c:a', 'aac', '-b:a', '160k',
    '-threads', String(o.threads ?? 2), '-movflags', '+faststart', '-shortest', 'video.mp4'], { cwd: o.dir, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', d => { err = (err + d).slice(-2000); });
  ff.stdin.on('error', () => undefined);
  const closed = new Promise<number | null>((resolve, reject) => { ff.on('close', resolve); ff.on('error', reject); });
  closed.catch(() => undefined);

  try {
    const ahead: Promise<Buffer>[] = [];
    const width = Math.max(2, o.threads ?? 2);
    for (let n = 0, next = 0; n < total; n++) {
      while (next < total && ahead.length < width) { const p = frame(next++); p.catch(() => undefined); ahead.push(p); }
      const data = await ahead.shift()!;
      if (ff.exitCode !== null) break;
      if (!ff.stdin.write(data)) await Promise.race([once(ff.stdin, 'drain'), closed]);
      if (n % 30 === 0) await o.onProgress?.(n / total);
    }
    ff.stdin.end();
    const code = await closed;
    if (code !== 0) throw new Error(`The video could not be put together: ${err.trim().split('\n').slice(-3).join(' ')}`);
  } catch (e) {
    ff.kill();
    throw e;
  }
  await rm(join(o.dir, 'sound.wav'), { force: true });
  return { file, seconds };
}

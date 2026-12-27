// Sound for videos: reads and joins voice recordings, and makes the music and effects, so no outside audio is needed.
export const RATE = 48_000;

/** 16-bit mono samples as numbers from -1 to 1. */
export function fromPcm(b: Buffer): Float32Array {
  const out = new Float32Array(b.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2) / 32768;
  return out;
}

/** Cuts the quiet at both ends, leaving a breath, so sentences follow each other at the pace of speech. */
export function trimQuiet(s: Float32Array, keep = 0.04): Float32Array {
  const loud = (v: number) => Math.abs(v) > 0.012;
  let a = 0, b = s.length - 1;
  while (a < b && !loud(s[a]!)) a++;
  while (b > a && !loud(s[b]!)) b--;
  return s.slice(Math.max(0, a - keep * RATE), Math.min(s.length, b + keep * 2 * RATE));
}

export function wav(s: Float32Array): Buffer {
  const b = Buffer.alloc(44 + s.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + s.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(s.length * 2, 40);
  for (let i = 0; i < s.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s[i]!)) * 32767), 44 + i * 2);
  return b;
}

const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];

/** A quiet plucked loop with a soft beat, written here so nobody else owns the music. */
export function music(seconds: number, seed = 0): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * RATE));
  const beat = 60 / 104;
  const add = (at: number, length: number, fn: (t: number) => number) => {
    const from = Math.floor(at * RATE), n = Math.floor(length * RATE);
    for (let i = 0; i < n && from + i < out.length; i++) out[from + i]! += fn(i / RATE);
  };
  for (let k = 0; k * beat * 0.5 < seconds; k++) {
    const at = k * beat * 0.5;
    const chord = CHORDS[(Math.floor(k / 8) + seed) % 4]!;
    const freq = hz(chord[[0, 2, 1, 2, 0, 1, 2, 1][k % 8]!]! + 12);
    add(at, 0.5, t => 0.2 * Math.exp(-7 * t) * (Math.sin(2 * Math.PI * freq * t) + 0.35 * Math.sin(4 * Math.PI * freq * t)));
    if (k % 8 === 0) add(at, beat * 4, t => 0.13 * Math.min(1, t * 6) * Math.exp(-0.7 * t) * Math.sin(2 * Math.PI * hz(chord[0]! - 12) * t));
    if (k % 4 === 0) add(at, 0.22, t => 0.4 * Math.exp(-16 * t) * Math.sin(2 * Math.PI * (48 * t + 5 * (1 - Math.exp(-30 * t)))));
    if (k % 4 === 2) { let r = k + 1; add(at, 0.07, t => { r = (r * 16807) % 2147483647; return 0.07 * Math.exp(-55 * t) * (r / 1073741823 - 1); }); }
  }
  return out;
}

/** A short rising breath of air for a change of picture. */
export function whoosh(): Float32Array {
  const n = Math.floor(0.28 * RATE), out = new Float32Array(n);
  let low = 0, r = 7;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    r = (r * 16807) % 2147483647;
    low += (r / 1073741823 - 1 - low) * (0.03 + 0.22 * p);
    out[i] = low * Math.sin(Math.PI * p) ** 2 * 0.5;
  }
  return out;
}

export interface Cue { start: number; voiceStart: number; voiceEnd: number; end: number }
export const LEAD = 0.06;
export const GAP = 0.2;

/** Places each recording after the last and mixes everything under it. */
export function mix(voices: Float32Array[], cardSeconds: number, withMusic = false, seed = 0): { audio: Float32Array; cues: Cue[]; seconds: number } {
  const cues: Cue[] = [];
  let at = cardSeconds;
  for (const v of voices) {
    const voiceStart = at + LEAD, voiceEnd = voiceStart + v.length / RATE;
    const end = Math.max(voiceEnd + GAP, at + 1);
    cues.push({ start: at, voiceStart, voiceEnd, end });
    at = end;
  }
  const seconds = at + 0.6;
  cues.at(-1)!.end = seconds;
  const audio = withMusic ? music(seconds, seed) : new Float32Array(Math.ceil(seconds * RATE));
  const fade = RATE * 1.2;
  for (let i = 0; i < audio.length; i++) audio[i]! *= 0.2 * Math.min(1, (audio.length - i) / fade);
  const air = whoosh();
  voices.forEach((v, k) => {
    const from = Math.floor(cues[k]!.voiceStart * RATE);
    for (let i = 0; i < v.length && from + i < audio.length; i++) audio[from + i]! += v[i]! * 0.85;
    const cut = Math.max(0, Math.floor((cues[k]!.start - 0.14) * RATE));
    for (let i = 0; i < air.length && cut + i < audio.length; i++) audio[cut + i]! += air[i]! * 0.35;
  });
  return { audio, cues, seconds };
}

/** Cuts one long recording into its lines. Looks for real pauses near where each line should end. */
export function splitVoice(s: Float32Array, lengths: number[]): Float32Array[] {
  if (lengths.length === 1) return [trimQuiet(s)];
  const whole = trimQuiet(s, 0.1);
  const step = Math.floor(RATE / 100);
  const level: number[] = [];
  for (let i = 0; i + step <= whole.length; i += step) {
    let sum = 0;
    for (let j = i; j < i + step; j++) sum += whole[j]! ** 2;
    level.push(Math.sqrt(sum / step));
  }
  const loud = [...level].sort((a, b) => a - b)[Math.floor(level.length * 0.8)] ?? 0;
  const pauses: { at: number; length: number }[] = [];
  for (let i = 0, from = -1; i <= level.length; i++) {
    const quiet = i < level.length && level[i]! < loud * 0.12;
    if (quiet && from < 0) from = i;
    if (!quiet && from >= 0) { if (i - from >= 6 && from > 0 && i < level.length) pauses.push({ at: (from + i) / 2, length: i - from }); from = -1; }
  }
  const cuts = lengths.length - 1;
  if (pauses.length < cuts) throw new Error('The voice ran the lines together');
  const total = lengths.reduce((a, b) => a + b, 0);
  let sum = 0;
  const expected = lengths.slice(0, -1).map(n => ((sum += n) / total) * level.length);
  // Best set of pauses in order: long ones close to the expected place.
  const cost = (c: number, p: number) => Math.abs(pauses[p]!.at - expected[c]!) / 100 - Math.min(pauses[p]!.length, 70) / 20;
  const best = Array.from({ length: cuts }, () => new Float64Array(pauses.length).fill(Infinity));
  const back = Array.from({ length: cuts }, () => new Int32Array(pauses.length).fill(-1));
  for (let c = 0; c < cuts; c++) {
    let low = c ? Infinity : 0, lowAt = -1;
    for (let p = 0; p < pauses.length; p++) {
      if (c && p && best[c - 1]![p - 1]! < low) { low = best[c - 1]![p - 1]!; lowAt = p - 1; }
      best[c]![p] = low + cost(c, p); back[c]![p] = lowAt;
    }
  }
  const chosen: number[] = [];
  let p = best[cuts - 1]!.indexOf(Math.min(...best[cuts - 1]!));
  for (let c = cuts - 1; c >= 0; c--) { chosen.unshift(pauses[p]!.at); p = back[c]![p]!; }
  const edges = [0, ...chosen.map(a => Math.round(a * step)), whole.length];
  return lengths.map((_, i) => trimQuiet(whole.slice(edges[i], edges[i + 1])));
}

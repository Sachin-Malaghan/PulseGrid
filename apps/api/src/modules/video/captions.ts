// Captions that follow the voice a few words at a time, with the important word coloured.
import type { VideoScene } from '@pulsegrid/shared';
import type { Cue } from './sound.ts';

const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
/** Longer words take longer to say, and punctuation is a pause. */
const weight = (w: string) => 1.6 + [...bare(w)].length + (/[.!?।]$/.test(w) ? 4 : /[,;:…—-]$/.test(w) ? 2 : 0);

export interface Line { words: { text: string; at: number; key: boolean }[]; from: number; to: number }

export function lines(scenes: Pick<VideoScene, 'say' | 'key'>[], cues: Cue[]): Line[] {
  const out: Line[] = [];
  scenes.forEach((s, i) => {
    const cue = cues[i]!;
    const words = s.say.split(/\s+/).filter(Boolean);
    const total = words.reduce((n, w) => n + weight(w), 0);
    const keys = new Set(s.key.flatMap(k => k.split(/\s+/)).map(bare).filter(Boolean));
    let spent = 0;
    let line: Line | undefined;
    for (const text of words) {
      const at = cue.voiceStart + (cue.voiceEnd - cue.voiceStart) * (spent / total);
      spent += weight(text);
      const length = line?.words.reduce((n, w) => n + [...w.text].length + 1, 0) ?? 0;
      if (!line || line.words.length >= 5 || length + [...text].length > 26 || /[.!?।,;:—]$/.test(line.words.at(-1)!.text)) {
        if (line) line.to = at;
        line = { words: [], from: at, to: cue.end };
        out.push(line);
      }
      line.words.push({ text, at, key: keys.has(bare(text)) });
    }
  });
  return out;
}

const stamp = (s: number) => {
  const c = Math.max(0, Math.round(s * 100));
  return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`;
};
// Braces and backslashes are commands in this format.
const plain = (s: string) => s.replace(/[{}\\\r\n]/g, '');

export function captionFile(all: Line[], opts: { font: string; handle: string; from: number; to: number }): string {
  const events: string[] = [];
  for (const line of all) {
    line.words.forEach((w, n) => {
      const until = line.words[n + 1]?.at ?? line.to;
      const text = line.words.map((x, k) => {
        const colour = x.key ? '\\c&H30D5FF&' : '\\c&HFFFFFF&';
        // Words not said yet hold their place, so the line does not jump.
        return `{${colour}\\alpha&H${k > n ? 'FF' : '00'}&${k === n ? '\\fad(70,0)' : ''}}${plain(x.text)}`;
      }).join(' ');
      events.push(`Dialogue: 1,${stamp(w.at)},${stamp(until)},Say,,0,0,0,,${text.replace(/\\fad\(70,0\)/g, '')}`);
    });
  }
  if (opts.handle) events.push(`Dialogue: 0,${stamp(opts.from)},${stamp(opts.to)},Name,,0,0,0,,${plain(opts.handle)}`);
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Say,${opts.font},92,&H00FFFFFF,&H00FFFFFF,&H00201008,&H78000000,-1,0,0,0,100,100,0,0,1,6,4,8,90,90,300,1
Style: Name,${opts.font},34,&H50FFFFFF,&H50FFFFFF,&H90000000,&H90000000,0,0,0,0,100,100,0,0,1,2,0,9,60,60,210,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

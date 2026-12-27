// Pictures for videos: checks drawings, moves their parts, and moves the camera. Everything is SVG, so it costs nothing.
import sharp from 'sharp';
import { VIDEO_H as H, VIDEO_W as W, type VideoPlan } from '@pulsegrid/shared';

const TAGS = new Set(['g', 'defs', 'symbol', 'use', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask']);
const MAX_USES = 80;

/** Keeps only plain shapes. A drawing can come from a model or an outside assistant, so nothing in it may load a file or an address. */
export function cleanSvg(raw: string): string {
  const s = raw.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>/g, '').replace(/<(script|style|foreignObject|filter|image)\b[\s\S]*?(<\/\1>|\/>)/gi, '');
  let out = '', last = 0;
  const open: string[] = [];
  const text = (t: string) => (open.at(-1) === 'text' || open.at(-1) === 'tspan' ? t.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, '&amp;').replace(/[<>]/g, '') : '');
  for (const m of s.matchAll(/<(\/?)([a-zA-Z]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g)) {
    out += text(s.slice(last, m.index));
    last = m.index + m[0].length;
    const [, closing, tag, attrs, self] = m as unknown as [string, string, string, string, string];
    if (!TAGS.has(tag)) continue;
    if (closing) {
      // Close whatever was left open inside, so one missing end tag does not lose the picture.
      const at = open.lastIndexOf(tag);
      if (at >= 0) while (open.length > at) out += `</${open.pop()}>`;
      continue;
    }
    let kept = '';
    const seen = new Set<string>();
    for (const [, name, a, b] of attrs.matchAll(/([\w:-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g)) {
      const value = (a ?? b ?? '').replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, '&amp;').replace(/"/g, '&quot;');
      const key = name === 'xlink:href' ? 'href' : name!;
      if (/^on|:/i.test(key) || seen.has(key)) continue;
      if (key === 'href' ? !value.startsWith('#') : /url\((?!\s*#)|@import|expression/i.test(value)) continue;
      seen.add(key);
      kept += ` ${key}="${value}"`;
    }
    out += `<${tag}${kept}${self ? '/' : ''}>`;
    if (!self) open.push(tag);
  }
  while (open.length) out += `</${open.pop()}>`;
  if ((out.match(/<use\b/g)?.length ?? 0) > MAX_USES) throw new Error('The drawing repeats too many shapes');
  return out;
}

const num = (attrs: string, name: string, fallback: number) => {
  const v = Number(new RegExp(`\\bdata-${name}="([^"]*)"`).exec(attrs)?.[1]);
  return Number.isFinite(v) ? v : fallback;
};
const f = (n: number) => String(Math.round(n * 1000) / 1000);
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const easeOut = (p: number) => 1 - (1 - p) ** 3;
const overshoot = (p: number) => 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2;

/** What each movement does at time `t`. Named in the drawing as data-anim on a group. */
const MOVES: Record<string, (t: number, a: string, at: [number, number]) => { transform?: string; opacity?: number }> = {
  spin: (t, a, [x, y]) => ({ transform: `rotate(${f((num(a, 'speed', 180) * t) % 360)} ${x} ${y})` }),
  sway: (t, a, [x, y]) => ({ transform: `rotate(${f(num(a, 'size', 6) * Math.sin(2 * Math.PI * t * num(a, 'speed', 1)))} ${x} ${y})` }),
  bob: (t, a) => { const s = Math.sin(2 * Math.PI * (t * num(a, 'speed', 1) + num(a, 'offset', 0))); return { transform: `translate(${f(num(a, 'dx', 0) * s)} ${f(num(a, 'dy', 12) * s)})` }; },
  slide: (t, a) => { const p = 1 - easeOut(clamp((t - num(a, 'from', 0)) / num(a, 'dur', 0.6))); return { transform: `translate(${f(num(a, 'dx', 0) * p)} ${f(num(a, 'dy', 0) * p)})` }; },
  leave: (t, a) => { const p = clamp((t - num(a, 'from', 0.5)) / num(a, 'dur', 0.6)) ** 2; return { transform: `translate(${f(num(a, 'dx', 0) * p)} ${f(num(a, 'dy', 0) * p)})` }; },
  drift: (t, a) => {
    const p = (((t * num(a, 'speed', 0.6) + num(a, 'offset', 0)) % 1) + 1) % 1;
    return { transform: `translate(${f(num(a, 'dx', 0) * p)} ${f(num(a, 'dy', -200) * p)})`, opacity: Math.min(1, Math.sin(Math.PI * p) * 1.6) };
  },
  pop: (t, a, [x, y]) => { const p = clamp((t - num(a, 'from', 0)) / num(a, 'dur', 0.35)); return { transform: `translate(${x} ${y}) scale(${f(Math.max(0.001, p ? overshoot(p) : 0))}) translate(${-x} ${-y})` }; },
  fade: (t, a) => ({ opacity: clamp((t - num(a, 'from', 0)) / num(a, 'dur', 0.4)) }),
  vanish: (t, a) => ({ opacity: 1 - clamp((t - num(a, 'from', 0.5)) / num(a, 'dur', 0.4)) }),
  pulse: (t, a, [x, y]) => { const k = 1 + num(a, 'size', 0.08) * Math.sin(2 * Math.PI * (t * num(a, 'speed', 1.5) + num(a, 'offset', 0))); return { transform: `translate(${x} ${y}) scale(${f(k)}) translate(${-x} ${-y})` }; },
  shake: (t, a) => { const k = num(a, 'size', 6), n = Math.round(t * 15); return { transform: `translate(${f(k * Math.sin(n * 12.9))} ${f(k * Math.sin(n * 78.2))})` }; },
};
export const MOVE_NAMES = Object.keys(MOVES);

/** Groups that move get a wrapper value for this moment. A group's own transform is kept and applied first. */
export function pose(svg: string, t: number): string {
  return svg.replace(/<g\b([^>]*\bdata-anim="(\w+)"[^>]*)>/g, (whole, attrs: string, name: string) => {
    const move = MOVES[name];
    if (!move) return whole;
    const [x = 0, y = 0] = (/\bdata-at="([^"]*)"/.exec(attrs)?.[1] ?? `${W / 2} ${H / 2}`).split(/[\s,]+/).map(Number);
    const { transform, opacity } = move(t, attrs, [Number.isFinite(x) ? x : W / 2, Number.isFinite(y) ? y : H / 2]);
    const own = /\stransform="([^"]*)"/.exec(attrs)?.[1] ?? '';
    const rest = attrs.replace(/\s(transform|opacity)="[^"]*"/g, '').replace(/\/\s*$/, '');
    return `<g${rest}${transform || own ? ` transform="${[own, transform].filter(Boolean).join(' ')}"` : ''}${opacity === undefined ? '' : ` opacity="${f(opacity)}"`}>`;
  });
}

/** The part of the canvas the camera sees, `p` (0 to 1) of the way through the scene. */
export function view(camera: string, p: number, t: number): [number, number, number, number] {
  const e = p * p * (3 - 2 * p);
  let zoom = 1.06, dx = 0, dy = 0;
  if (camera === 'push') zoom = 1.02 + 0.16 * e;
  else if (camera === 'pull') zoom = 1.18 - 0.16 * e;
  else if (camera === 'left' || camera === 'right') { zoom = 1.12; dx = (camera === 'left' ? 1 : -1) * (0.5 - e) * 2; }
  else if (camera === 'up' || camera === 'down') { zoom = 1.1; dy = (camera === 'up' ? 1 : -1) * (0.5 - e) * 2; }
  else if (camera === 'shake') { const n = Math.round(t * 15); dx = 0.3 * Math.sin(n * 12.9); dy = 0.3 * Math.sin(n * 78.2); }
  const w = W / zoom, h = H / zoom;
  return [(W - w) / 2 + dx * (W - w) / 2, (H - h) / 2 + dy * (H - h) / 2, w, h];
}

export const wrapSvg = (body: string, art: string, box: readonly number[] = [0, 0, W, H]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${box.map(f).join(' ')}"><defs>${art}</defs>${body}</svg>`;

export const raster = (svg: string) => sharp(Buffer.from(svg)).timeout({ seconds: 30 }).flatten({ background: '#101418' }).removeAlpha();
export const pixels = (svg: string) => raster(svg).raw().toBuffer();

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The opening card: a big title over one of the drawings. */
export function titleCard(plan: Pick<VideoPlan, 'title' | 'kicker'>, handle: string): string {
  const words = plan.title.toUpperCase().split(/\s+/);
  const lines: string[] = [];
  for (const w of words) {
    if (lines.length && `${lines.at(-1)} ${w}`.length <= 11) lines[lines.length - 1] += ` ${w}`;
    else lines.push(w);
  }
  const size = Math.min(230, Math.floor(960 / (0.56 * Math.max(...lines.map(l => [...l].length)))), Math.floor(620 / lines.length));
  const top = 330;
  const font = "Impact, 'Noto Sans', 'Noto Sans Devanagari', 'Nirmala UI', sans-serif";
  const rows = lines.map((l, i) => `<text x="540" y="${top + i * size * 1.05}" text-anchor="middle" font-family="${font}" font-weight="900" font-size="${size}" fill="url(#pgTitle)" stroke="#1a0d04" stroke-width="12" paint-order="stroke">${escape(l)}</text>`).join('');
  const below = top + (lines.length - 1) * size * 1.05;
  return `<defs><linearGradient id="pgTitle" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe9c4"/><stop offset="1" stop-color="#ff8a2b"/></linearGradient>
    <linearGradient id="pgShade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#04110f" stop-opacity=".95"/><stop offset=".42" stop-color="#04110f" stop-opacity=".72"/><stop offset=".62" stop-color="#04110f" stop-opacity="0"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#pgShade)"/>${rows}
    ${plan.kicker ? `<text x="540" y="${below + 105}" text-anchor="middle" font-family="'Segoe UI', 'Noto Sans', 'Noto Sans Devanagari', sans-serif" font-weight="800" font-size="${/[\u0900-\u0DFF]/.test(plan.kicker) ? 62 : 52}" letter-spacing="${/[\u0900-\u0DFF]/.test(plan.kicker) ? 0 : 9}" fill="#fff3dd">${escape(plan.kicker.toUpperCase())}</text>` : ''}
    ${handle ? `<text x="540" y="1800" text-anchor="middle" font-family="'Segoe UI', 'Noto Sans', sans-serif" font-size="34" fill="#fff" opacity=".8">${escape(handle)}</text>` : ''}`;
}

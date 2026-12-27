// The video maker with a stand-in for Google AI. Filming is real.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planVideos, workVideos, zoned } from '../src/modules/videos.ts';
import { captionFile, lines } from '../src/modules/video/captions.ts';
import { cleanSvg, pose } from '../src/modules/video/draw.ts';
import { mix, RATE, splitVoice, wav } from '../src/modules/video/sound.ts';
import { startTestApp, type TestApp } from './helpers.ts';

const SAYS = ['You see a kettle.', 'But why does it sing?', 'Steam rushes through a tiny hole.'];
const tone = (seconds: number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => 0.4 * Math.sin(i / 20));
const join = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const quiet = (seconds: number) => new Float32Array(Math.round(seconds * RATE));

const calls: { step: string; body: any; key: string }[] = [];
let limited: string | undefined;
let searchOff = false;
const scene = "<rect width='1080' height='1920' fill='#19a39a'/><g data-anim='bob' data-dy='20'><circle cx='540' cy='1100' r='300' fill='#c4d0d8'/><rect x='300' y='900' width='90' height='300' fill='#e0452f'/></g><path d='M0 1500 H1080 V1920 H0Z' fill='#e9b872'/><use href='#pot'/>";
const script = { title: 'Singing kettle', kicker: 'why it whistles', description: 'Why kettles sing.', hashtags: ['science'], scenes: SAYS.map(say => ({ say, key: [], picture: 'a kettle', camera: 'push' })) };

const google: typeof fetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith('https://generativelanguage.googleapis.com/')) return fetch(input, init);
  const body = JSON.parse(String(init!.body));
  const key = new Headers(init!.headers).get('x-goog-api-key')!;
  const text = typeof body.input === 'string' ? body.input : body.input[0].content.map((c: any) => c.text ?? '').join(' ');
  const step = body.response_format?.type === 'audio' ? 'voice' : /word ready/.test(text) ? 'test' : /choose topics/.test(text) ? 'topic' : /^Research/.test(text) ? 'research' : /You write vertical/.test(text) ? 'write'
    : /fact checker/.test(text) ? 'check' : /Make the shared shapes/.test(text) ? 'art' : /Draw these scenes/.test(text) ? 'scenes' : 'review';
  calls.push({ step, body, key });
  const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (key.startsWith('wrong')) return reply(400, { error: { message: 'API key not valid' } });
  if (limited === step) return reply(429, { error: { message: 'quota' } });
  if (body.tools && searchOff) return reply(400, { error: { message: 'search needs billing' } });
  const say = (content: unknown) => reply(200, { steps: [{ type: 'thought' }, { type: 'model_output', content: [content] }] });
  if (step === 'voice') return say({ type: 'audio', data: wav(join(quiet(0.3), tone(0.7), quiet(0.5), tone(0.8), quiet(0.5), tone(1.1), quiet(0.2))).toString('base64') });
  const out = {
    test: 'ready', research: 'Steam whistles in a small hole. https://made-up.example', topic: { topic: `Topic ${calls.length}` }, write: script, check: script,
    art: { svg: "<g id='pot'><rect x='200' y='1300' width='80' height='80' fill='#fff'/></g><g id='cup'><rect width='9' height='9'/></g>" },
    scenes: { scenes: [1, 2, 3].map(number => ({ number, svg: scene })) }, review: { fix: [{ number: 2, change: 'Show the hole' }] },
  }[step]!;
  return say({ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out), annotations: body.tools ? [{ type: 'url_citation', url: 'https://example.org/kettle', title: 'Kettles' }] : [] });
};

let t: TestApp;
beforeAll(async () => { t = await startTestApp({}, { fetch: google }); });
afterAll(() => t.close());

const work = () => workVideos(t.services.ctx, t.services.storage);
const steps = () => calls.map(c => c.step);
async function maker() {
  const u = await t.signUp();
  await u.put('/api/v1/tools/gemini', { apiKey: 'test-key-123' });
  return u;
}
const plan = (accountIds: string[], more = {}) => ({ name: 'Kitchen', theme: 'Kitchen science', times: ['09:00', '13:00', '18:00', '21:00'], timezone: 'Asia/Kolkata', accountIds, language: 'english', ...more });

describe('pictures and sound', () => {
  it('removes everything from a drawing that could load or run something', () => {
    const out = cleanSvg(`<script>alert(1)</script><image href="file:///etc/passwd"/><g onclick="x()" data-anim="spin"><use xlink:href="http://evil.example/a.svg#x"/><use href='#pot'/>
      <rect fill="url(http://evil.example)" width="5"/><rect fill="url(#ok)"/><path style="background:url('file:///c:/x')" d="M0 0"/><foreignObject><b>hi</b></foreignObject><text>A & <b>B</b></text>`);
    expect(out).not.toMatch(/script|image|onclick|evil|file:|foreignObject|<b>/);
    expect(out).toContain('href="#pot"');
    expect(out).toContain('url(#ok)');
    expect(out).toContain('A &amp; B');
    expect(out.endsWith('</g>')).toBe(true);
  });
  it('moves the marked groups and keeps their own place', () => {
    expect(pose('<g transform="translate(5 5)" data-anim="spin" data-at="1 2" data-speed="90">', 1)).toContain('transform="translate(5 5) rotate(90 1 2)"');
    expect(pose('<g data-anim="fade" data-from="1">', 0.5)).toContain('opacity="0"');
  });
  it('cuts one recording at the pauses between lines, not at a breath inside one', () => {
    const parts = splitVoice(join(tone(1), quiet(0.12), tone(1), quiet(0.5), tone(1), quiet(0.5), tone(2)), [20, 10, 20]);
    expect(parts.map(p => Math.round(p.length / RATE))).toEqual([2, 1, 2]);
    expect(() => splitVoice(tone(3), [1, 1])).toThrow();
  });
  it('keeps caption commands out of captions', () => {
    const cue = { start: 0, voiceStart: 0, voiceEnd: 2, end: 2.2 };
    const file = captionFile(lines([{ say: 'Hot {\\p1} steam', key: ['steam'] }], [cue]), { font: 'X', handle: '{\\b1}me', from: 0, to: 2 });
    expect(file).not.toContain('\\p1');
    expect(file).not.toContain('\\b1');
    expect(file).toContain('\\c&H30D5FF&');
  });
  it('turns local clock times into moments, summer time included', () => {
    expect(zoned('2026-12-27', '09:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-27T03:30:00.000Z');
    expect(zoned('2026-07-01', '09:00', 'Europe/London').toISOString()).toBe('2026-07-01T08:00:00.000Z');
  });
});

describe('making videos', () => {
  it('needs a key that works, and never shows it', async () => {
    const u = await t.signUp();
    expect((await u.request('POST', '/api/v1/videos', { topic: 'Kettles' })).status).toBe(400);
    expect((await u.request('PUT', '/api/v1/tools/gemini', { apiKey: 'wrong-key-1' })).status).toBe(400);
    expect((await u.get('/api/v1/videos/setup')).hasKey).toBe(false);
    await u.put('/api/v1/tools/gemini', { apiKey: 'test-key-123' });
    expect(JSON.stringify([await u.get('/api/v1/videos/setup'), await u.get('/api/v1/tools')])).not.toContain('test-key');
    expect(JSON.stringify(await t.services.ctx.db.many('select * from workspace_tools'))).not.toContain('test-key');
  });

  it('researches, writes, checks, draws, reviews, speaks and films', async () => {
    const u = await maker();
    await u.post('/api/v1/videos', { topic: 'Why kettles sing', language: 'english', handle: '@me' });
    calls.length = 0;
    expect(await work()).toBe(true);
    const [v] = await u.get('/api/v1/videos');
    expect(v).toMatchObject({ status: 'ready', title: 'Singing kettle', script: SAYS, error: null, note: null });
    // Only the page the search reported, not the address the model wrote.
    expect(v.sources).toEqual([{ title: 'Kettles', url: 'https://example.org/kettle' }]);
    expect(steps()).toEqual(['research', 'write', 'check', 'art', 'scenes', 'review', 'scenes', 'voice']);
    const file = (await u.get('/api/v1/media')).items.find((m: any) => m.id === v.mediaId);
    expect(file.mime ?? file.mimeType).toBe('video/mp4');
    expect(await work()).toBe(false);
  });

  it('waits when the free allowance is used up, then goes on from the same step', async () => {
    const u = await maker();
    await u.post('/api/v1/videos', { topic: 'Kettles again', language: 'english' });
    limited = 'art';
    await work();
    limited = undefined;
    expect((await u.get('/api/v1/videos'))[0]).toMatchObject({ status: 'drawing', error: expect.stringContaining('allowance') });
    expect(await work()).toBe(false);
    t.advance(16 * 60_000);
    calls.length = 0;
    await work();
    expect((await u.get('/api/v1/videos'))[0].status).toBe('ready');
    expect(steps()).not.toContain('research');
  });

  it('speaks the Hindi example in a curious tone, without music', async () => {
    const u = await maker();
    await u.post('/api/v1/videos/example');
    calls.length = 0;
    await work();
    const voice = calls.find(c => c.step === 'voice')!;
    expect(voice.body.input[0].content[0].text).toContain('प्रेशर कुकर');
    expect(voice.body.input[0].content[0].annotations[0].style).toContain('curious');
    expect((await u.get('/api/v1/videos'))[0].title).toBe('प्रेशर कुकर');
    const silent = mix([quiet(1)], 3);
    expect(silent.audio.slice(0, 2 * RATE).every(x => x === 0)).toBe(true);
    await u.del(`/api/v1/videos/${(await u.get('/api/v1/videos'))[0].id}`);
  });

  it('keeps workspaces apart', async () => {
    const a = await maker(), b = await maker();
    const { id } = await a.post('/api/v1/videos', { topic: 'Private topic' });
    expect(await b.get('/api/v1/videos')).toEqual([]);
    expect((await b.request('DELETE', `/api/v1/videos/${id}`)).status).toBe(404);
    expect((await b.request('POST', `/api/v1/videos/${id}/retry`)).status).toBe(404);
    const account = await sandbox(b);
    expect((await a.request('POST', '/api/v1/video-series', plan([account.id]))).status).toBe(404);
    const series = await b.post('/api/v1/video-series', plan([account.id]));
    expect(await a.get('/api/v1/video-series')).toEqual([]);
    expect((await a.request('PUT', `/api/v1/video-series/${series.id}`, { enabled: false })).status).toBe(404);
    expect((await a.request('DELETE', `/api/v1/video-series/${series.id}`)).status).toBe(404);
    await b.del(`/api/v1/video-series/${series.id}`);
    await a.del(`/api/v1/videos/${id}`);
  });
});

describe('daily videos', () => {
  it('puts the chosen number of videos on the calendar and stops there', async () => {
    const u = await maker(), other = await maker();
    const account = await sandbox(u);
    expect((await u.request('POST', '/api/v1/video-series', plan([account.id], { theme: '' }))).status).toBe(400);
    const { id } = await u.post('/api/v1/video-series', plan([account.id], { genre: 'space', theme: '', times: ['18:00', '09:00'], total: 5 }));
    const range = `from=${t.now().toISOString()}&to=${new Date(t.now().getTime() + 30 * 864e5).toISOString()}`;
    const all = await u.get(`/api/v1/videos/planned?${range}`);
    expect(all.length).toBe(5);
    expect(all.map((v: any) => v.at)).toEqual([...all.map((v: any) => v.at)].sort());
    expect(all[0]).toMatchObject({ genre: 'space', status: 'planned', accountIds: [account.id] });
    expect(await other.get(`/api/v1/videos/planned?${range}`)).toEqual([]);
    await planVideos(t.services.ctx);
    calls.length = 0;
    await work();
    expect(JSON.stringify(calls[0]!.body)).toContain('Planets, stars');
    // The finished one is now a post, and no longer a plan.
    expect((await u.get(`/api/v1/videos/planned?${range}`)).length).toBe(4);
    t.advance(10 * 864e5);
    await planVideos(t.services.ctx);
    expect((await u.get('/api/v1/videos')).length).toBeLessThanOrEqual(5);
    await u.del(`/api/v1/video-series/${id}`);
  });

  it('lets people use the site key within a fair share, without showing it', async () => {
    t.services.ctx.config.env_.GEMINI_API_KEY = 'site-key-xyz';
    try {
      const u = await t.signUp();
      const account = await sandbox(u);
      expect(await u.get('/api/v1/videos/setup')).toMatchObject({ hasKey: true, ownKey: false });
      const { id } = await u.post('/api/v1/video-series', plan([account.id], { times: ['09:00', '13:00', '18:00'] }));
      expect((await u.request('POST', '/api/v1/video-series', plan([account.id], { times: ['10:00', '11:00'] }))).status).toBe(409);
      expect(JSON.stringify([await u.get('/api/v1/videos/setup'), await u.get('/api/v1/video-series')])).not.toContain('site-key');
      await u.del(`/api/v1/video-series/${id}`);
    } finally { delete t.services.ctx.config.env_.GEMINI_API_KEY; }
  });

  it('plans each time once, and asks for approval by default', async () => {
    const u = await maker();
    const account = await sandbox(u);
    const { id } = await u.post('/api/v1/video-series', plan([account.id]));
    await planVideos(t.services.ctx);
    await planVideos(t.services.ctx);
    const planned = await u.get('/api/v1/videos');
    expect(planned.length).toBeGreaterThanOrEqual(3);
    expect(planned.length).toBeLessThanOrEqual(4);
    expect(new Set(planned.map((v: any) => v.publishAt)).size).toBe(planned.length);
    calls.length = 0;
    await work();
    const done = (await u.get('/api/v1/videos')).find((v: any) => v.status === 'ready');
    expect(done.publishAt).toBe(planned.map((v: any) => v.publishAt).sort()[0]);
    const post = await u.get(`/api/v1/posts/${done.postId}`);
    expect(post).toMatchObject({ status: 'pending_approval', scheduledAt: done.publishAt, mediaIds: [done.mediaId] });
    expect(post.text).toContain('https://example.org/kettle');
    await u.put(`/api/v1/video-series/${id}`, { enabled: false });
    expect((await u.get('/api/v1/videos')).map((v: any) => v.status)).toEqual(['ready']);
    await planVideos(t.services.ctx);
    expect((await u.get('/api/v1/videos')).length).toBe(1);
  });

  it('schedules by itself when allowed, but not a video without sources', async () => {
    const u = await maker();
    const account = await sandbox(u);
    const { id } = await u.post('/api/v1/video-series', plan([account.id], { mode: 'publish' }));
    await planVideos(t.services.ctx);
    await work();
    searchOff = true;
    await work();
    searchOff = false;
    const ready = (await u.get('/api/v1/videos')).filter((v: any) => v.status === 'ready').sort((x: any, y: any) => x.publishAt.localeCompare(y.publishAt));
    const posts = await Promise.all(ready.map((v: any) => u.get(`/api/v1/posts/${v.postId}`)));
    expect(posts.map((p: any) => p.status)).toEqual(['scheduled', 'pending_approval']);
    expect(ready[1].note).toContain('Check its facts');
    await u.del(`/api/v1/video-series/${id}`);
  });
});

async function sandbox(u: any) { return (await u.post('/api/v1/accounts/sandbox', { label: `v-${u.userId}` }))[0]; }

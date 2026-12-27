// Google's Gemini API, using only the models its free plan covers. Each workspace brings its own key.
import type { Ctx } from '../../context.ts';

const URL_ = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// The second is tried when the first is busy or used up for now.
const TEXT_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const VOICE_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];

export class GeminiError extends Error {
  /** True when waiting can help: a used-up free allowance, a busy service or a lost connection. */
  constructor(message: string, readonly status: number, readonly retry: boolean) { super(message); }
}
export type Part = { type: 'text'; text: string; annotations?: unknown[] } | { type: 'image'; mime_type: string; data: string };
export interface Source { title: string; url: string }

async function send(ctx: Ctx, key: string, body: unknown): Promise<any> {
  let res: Response;
  try {
    res = await ctx.fetch(URL_, {
      method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json', 'api-revision': '2026-05-20' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(300_000),
    });
  } catch { throw new GeminiError('Google AI could not be reached', 0, true); }
  const data: any = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const said = String(data?.error?.message ?? '').slice(0, 200);
  if (res.status === 429) throw new GeminiError('The free Google AI allowance is used up for now', 429, true);
  if (res.status === 401 || res.status === 403 || /api key/i.test(said)) throw new GeminiError('Google did not accept the AI key. Check it on the Videos page', res.status, false);
  throw new GeminiError(`Google AI answered with an error${said ? `: ${said}` : ''}`, res.status, res.status >= 500);
}

async function firstThatWorks(ctx: Ctx, key: string, models: string[], body: Record<string, unknown>) {
  let last: unknown;
  for (const model of models) {
    try { return await send(ctx, key, { model, ...body }); }
    catch (e) {
      last = e;
      if (!(e instanceof GeminiError) || !(e.retry || e.status === 404) || e.status === 0) throw e;
    }
  }
  throw last;
}

const blocks = (data: any, type: string): any[] =>
  (data?.steps ?? []).filter((s: any) => s?.type === 'model_output').flatMap((s: any) => s.content ?? []).filter((c: any) => c?.type === type);

export async function ask(ctx: Ctx, key: string, input: string | Part[], o: { schema?: unknown; search?: boolean } = {}): Promise<{ text: string; sources: Source[] }> {
  const data = await firstThatWorks(ctx, key, TEXT_MODELS, {
    input: typeof input === 'string' ? input : [{ type: 'user_input', content: input }],
    ...(o.search ? { tools: [{ type: 'google_search' }] } : {}),
    ...(o.schema ? { response_format: { type: 'text', mime_type: 'application/json', schema: o.schema } } : {}),
  });
  const found = blocks(data, 'text');
  const text = found.map(b => b.text ?? '').join('');
  if (!text.trim()) throw new GeminiError('Google AI sent an empty answer', 200, true);
  const sources = new Map<string, Source>();
  // Only pages the search itself reports count as sources. Addresses written by the model are never trusted.
  for (const a of found.flatMap(b => b.annotations ?? [])) {
    if (a?.type === 'url_citation' && /^https?:\/\//.test(a.url ?? '')) sources.set(a.url, { url: String(a.url).slice(0, 500), title: String(a.title ?? a.url).slice(0, 200) });
  }
  return { text, sources: [...sources.values()].slice(0, 12) };
}

export async function askJson(ctx: Ctx, key: string, input: string | Part[], schema: unknown): Promise<any> {
  const { text } = await ask(ctx, key, input, { schema });
  try { return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw new GeminiError('Google AI sent an answer that was cut short', 200, true); }
}

export async function speak(ctx: Ctx, key: string, text: string, voice: string, style: string): Promise<Buffer> {
  const data = await firstThatWorks(ctx, key, VOICE_MODELS, {
    input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style }] }] }],
    response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice }] },
  });
  const audio = Buffer.concat(blocks(data, 'audio').slice(0, 1).map(b => Buffer.from(b.data ?? '', 'base64')));
  if (audio.length < 1000) throw new GeminiError('Google AI sent no voice', 200, true);
  return audio;
}

// Videos that PulseGrid writes, draws and speaks itself: the plan every agent works on, and the choices a person makes.
import { z } from 'zod';

export const VIDEO_W = 1080;
export const VIDEO_H = 1920;
export const CAMERAS = ['still', 'push', 'pull', 'left', 'right', 'up', 'down', 'shake'] as const;

export const VIDEO_LANGUAGES = {
  hinglish: 'Hinglish (Hindi in English letters)', hindi: 'Hindi', english: 'English', indian_english: 'English, for India',
  marathi: 'Marathi', kannada: 'Kannada', tamil: 'Tamil', telugu: 'Telugu', bengali: 'Bengali', gujarati: 'Gujarati',
} as const;
export type VideoLanguage = keyof typeof VIDEO_LANGUAGES;

/** How the story is told. Works for any subject, so one theme can change format from day to day. */
export const VIDEO_FORMATS = {
  how_its_made: { name: 'How it is made or works', brief: 'Start with the simplest version that fails. Each beat adds one part because the last one was not enough, until the real thing is complete.' },
  story: { name: 'A true story', brief: 'Open on the most surprising moment, go back to the start, raise the stakes, and end on what changed.' },
  list: { name: 'Top facts', brief: 'Count down three to five surprising facts, the best one last. Each gets its own picture.' },
  explainer: { name: 'Question and answer', brief: 'Ask one question people really have, give the wrong common answer, then the right one with an everyday comparison.' },
  tips: { name: 'Tips and steps', brief: 'Name the problem, then give three to five steps someone can do today, each with its reason.' },
  versus: { name: 'This or that', brief: 'Compare two things on three points, scoring each, and end with who should pick which.' },
} as const;
export type VideoFormat = keyof typeof VIDEO_FORMATS | 'auto';

export const VIDEO_VOICES = {
  Charon: 'Calm, informative man', Puck: 'Lively man', Fenrir: 'Excited man', Orus: 'Firm man',
  Kore: 'Firm woman', Leda: 'Youthful woman', Aoede: 'Breezy woman', Zephyr: 'Bright woman',
} as const;
export type VideoVoice = keyof typeof VIDEO_VOICES;

/** Ready-made themes. A person can add their own words to any of them, or start from nothing with 'custom'. */
export const VIDEO_GENRES = {
  how_things_work: { name: 'How things work', icon: '⚙️', theme: 'Everyday machines and systems, built up from the simplest version that fails until the real one is complete.' },
  science: { name: 'Science facts', icon: '🔬', theme: 'Surprising science behind ordinary things people see every day.' },
  space: { name: 'Space', icon: '🚀', theme: 'Planets, stars, missions and the strange physics of space.' },
  history: { name: 'History', icon: '🏛️', theme: 'True moments from history that changed something we still live with. Well documented events only.' },
  animals: { name: 'Animals and nature', icon: '🐘', theme: 'Astonishing abilities of animals and plants, and how they work.' },
  body: { name: 'Human body', icon: '🧠', theme: 'How the human body and mind work. Explain only; no medical advice.' },
  technology: { name: 'Technology', icon: '💡', theme: 'How phones, the internet, AI and other modern technology really work, in plain words.' },
  business: { name: 'Business stories', icon: '📈', theme: 'How well-known products and companies started and the decision that made the difference. Documented facts only.' },
  money: { name: 'Money basics', icon: '💰', theme: 'Simple ideas about money such as inflation, interest and budgeting. Teach ideas; never recommend an investment.' },
  food: { name: 'Food', icon: '🍛', theme: 'Where dishes come from and the science that makes them work in the kitchen.' },
  india: { name: 'India', icon: '🪔', theme: 'Inventions, places, crafts and festivals of India, told with respect and accuracy.' },
  moral: { name: 'Stories with a lesson', icon: '📖', theme: 'Short original fables with a clear, useful lesson. Say that they are stories.' },
  motivation: { name: 'Motivation', icon: '🔥', theme: 'Practical ideas for habits, focus and courage, each shown through a concrete example. No invented quotes.' },
  kids: { name: 'For children', icon: '🧒', theme: 'Curious questions that children ask, answered simply and kindly.' },
  custom: { name: 'My own theme', icon: '✏️', theme: '' },
} as const;
export type VideoGenre = keyof typeof VIDEO_GENRES;

/** How the narrator sounds. The text is the direction given to the voice. */
export const VIDEO_TONES = {
  curious: { name: 'Curious', style: 'curious and full of wonder, like someone discovering this right now; questions rise with real interest, a small pause before each answer, then delight' },
  energetic: { name: 'Energetic', style: 'energetic, friendly storyteller, quick pace' },
  calm: { name: 'Calm', style: 'calm, warm and clear, unhurried' },
  dramatic: { name: 'Dramatic', style: 'dramatic storyteller, low and tense, building suspense' },
} as const;
export type VideoTone = keyof typeof VIDEO_TONES;

export const sceneSchema = z.object({
  /** What the narrator says while this picture is on screen. */
  say: z.string().trim().min(1).max(400),
  /** Words to colour in the captions. */
  key: z.array(z.string().max(40)).max(6).default([]),
  camera: z.enum(CAMERAS).default('push'),
  /** SVG content on a 1080 by 1920 canvas. May use the shapes in `art`. */
  draw: z.string().max(60_000).default(''),
});
export const videoPlanSchema = z.object({
  title: z.string().trim().min(1).max(60), kicker: z.string().trim().max(40).default(''),
  /** Post text and tags, without the sources. */
  description: z.string().max(1500).default(''), hashtags: z.array(z.string().max(40)).max(12).default([]),
  sources: z.array(z.object({ title: z.string().max(200), url: z.string().max(500) })).max(12).default([]),
  /** Shapes shared by every scene, so the same object looks the same throughout. */
  art: z.string().max(120_000).default(''),
  /** Which scene the title card is drawn over. */
  cover: z.number().int().min(0).default(0),
  scenes: z.array(sceneSchema).min(2).max(40),
});
export type VideoPlan = z.output<typeof videoPlanSchema>;
export type VideoScene = VideoPlan['scenes'][number];

const style = {
  language: z.enum(Object.keys(VIDEO_LANGUAGES) as [VideoLanguage, ...VideoLanguage[]]).default('hinglish'),
  format: z.enum(['auto', ...Object.keys(VIDEO_FORMATS)] as [VideoFormat, ...VideoFormat[]]).default('auto'),
  voice: z.enum(Object.keys(VIDEO_VOICES) as [VideoVoice, ...VideoVoice[]]).default('Puck'),
  tone: z.enum(Object.keys(VIDEO_TONES) as [VideoTone, ...VideoTone[]]).default('curious'),
  /** Music under the voice. Off unless asked for. */
  music: z.boolean().default(false),
  /** Rough length. The voice decides the exact one. */
  seconds: z.number().int().min(20).max(150).default(60),
  /** Shown small on the video, such as @yourname. */
  handle: z.string().trim().max(40).default(''),
};
export const videoRequestSchema = z.object({ topic: z.string().trim().min(3).max(400), ...style });
export type VideoRequest = z.output<typeof videoRequestSchema>;

export const videoSeriesSchema = z.object({
  name: z.string().trim().min(1).max(80), genre: z.enum(Object.keys(VIDEO_GENRES) as [VideoGenre, ...VideoGenre[]]).default('custom'),
  /** The person's own words. Needed for a custom theme, optional with a genre. */
  theme: z.string().trim().max(2000).default(''), ...style,
  /** How many videos in all. Left out, it goes on until stopped. */
  total: z.number().int().min(1).max(120).optional(),
  startDate: z.iso.date().optional(),
  times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use times such as 09:00')).min(1).max(4),
  timezone: z.string().max(64).default('Asia/Kolkata'),
  accountIds: z.array(z.string()).max(20).default([]),
  /** 'review' waits for a person in Approvals. 'publish' goes out by itself. */
  mode: z.enum(['review', 'publish']).default('review'),
}).refine(s => s.genre !== 'custom' || s.theme.length >= 3, { path: ['theme'], message: 'Describe your theme' });
export type VideoSeriesInput = z.output<typeof videoSeriesSchema>;
export const seriesTheme = (s: Pick<VideoSeriesInput, 'genre' | 'theme'>) => [VIDEO_GENRES[s.genre ?? 'custom'].theme, s.theme].filter(Boolean).join('\n');

export const VIDEO_STEPS = ['queued', 'researching', 'writing', 'checking', 'drawing', 'speaking', 'filming', 'ready', 'failed'] as const;
export type VideoStatus = (typeof VIDEO_STEPS)[number];

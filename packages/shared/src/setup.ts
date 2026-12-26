// Guided account setup: which networks suit a business, and how a person opens and connects an account there.
// Networks do not let another app open accounts, so every sign-up happens on the network's own page.
import { z } from 'zod';
import { PLATFORM_IDS, type PlatformId } from './platforms.ts';

export interface SetupGuide {
  /** The network's own sign-up page. */
  url: string;
  /** 'only': a Google account is all it takes. 'offered': its page usually has a Continue with Google button. */
  google?: 'only' | 'offered';
  steps: string[];
  /** Before connecting: where to find what the Connect form asks for, or what the account must be. */
  connect?: string;
  /** Longest profile text we hand over. Where sources differ this is the shortest. */
  bio?: number;
}

export const SETUP_GUIDES: Partial<Record<PlatformId, SetupGuide>> = {
  youtube: {
    url: 'https://www.youtube.com/create_channel', google: 'only', bio: 1000,
    steps: ['Sign in with your Google account.', 'Enter your channel name and handle, then press Create channel.', 'Add your logo and description under Customise channel.'],
  },
  googlebusiness: {
    url: 'https://business.google.com/add', google: 'only', bio: 750,
    steps: ['Sign in with your Google account.', 'Search for your business. Claim it if it is already there, or add it.', 'Verify it the way Google offers, such as a video, a call or a postcard. Google may take several days.'],
    connect: 'Your business must be verified by Google first.',
  },
  facebook: {
    url: 'https://www.facebook.com/pages/create', bio: 101,
    steps: ['Sign in with your own Facebook account, or create one.', 'Enter your Page name and category, then create the Page.', 'Add your logo and description.'],
    connect: 'Posts go to a Page you manage, not to your personal profile.',
  },
  instagram: {
    url: 'https://www.instagram.com/accounts/emailsignup/', bio: 150,
    steps: ['Sign up with your email or phone number.', 'Add your logo and bio.', 'In Settings, open Account type and tools and switch to a professional account. It is free.'],
    connect: 'It must be a professional account (Business or Creator).',
  },
  threads: { url: 'https://www.threads.com/login', bio: 150, steps: ['Continue with your Instagram account.', 'Bring over your Instagram profile, then join.'] },
  linkedin: {
    url: 'https://www.linkedin.com/company/setup/new/', google: 'offered', bio: 120,
    steps: ['Sign in, or join LinkedIn with your own name.', 'Create a Page for your company.', 'Add your logo and tagline.'],
  },
  pinterest: { url: 'https://www.pinterest.com/business/create/', google: 'offered', bio: 160, steps: ['Create a free business account.', 'Add your name, website and logo.', 'Make your first board. Pins need a board to go to.'] },
  tiktok: { url: 'https://www.tiktok.com/signup', google: 'offered', bio: 80, steps: ['Sign up. TikTok is not available in every country.', 'Choose your username.', 'Add your logo and bio.'] },
  reddit: { url: 'https://www.reddit.com/register/', google: 'offered', bio: 200, steps: ['Sign up and choose a username. Check it well: it is hard to change later.', 'Join communities about your subject and read their rules before posting.'] },
  tumblr: { url: 'https://www.tumblr.com/register', google: 'offered', steps: ['Sign up and choose a blog name.', 'Add your logo and description.'] },
  devto: {
    url: 'https://dev.to/enter', google: 'offered', bio: 200, steps: ['Sign up.', 'Add your picture and bio.'],
    connect: 'On DEV, open Settings, then Extensions, and generate an API key.',
  },
  bluesky: {
    url: 'https://bsky.app/', bio: 256, steps: ['Press Create account and sign up with your email.', 'Choose your handle.', 'Add your logo and description.'],
    connect: 'On Bluesky, open Settings, then Privacy and security, then App passwords, and add one. Use it here, not your main password.',
  },
  mastodon: {
    url: 'https://joinmastodon.org/servers', bio: 500, steps: ['Pick a server. Any will do: you can still reach everyone.', 'Sign up with your email.', 'Add your logo and bio.'],
    connect: 'On your server, open Preferences, then Development, and make a new application that may read and write. Copy its access token.',
  },
  telegram: {
    url: 'https://telegram.org/apps', bio: 255, steps: ['Install Telegram and sign up with your phone number.', 'Make a new channel with your name, logo and description.'],
    connect: 'In Telegram, message @BotFather and send /newbot to get a bot token. Then add that bot to your channel as an admin.',
  },
  discord: {
    url: 'https://discord.com/register', steps: ['Sign up with your email.', 'Press the plus sign to make your own server.'],
    connect: 'On your server, open Edit Channel, then Integrations, then Webhooks. Make one and copy its URL.',
  },
};

export const BUSINESS_KINDS: Record<string, { label: string; networks: PlatformId[] }> = {
  food: { label: 'Café, restaurant or hotel', networks: ['instagram', 'facebook', 'googlebusiness'] },
  shop: { label: 'Shop or online store', networks: ['instagram', 'facebook', 'pinterest', 'googlebusiness'] },
  local: { label: 'Local service, clinic or salon', networks: ['googlebusiness', 'facebook', 'instagram'] },
  company: { label: 'Company or consultant', networks: ['linkedin', 'youtube', 'facebook'] },
  creator: { label: 'Creator or artist', networks: ['youtube', 'instagram', 'tiktok', 'threads'] },
  community: { label: 'Community or charity', networks: ['facebook', 'instagram', 'discord', 'telegram'] },
  tech: { label: 'Software or developer', networks: ['linkedin', 'devto', 'bluesky', 'mastodon'] },
  other: { label: 'Something else', networks: ['facebook', 'instagram', 'youtube'] },
};

const networks = z.array(z.enum(PLATFORM_IDS)).max(PLATFORM_IDS.length);
/** Every part is optional, so one step can be saved without touching the others. */
export const setupSchema = z.object({
  kind: z.string().refine(k => k in BUSINESS_KINDS, 'Choose what kind of business it is'),
  name: z.string().trim().min(1, 'Enter a name').max(100),
  handle: z.string().trim().transform(s => s.replace(/^@/, '')).pipe(z.string().regex(/^[A-Za-z0-9._]{0,30}$/, 'A username can use letters, numbers, dots and underscores, up to 30')),
  about: z.string().trim().max(1000),
  website: z.string().trim().max(200).transform(s => (s && !/^[a-z]+:\/\//i.test(s) ? `https://${s}` : s))
    .refine(s => !s || (/^https?:\/\//i.test(s) && URL.canParse(s)), 'That website address does not look right'),
  logoId: z.string().max(100).nullable(),
  chosen: networks,
  made: networks,
}).partial();
export type Setup = z.output<typeof setupSchema>;

/** Shortens at a word, so a copied description always fits the network. */
export function fitText(text: string, max = 1000): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

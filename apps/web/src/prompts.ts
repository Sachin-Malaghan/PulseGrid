// Ready-made requests for an AI assistant, filled in with what we know about the business.
import { BUSINESS_KINDS, type Setup } from '@pulsegrid/shared';

export interface PromptFacts { setup?: Setup; voice?: string; promote: string; audience: string; word: string }

const RULES = `Rules: use only facts you can check, and write "not confirmed" where you cannot. Never promise income or results, never make health claims, never invent reviews or numbers. Use no characters, logos, clips or music that belong to others. If a post earns money from a link, start the caption with #ad. If a video was made with AI, say so.`;

function about({ setup, voice, promote, audience, word }: PromptFacts) {
  return [
    'About us:',
    `- Name: ${setup?.name || '[your name]'}`,
    `- Kind: ${(setup?.kind && BUSINESS_KINDS[setup.kind]?.label) || '[your kind of business]'}`,
    setup?.about && `- What we do: ${setup.about}`,
    setup?.website && `- Website: ${setup.website}`,
    `- We want to promote: ${promote.trim() || '[product, offer or website]'}`,
    `- Who we want to reach: ${audience.trim() || '[who, and in which country]'}`,
    `- Word people comment to get the link: ${word.trim() || '[one short word]'}`,
    voice && `- How we sound: ${voice}`,
  ].filter(Boolean).join('\n');
}

export const PROMPTS: { id: string; title: string; text: string; where: string; body: (f: PromptFacts) => string }[] = [
  {
    id: 'ideas', title: 'Reel ideas and scripts', text: 'Ten openings and three short scripts.', where: 'Any assistant',
    body: f => `${about(f)}\n\nPlan short vertical videos for us.\n1. Write 10 opening lines of at most 9 words. Mix questions, common mistakes, before and after, lists and small stories.\n2. Turn the best 3 into scripts of 20 to 30 seconds: the opening, the problem the viewer knows, the result shown on screen, then "Comment ${f.word.trim() || '[word]'} and I will send it to you".\n3. For each script write what is on screen in every scene, a caption and up to 5 hashtags.\n\n${RULES}`,
  },
  {
    id: 'video', title: 'Make the videos', text: 'Turns a website into animated videos on your computer.', where: 'Claude Code with Remotion',
    body: f => `${about(f)}\n\nMake 3 animated vertical videos for us with Remotion.\n1. Check that Node.js and the Remotion skills are installed. If not, explain simply what to install and wait for my yes.\n2. Read our website and list its main benefits, plus anything we must not claim.\n3. Show me 3 ideas with their opening line, and wait for my choice before you build.\n4. Build them at 1080 by 1920, 30 frames a second, 20 to 30 seconds. Use large text, captions, and keep the top and bottom 250 pixels free of words. Leave out music; I will add a sound in the app.\n5. Render each to MP4, look at several frames for cut-off or overlapping text, and fix what you find.\nThen tell me where the files are, so I can upload them to PulseGrid.\n\n${RULES}`,
  },
  {
    id: 'month', title: 'Plan 30 days', text: 'One line per post, ready for the planner above.', where: 'Any assistant',
    body: f => `${about(f)}\n\nWrite 30 posts for the next 30 days. Mix useful tips, stories from behind the scenes, questions to our followers and offers, with no more than 1 offer in 5. Ask people to comment "${f.word.trim() || '[word]'}" in about 8 of them.\nAnswer with exactly 30 lines: one finished post per line, no numbers, no headings, no empty lines. I will paste them into a planner that gives each line its own day.\n\n${RULES}`,
  },
  {
    id: 'market', title: 'Study pages like ours', text: 'What works for others, and what nobody does yet.', where: 'An assistant with web search, or your screenshots',
    body: f => `${about(f)}\n\nFind out what works for pages like ours. Search the web, and use any screenshots I attach.\n1. List up to 10 public pages on our subject, with a link and what they post. Leave out private people.\n2. Describe the 5 habits the strongest ones share: openings, length, format, how often, what they ask viewers to do.\n3. Name 3 things our audience wants that none of them offer.\n4. Suggest 5 post ideas of our own. Take the lesson, never the words, pictures or videos.\n\n${RULES}`,
  },
  {
    id: 'partners', title: 'Find partner programs', text: 'Products that pay you when a follower buys.', where: 'An assistant with web search',
    body: f => `${about(f)}\n\nFind partner (affiliate) programs that suit our audience.\n1. Find up to 15 for products our followers would really use. Prefer ones that pay every month a customer stays.\n2. Read each program's own page and terms, not lists on other sites. Give me: link, share paid, for how long, how long a click counts, smallest payout, payout methods, countries accepted, rules on social posts, date checked.\n3. Sort them by how well they fit us. Recommend 3 and give the risks of each.\nI will add my own link in PulseGrid, which marks it as an ad and counts the clicks.\n\n${RULES}`,
  },
  {
    id: 'winners', title: 'Learn from our best posts', text: 'Reads your results and writes the next five.', where: 'An assistant connected to PulseGrid (see Automate)',
    body: f => `${about(f)}\n\nUse the PulseGrid tools. Read get_brand_voice, get_analytics for the last 30 days, and list_links.\n1. Compare our 5 best and 5 weakest posts: opening, length, format, day and time. Say when there are too few posts to be sure.\n2. Write 5 new posts that keep what worked, each with a new opening. Do not repeat a post.\n3. Show them to me. When I agree, save them with create_draft. Do not publish anything.\n\n${RULES}`,
  },
];

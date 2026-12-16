// Fills a local workspace with made-up accounts, posts, numbers and comments so every screen has content.
//   npm run seed -- [email]      (stop the server first: the embedded database is single-process)
// Sample accounts have status 'sample': nothing is ever sent to or read from a platform for them.
import sharp from 'sharp';
import { createServices } from './app.ts';
import { loadConfig } from './config.ts';
import type { Actor } from './context.ts';
import { upload } from './modules/media.ts';

const config = loadConfig();
if (config.env === 'production') throw new Error('Sample data is for development only');
const email = process.argv[2] ?? 'admin@pulsegrid.test';
const { ctx, storage } = await createServices(config);
const db = ctx.db;
const member = await db.one(
  `select m.workspace_id, m.user_id from workspace_members m join users u on u.id = m.user_id join workspaces w on w.id = m.workspace_id
     where u.email = $1 order by w.created_at limit 1`, [email]);
if (!member) throw new Error(`No account for ${email}: sign in once with that address first`);
const ws: string = member.workspace_id;
const actor: Actor = { type: 'user', id: member.user_id, userId: member.user_id, workspaceId: ws, role: 'owner', scopes: ['media'] };

const now = ctx.now().getTime();
const at = (days: number, hour = 10) => { const d = new Date(now + days * 864e5); d.setUTCHours(hour, 0, 0, 0); return d; };
let seed = 7;
const rand = (max: number) => (seed = (seed * 48271) % 2147483647) % max; // repeatable numbers

// Start clean: earlier sample rows and the first test posts.
for (const t of ['posts', 'social_accounts', 'templates', 'media_assets']) await db.query(`delete from ${t} where workspace_id = $1`, [ws]);

const ACCOUNTS = [
  ['instagram', 'bloom.cafe'], ['facebook', 'Bloom Café'], ['x', '@bloomcafe'], ['linkedin', 'Bloom Café Company'], ['youtube', 'Bloom Café TV'],
] as const;
const accounts: { id: string; platform: string; name: string }[] = [];
for (const [platform, name] of ACCOUNTS) {
  const id = `acc_sample_${platform}`;
  await db.query(`insert into social_accounts (id, workspace_id, platform, external_account_id, display_name, access_token_enc, status, inbox_synced_at)
    values ($1,$2,$3,$4,$5,$6,'sample',$7)`, [id, ws, platform, `sample-${platform}`, name, ctx.vault.encrypt('sample', id), new Date()]);
  accounts.push({ id, platform, name });
  let followers = 800 + rand(2400);
  for (let d = -30; d <= 0; d++) {
    followers += rand(30);
    await db.query('insert into metrics_daily (workspace_id, social_account_id, date, followers) values ($1,$2,$3,$4)', [ws, id, at(d).toISOString().slice(0, 10), followers]);
  }
}

const PICTURES = [['latte', '#f97316', '#be185d'], ['garden', '#10b981', '#0e7490'], ['evening', '#6366f1', '#a21caf'], ['bakery', '#f59e0b', '#dc2626'], ['morning', '#0ea5e9', '#4f46e5'], ['terrace', '#ec4899', '#7c3aed']];
const media: string[] = [];
for (const [name, a, b] of PICTURES) {
  const circles = Array.from({ length: 7 }, () => `<circle cx="${rand(1080)}" cy="${rand(1080)}" r="${60 + rand(220)}" fill="#fff" opacity="0.${1 + rand(2)}"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1080" height="1080" fill="url(#g)"/>${circles}</svg>`;
  media.push((await upload(ctx, storage, actor, `${name}.png`, await sharp(Buffer.from(svg)).png().toBuffer(), 'Samples')).id);
}

let n = 0;
async function post(text: string, status: 'published' | 'scheduled' | 'draft' | 'pending_approval', when: Date | null, targets: number[], picture?: number) {
  const id = `post_sample_${++n}`;
  await db.query(`insert into posts (id, workspace_id, author_type, author_id, base_text, status, scheduled_at, timezone, approval_state, created_at)
    values ($1,$2,'user',$3,$4,$5,$6,'Asia/Kolkata',$7,$8)`,
    [id, ws, member!.user_id, text, status, when, status === 'pending_approval' ? 'pending' : 'none', new Date(Math.min(now, when?.getTime() ?? now) - n * 60_000)]);
  if (picture !== undefined) await db.query('insert into post_media (post_id, media_id, position) values ($1,$2,0)', [id, media[picture % media.length]]);
  for (const i of targets) {
    const account = accounts[i]!;
    const target = `${id}_${account.platform}`;
    const state = status === 'published' ? 'published' : status === 'scheduled' ? 'queued' : 'draft';
    await db.query(`insert into post_targets (id, workspace_id, post_id, social_account_id, platform, status, published_at, idempotency_key, override_payload)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [target, ws, id, account.id, account.platform, state, status === 'published' ? when : null, `seed-${target}`, account.platform === 'youtube' ? { title: text.slice(0, 60) } : {}]);
    if (status === 'published') {
      const views = 300 + rand(4200);
      await db.query('insert into metrics_raw (post_target_id, workspace_id, impressions, likes, comments, shares) values ($1,$2,$3,$4,$5,$6)',
        [target, ws, views, Math.round(views * (3 + rand(7)) / 100), rand(40), rand(25)]);
    }
  }
  return id;
}

const PUBLISHED = [
  'New season, new menu. Come taste the mango cold brew.', 'Meet Ananya, who bakes our sourdough before sunrise.', 'Rainy day? We saved you the window seat.',
  'Our garden corner is open again.', 'Poll: cinnamon roll or banana bread?', 'Thank you for 2,000 followers. Coffee is on us this Friday.',
  'Behind the counter: how we dial in the espresso every morning.', 'Live music this Saturday from 7 pm.', 'Oat milk now at no extra charge.',
  'A quiet table, fast wifi and a second cup. Work from Bloom.', 'Weekend brunch is back.', 'We switched to compostable cups.',
  'Gift cards are here, in any amount.', 'Latte art class: eight seats, this Sunday.', 'Fresh from the oven at 8 am sharp.', 'Which mug are you? Tell us below.',
];
for (const [i, text] of PUBLISHED.entries()) {
  const targets = [...new Set([i % 4, (i + 1) % 4, ...(i % 5 === 0 ? [4] : [])])];
  await post(text, 'published', at(-29 + Math.floor(i * 1.8), 3 + (i % 3) * 5), targets, i % 4 === 3 ? undefined : i);
}
const SCHEDULED = [
  [1, 'Tomorrow: fresh strawberry tarts, only until they run out.', [0, 1], 3], [2, 'How we source our beans, in one minute.', [3, 4], 4],
  [3, 'Friday evening offer: two coffees, one cake on the house.', [0, 1, 2], 5], [5, 'Open mic night sign-ups are live.', [0, 2], 2],
  [8, 'Holiday hampers: order by Sunday.', [0, 1, 3], 0], [12, 'A look back at our year, with you in it.', [0, 1, 2, 3], 1],
] as const;
for (const [days, text, targets, picture] of SCHEDULED) await post(text, 'scheduled', at(days, 6 + (days % 3) * 3), [...targets], picture);
await post('Ideas: a loyalty card that fills itself?', 'draft', null, [0, 2]);
await post('Recipe reel: our house chai', 'draft', null, [0, 4], 3);
for (const [text, days] of [['Flash sale: 20% off beans this weekend only.', 2], ['We are hiring a weekend barista.', 4]] as const) {
  const id = await post(text, 'pending_approval', at(days, 9), [0, 1], days);
  await db.query(`insert into approvals (id, workspace_id, post_id, requested_by_type, requested_by, intent, created_at) values ($1,$2,$3,'agent','Sample AI assistant',$4,$5)`,
    [`apr_${id}`, ws, id, { at: at(days, 9).toISOString() }, new Date()]);
}

const COMMENTS = [
  [0, 'meera.k', 'Is the mango cold brew available without sugar?'], [1, 'Rahul Shah', 'Loved the live music last week. More please!'],
  [2, '@foodie_blr', 'Do you take table bookings for six?'], [3, 'Sana Iyer', 'Would you cater a small office event on Friday?'],
  [0, 'the.reading.cat', 'That window seat is my favourite spot.'], [4, 'Dev', 'Which grinder do you use in this video?'],
] as const;
for (const [i, [a, author, body]] of COMMENTS.entries()) {
  const account = accounts[a]!;
  const thread = `thr_sample_${i}`;
  const when = new Date(now - (i + 1) * 47 * 60_000);
  await db.query(`insert into inbox_threads (id, workspace_id, social_account_id, platform, external_thread_id, type, labels, last_message_at) values ($1,$2,$3,$4,$5,'comment',$6,$7)`,
    [thread, ws, account.id, account.platform, `sample-${i}`, i % 3 === 2 ? ['booking'] : [], when]);
  await db.query(`insert into inbox_messages (id, workspace_id, thread_id, external_id, author_handle, body, direction, received_at) values ($1,$2,$3,$4,$5,$6,'in',$7)`,
    [`msg_sample_${i}`, ws, thread, `sample-${i}`, author, body, when]);
}
for (const [name, body, kind] of [
  ['Weekend offer', 'This weekend at Bloom Café: ', 'post'], ['Thanks', 'Thank you so much! See you soon.', 'reply'],
  ['Brand voice', 'Warm, short sentences. No hype. Always invite people in.', 'brand_voice'],
]) await db.query('insert into templates (id, workspace_id, name, body, kind) values ($1,$2,$3,$4,$5)', [`tpl_sample_${kind}`, ws, name, body, kind]);

console.log(`Sample data added for ${email}: ${accounts.length} accounts, ${n} posts, ${COMMENTS.length} comments.`);
await db.close();

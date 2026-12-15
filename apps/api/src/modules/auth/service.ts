// Identity: users, sessions, magic link / email code, password, TOTP, step-up (design §5).
import { createHmac, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { Ctx } from '../../context.ts';
import { id, token, sha256, sixDigits, safeEqual } from '../../lib/crypto.ts';
import { AppError, badRequest, tooMany, unauthorized } from '../../lib/errors.ts';
import { takeToken } from '../../lib/ratelimit.ts';

export const SESSION_DAYS = 30;
const STEP_UP_MINUTES = 15;

export interface User { id: string; email: string | null; name: string | null; totp_enabled: boolean }

export async function createWorkspaceFor(ctx: Ctx, userId: string, name: string) {
  const workspaceId = id('ws');
  await ctx.db.tx(async () => {
    await ctx.db.query('insert into workspaces (id, name, owner_id) values ($1,$2,$3)', [workspaceId, name, userId]);
    await ctx.db.query('insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)', [workspaceId, userId, 'owner']);
  });
  return workspaceId;
}

/** Find the user for a verified sign-in identity, creating the account and personal workspace on first use. */
export async function findOrCreateUser(ctx: Ctx, provider: string, subject: string, profile: { email?: string; emailVerified?: boolean; name?: string }) {
  return ctx.db.tx(async () => {
    const linked = await ctx.db.one<{ user_id: string }>('select user_id from identities where provider = $1 and provider_subject = $2', [provider, subject]);
    if (linked) return linked.user_id;
    const email = profile.emailVerified ? profile.email?.toLowerCase() : undefined;
    const existing = email ? await ctx.db.one<{ id: string }>('select id from users where email = $1', [email]) : undefined;
    // Never attach a new method to an existing account silently: linking needs a signed-in, stepped-up user.
    // Email sign-in is the exception because it proves control of the address the account is keyed on.
    if (existing && provider !== 'email') {
      throw new AppError(409, 'account_exists', 'An account with this email exists. Sign in the way you did before, then link this method in Settings.');
    }
    const userId = existing?.id ?? id('usr');
    if (!existing) {
      await ctx.db.query('insert into users (id, email, name) values ($1,$2,$3)', [userId, email ?? null, profile.name ?? null]);
      await createWorkspaceFor(ctx, userId, profile.name ? `${profile.name}'s workspace` : 'My workspace');
    }
    await ctx.db.query('insert into identities (id, user_id, provider, provider_subject) values ($1,$2,$3,$4)', [id('idn'), userId, provider, subject]);
    return userId;
  });
}

export async function createSession(ctx: Ctx, userId: string, device: string | undefined, ip: string | undefined) {
  const raw = token();
  const known = await ctx.db.one('select 1 from sessions where user_id = $1 and device_info = $2', [userId, device ?? null]);
  const any = await ctx.db.one('select 1 from sessions where user_id = $1', [userId]);
  const now = ctx.now();
  await ctx.db.query(
    'insert into sessions (id, user_id, token_hash, device_info, ip, step_up_at, created_at, last_seen_at, expires_at) values ($1,$2,$3,$4,$5,$6,$6,$6,$7)',
    [id('ses'), userId, sha256(raw), device ?? null, ip ?? null, now, new Date(now.getTime() + SESSION_DAYS * 864e5)]);
  if (!known && any) {
    const user = await ctx.db.one<User>('select email from users where id = $1', [userId]);
    if (user?.email) await ctx.mail({ to: user.email, subject: 'New sign-in to your account', text: `A new device signed in: ${device ?? 'unknown'}. If this was not you, revoke it in Settings.` });
  }
  return raw;
}

export async function getSession(ctx: Ctx, raw: string) {
  const s = await ctx.db.one<{ id: string; user_id: string; step_up_at: Date | null; last_seen_at: Date; expires_at: Date }>(
    `select s.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > $2 and u.status = 'active'`,
    [sha256(raw), ctx.now()]);
  if (s && ctx.now().getTime() - new Date(s.last_seen_at).getTime() > 60_000) {
    await ctx.db.query('update sessions set last_seen_at = $2 where id = $1', [s.id, ctx.now()]);
  }
  return s;
}

export const isSteppedUp = (ctx: Ctx, stepUpAt: Date | null | undefined) =>
  !!stepUpAt && ctx.now().getTime() - new Date(stepUpAt).getTime() < STEP_UP_MINUTES * 60_000;

// ---- Email magic link + one-time code ----

export async function startEmailLogin(ctx: Ctx, emailRaw: string) {
  const email = emailRaw.trim().toLowerCase();
  const limit = await takeToken(ctx.db, `login:${email}`, 5, 15 * 60_000, ctx.now());
  if (!limit.ok) throw tooMany('Too many sign-in emails. Try again in a few minutes.');
  const linkToken = token();
  const code = sixDigits();
  await ctx.db.query('insert into login_codes (id, email, token_hash, code_hash, expires_at) values ($1,$2,$3,$4,$5)',
    [id('lc'), email, sha256(linkToken), sha256(`${email}:${code}`), new Date(ctx.now().getTime() + 15 * 60_000)]);
  await ctx.mail({
    to: email, subject: `${code} is your sign-in code`,
    text: `Sign in: ${ctx.config.baseUrl}/auth/verify?token=${linkToken}\n\nOr enter the code ${code}. Both expire in 15 minutes.`,
  });
}

export async function finishEmailLogin(ctx: Ctx, input: { token?: string; email?: string; code?: string }) {
  const now = ctx.now();
  let row: any;
  if (input.token) {
    row = await ctx.db.one('select * from login_codes where token_hash = $1 and used_at is null and expires_at > $2', [sha256(input.token), now]);
  } else if (input.email && input.code) {
    const email = input.email.trim().toLowerCase();
    row = await ctx.db.one('select * from login_codes where email = $1 and used_at is null and expires_at > $2 order by expires_at desc limit 1', [email, now]);
    if (row) {
      const counted = await ctx.db.one('update login_codes set attempts = attempts + 1 where id = $1 returning attempts', [row.id]);
      if (counted!.attempts > 5 || !safeEqual(row.code_hash, sha256(`${email}:${input.code.trim()}`))) row = undefined;
    }
  }
  if (!row) throw unauthorized('That sign-in link or code is invalid or has expired.');
  const used = await ctx.db.query('update login_codes set used_at = $2 where id = $1 and used_at is null', [row.id, now]);
  if (!used.rowCount) throw unauthorized('That sign-in link was already used.');
  return findOrCreateUser(ctx, 'email', row.email, { email: row.email, emailVerified: true });
}

// ---- Password (optional fallback) ----

/** Have I Been Pwned range API: only the first 5 hash characters leave the server. Fails open. */
async function isBreached(ctx: Ctx, password: string) {
  if (ctx.config.env !== 'production') return false;
  const { createHash } = await import('node:crypto');
  const h = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await ctx.fetch(`https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`, { signal: AbortSignal.timeout(3000) });
    return (await res.text()).split('\n').some(l => l.startsWith(h.slice(5)));
  } catch { return false; }
}

export async function setPassword(ctx: Ctx, userId: string, password: string) {
  if (password.length < 10) throw badRequest('Use at least 10 characters.');
  if (await isBreached(ctx, password)) throw badRequest('This password appears in known data breaches. Choose another.');
  await ctx.db.query('update users set password_hash = $2 where id = $1', [userId, await argon2.hash(password, { type: argon2.argon2id })]);
}

export async function passwordLogin(ctx: Ctx, emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase();
  const limit = await takeToken(ctx.db, `pw:${email}`, 8, 15 * 60_000, ctx.now());
  if (!limit.ok) throw tooMany('Too many attempts. Try again later.');
  const u = await ctx.db.one<{ id: string; password_hash: string | null }>(`select id, password_hash from users where email = $1 and status = 'active'`, [email]);
  if (!u?.password_hash || !(await argon2.verify(u.password_hash, password))) throw unauthorized('Wrong email or password.');
  return u.id;
}

// ---- TOTP (RFC 6238) second factor ----

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf: Buffer) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s: string) {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpCode(secret: string, atMs: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000)));
  const h = createHmac('sha1', unbase32(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const totpMatches = (secret: string, code: string, atMs: number) => [-1, 0, 1].some(d => safeEqual(totpCode(secret, atMs + d * 30_000), code));

export async function beginTotp(ctx: Ctx, userId: string) {
  const u = await ctx.db.one<User>('select * from users where id = $1', [userId]);
  if (u?.totp_enabled) throw badRequest('Two-factor is already on.');
  const secret = base32(randomBytes(20));
  await ctx.db.query('update users set totp_secret_enc = $2 where id = $1', [userId, ctx.vault.encrypt(secret, userId)]);
  return { secret, uri: `otpauth://totp/PulseGrid:${encodeURIComponent(u?.email ?? userId)}?secret=${secret}&issuer=PulseGrid` };
}

export async function confirmTotp(ctx: Ctx, userId: string, code: string) {
  const u = await ctx.db.one<{ totp_secret_enc: string | null }>('select totp_secret_enc from users where id = $1', [userId]);
  if (!u?.totp_secret_enc || !totpMatches(ctx.vault.decrypt(u.totp_secret_enc, userId), code, ctx.now().getTime())) throw badRequest('Wrong code.');
  const recovery = Array.from({ length: 8 }, () => token(8));
  await ctx.db.query('update users set totp_enabled = true, recovery_hashes = $2 where id = $1', [userId, JSON.stringify(recovery.map(sha256))]);
  return recovery;
}

export async function verifySecondFactor(ctx: Ctx, userId: string, code: string) {
  const limit = await takeToken(ctx.db, `totp:${userId}`, 8, 15 * 60_000, ctx.now());
  if (!limit.ok) throw tooMany('Too many attempts. Try again later.');
  const u = await ctx.db.one<{ totp_secret_enc: string; recovery_hashes: string[] }>('select totp_secret_enc, recovery_hashes from users where id = $1', [userId]);
  if (!u?.totp_secret_enc) return false;
  if (totpMatches(ctx.vault.decrypt(u.totp_secret_enc, userId), code, ctx.now().getTime())) return true;
  const h = sha256(code);
  if (u.recovery_hashes.includes(h)) {
    await ctx.db.query('update users set recovery_hashes = $2 where id = $1', [userId, JSON.stringify(u.recovery_hashes.filter(x => x !== h))]);
    return true;
  }
  return false;
}

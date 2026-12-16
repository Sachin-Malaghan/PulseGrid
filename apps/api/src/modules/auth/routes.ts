// Sign-in routes: email link/code, phone OTP, password, passkeys, social and SSO, 2FA, step-up, sessions.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as oidc from 'openid-client';
import { SignJWT, importPKCS8 } from 'jose';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { Ctx } from '../../context.ts';
import { id, sha256, sixDigits, token, safeEqual } from '../../lib/crypto.ts';
import { AppError, badRequest, forbidden, notFound, tooMany, unauthorized } from '../../lib/errors.ts';
import { takeToken } from '../../lib/ratelimit.ts';
import * as auth from './service.ts';
import { SESSION_COOKIE, readSession, requireSession, requireSteppedUp } from './guard.ts';

const PENDING_COOKIE = 'pg_pending';
const FLOW_COOKIE = 'mm_flow';

async function saveChallenge(ctx: Ctx, data: Record<string, unknown>, minutes = 10) {
  const key = token();
  await ctx.db.query('insert into auth_challenges (id, data, expires_at) values ($1,$2,$3)',
    [sha256(key), data, new Date(ctx.now().getTime() + minutes * 60_000)]);
  return key;
}
async function takeChallenge(ctx: Ctx, key: string | undefined) {
  if (!key) throw unauthorized('This sign-in attempt expired. Start again.');
  const row = await ctx.db.one<{ data: any }>('delete from auth_challenges where id = $1 and expires_at > $2 returning data', [sha256(key), ctx.now()]);
  if (!row) throw unauthorized('This sign-in attempt expired. Start again.');
  return row.data;
}

export function cookieOptions(ctx: Ctx, maxAge: number) {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: ctx.config.baseUrl.startsWith('https://'), maxAge };
}

async function startSession(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, userId: string) {
  const raw = await auth.createSession(ctx, userId, req.headers['user-agent']?.slice(0, 200), req.ip);
  reply.setCookie(SESSION_COOKIE, raw, cookieOptions(ctx, auth.SESSION_DAYS * 86400));
}

/** First factor passed: either sign in, or ask for the second factor. */
async function completeFirstFactor(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, userId: string) {
  const user = await ctx.db.one<auth.User>('select * from users where id = $1', [userId]);
  if (user?.totp_enabled) {
    reply.setCookie(PENDING_COOKIE, await saveChallenge(ctx, { kind: '2fa', userId }, 5), cookieOptions(ctx, 300));
    return { needsSecondFactor: true };
  }
  await startSession(ctx, req, reply, userId);
  return { ok: true };
}

interface SocialProvider { id: string; label: string; issuer?: string; scope: string; clientId: string; secret: () => Promise<string>; domains?: string[] }

export function socialProviders(ctx: Ctx): SocialProvider[] {
  const e = ctx.config.env_;
  const list: SocialProvider[] = [];
  // One Google client can serve both sign-in and YouTube, so the platform keys are enough on their own.
  const google = e.GOOGLE_CLIENT_ID ? [e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET] : [e.GOOGLE_PLATFORM_CLIENT_ID, e.GOOGLE_PLATFORM_CLIENT_SECRET];
  if (google[0]) list.push({ id: 'google', label: 'Google', issuer: 'https://accounts.google.com', scope: 'openid email profile', clientId: google[0], secret: async () => google[1]! });
  if (e.MICROSOFT_CLIENT_ID) list.push({ id: 'microsoft', label: 'Microsoft', issuer: `https://login.microsoftonline.com/${e.MICROSOFT_TENANT ?? 'consumers'}/v2.0`, scope: 'openid email profile', clientId: e.MICROSOFT_CLIENT_ID, secret: async () => e.MICROSOFT_CLIENT_SECRET! });
  if (e.APPLE_CLIENT_ID) list.push({
    id: 'apple', label: 'Apple', issuer: 'https://appleid.apple.com', scope: 'openid email name', clientId: e.APPLE_CLIENT_ID,
    secret: async () => new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: e.APPLE_KEY_ID }).setIssuer(e.APPLE_TEAM_ID!)
      .setSubject(e.APPLE_CLIENT_ID!).setAudience('https://appleid.apple.com').setIssuedAt().setExpirationTime('5m')
      .sign(await importPKCS8(e.APPLE_PRIVATE_KEY!.replace(/\\n/g, '\n'), 'ES256')),
  });
  if (e.GITHUB_CLIENT_ID) list.push({ id: 'github', label: 'GitHub', scope: 'read:user user:email', clientId: e.GITHUB_CLIENT_ID, secret: async () => e.GITHUB_CLIENT_SECRET! });
  if (e.SSO_ISSUER) list.push({ id: 'sso', label: 'Company SSO', issuer: e.SSO_ISSUER, scope: 'openid email profile', clientId: e.SSO_CLIENT_ID!, secret: async () => e.SSO_CLIENT_SECRET!, domains: e.SSO_ALLOWED_DOMAINS?.split(',').map(d => d.trim().toLowerCase()) });
  return list;
}

const GITHUB = { issuer: 'https://github.com', authorization_endpoint: 'https://github.com/login/oauth/authorize', token_endpoint: 'https://github.com/login/oauth/access_token' };

async function oidcConfig(p: SocialProvider) {
  const secret = await p.secret();
  return p.id === 'github' ? new oidc.Configuration(GITHUB, p.clientId, secret) : oidc.discovery(new URL(p.issuer!), p.clientId, secret);
}

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const rpID = new URL(ctx.config.baseUrl).hostname;
  const origin = new URL(ctx.config.baseUrl).origin;

  async function ipLimit(req: FastifyRequest) {
    const r = await takeToken(ctx.db, `auth-ip:${req.ip}`, 30, 60_000, ctx.now());
    if (!r.ok) throw tooMany();
  }

  app.get('/auth/methods', async () => ({
    social: socialProviders(ctx).map(p => ({ id: p.id, label: p.label })),
    email: true, passkey: true, password: true, phone: !!ctx.config.env_.SMS_WEBHOOK_URL || ctx.config.env !== 'production',
  }));

  app.post('/auth/email/start', async req => {
    await ipLimit(req);
    const { email } = z.object({ email: z.email() }).parse(req.body);
    await auth.startEmailLogin(ctx, email);
    return { ok: true };
  });
  app.post('/auth/email/verify', async (req, reply) => {
    await ipLimit(req);
    const body = z.object({ token: z.string().optional(), email: z.string().optional(), code: z.string().optional() }).parse(req.body);
    return completeFirstFactor(ctx, req, reply, await auth.finishEmailLogin(ctx, body));
  });

  // Phone OTP. In India the SMS sender and template must be DLT registered at the gateway.
  app.post('/auth/phone/start', async req => {
    await ipLimit(req);
    const { phone } = z.object({ phone: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +919812345678') }).parse(req.body);
    if (!(await takeToken(ctx.db, `sms:${phone}`, 3, 15 * 60_000, ctx.now())).ok) throw tooMany('Too many codes sent to this number.');
    const code = sixDigits();
    await ctx.db.query('insert into login_codes (id, email, token_hash, code_hash, expires_at) values ($1,$2,$3,$4,$5)',
      [id('lc'), `tel:${phone}`, sha256(token()), sha256(`tel:${phone}:${code}`), new Date(ctx.now().getTime() + 10 * 60_000)]);
    const hook = ctx.config.env_.SMS_WEBHOOK_URL;
    if (hook) await ctx.fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: phone, text: `${code} is your PulseGrid sign-in code.` }) });
    else if (ctx.config.env !== 'production') await ctx.mail({ to: phone, subject: 'SMS (development)', text: `${code} is your sign-in code.` });
    else throw badRequest('Phone sign-in is not configured.');
    return { ok: true };
  });
  app.post('/auth/phone/verify', async (req, reply) => {
    await ipLimit(req);
    const { phone, code } = z.object({ phone: z.string(), code: z.string() }).parse(req.body);
    const key = `tel:${phone}`;
    const row = await ctx.db.one('select * from login_codes where email = $1 and used_at is null and expires_at > $2 order by expires_at desc limit 1', [key, ctx.now()]);
    if (row) await ctx.db.query('update login_codes set attempts = attempts + 1 where id = $1', [row.id]);
    if (!row || row.attempts >= 5 || !safeEqual(row.code_hash, sha256(`${key}:${code}`))) throw unauthorized('Wrong or expired code.');
    await ctx.db.query('update login_codes set used_at = $2 where id = $1', [row.id, ctx.now()]);
    return completeFirstFactor(ctx, req, reply, await auth.findOrCreateUser(ctx, 'phone', phone, {}));
  });

  app.post('/auth/password/login', async (req, reply) => {
    await ipLimit(req);
    const { email, password } = z.object({ email: z.email(), password: z.string() }).parse(req.body);
    return completeFirstFactor(ctx, req, reply, await auth.passwordLogin(ctx, email, password));
  });

  app.post('/auth/2fa', async (req, reply) => {
    await ipLimit(req);
    const { code } = z.object({ code: z.string() }).parse(req.body);
    const key = req.cookies[PENDING_COOKIE];
    const row = key ? await ctx.db.one<{ data: any }>('select data from auth_challenges where id = $1 and expires_at > $2', [sha256(key), ctx.now()]) : undefined;
    if (!row || row.data.kind !== '2fa') throw unauthorized('Start signing in again.');
    if (!(await auth.verifySecondFactor(ctx, row.data.userId, code.trim()))) throw unauthorized('Wrong code.');
    await takeChallenge(ctx, key);
    reply.clearCookie(PENDING_COOKIE, { path: '/' });
    await startSession(ctx, req, reply, row.data.userId);
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    const s = await readSession(ctx, req);
    if (s) await ctx.db.query('delete from sessions where id = $1', [s.sessionId]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ---- Passkeys ----
  app.post('/auth/passkey/register/options', async (req, reply) => {
    const s = await requireSteppedUp(ctx, req);
    const user = (await ctx.db.one<auth.User>('select * from users where id = $1', [s.userId]))!;
    const existing = await ctx.db.many('select credential_id, transports from passkeys where user_id = $1', [s.userId]);
    const options = await generateRegistrationOptions({
      rpName: 'PulseGrid', rpID, userName: user.email ?? user.id, userDisplayName: user.name ?? user.email ?? 'User',
      excludeCredentials: existing.map(p => ({ id: p.credential_id, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    reply.setCookie(FLOW_COOKIE, await saveChallenge(ctx, { kind: 'pk-reg', challenge: options.challenge, userId: s.userId }), cookieOptions(ctx, 600));
    return options;
  });
  app.post('/auth/passkey/register/verify', async req => {
    const s = await requireSession(ctx, req);
    const flow = await takeChallenge(ctx, req.cookies[FLOW_COOKIE]);
    if (flow.kind !== 'pk-reg' || flow.userId !== s.userId) throw unauthorized();
    const result = await verifyRegistrationResponse({ response: req.body as any, expectedChallenge: flow.challenge, expectedOrigin: origin, expectedRPID: rpID });
    if (!result.verified) throw badRequest('Passkey could not be verified');
    const c = result.registrationInfo.credential;
    await ctx.db.query('insert into passkeys (id, user_id, credential_id, public_key, sign_count, transports) values ($1,$2,$3,$4,$5,$6)',
      [id('pk'), s.userId, c.id, Buffer.from(c.publicKey).toString('base64url'), c.counter, JSON.stringify(c.transports ?? [])]);
    return { ok: true };
  });
  app.post('/auth/passkey/login/options', async (req, reply) => {
    await ipLimit(req);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    reply.setCookie(FLOW_COOKIE, await saveChallenge(ctx, { kind: 'pk-auth', challenge: options.challenge }), cookieOptions(ctx, 600));
    return options;
  });
  app.post('/auth/passkey/login/verify', async (req, reply) => {
    await ipLimit(req);
    const flow = await takeChallenge(ctx, req.cookies[FLOW_COOKIE]);
    const response = req.body as any;
    const row = await ctx.db.one('select * from passkeys where credential_id = $1', [String(response?.id)]);
    if (!row || flow.kind !== 'pk-auth') throw unauthorized('Unknown passkey');
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: flow.challenge, expectedOrigin: origin, expectedRPID: rpID,
      credential: { id: row.credential_id, publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')), counter: Number(row.sign_count), transports: row.transports },
    });
    if (!result.verified) throw unauthorized('Passkey rejected');
    await ctx.db.query('update passkeys set sign_count = $2 where id = $1', [row.id, result.authenticationInfo.newCounter]);
    await startSession(ctx, req, reply, row.user_id);
    return { ok: true };
  });

  // ---- Social sign-in and SSO ----
  app.get('/auth/social/:provider/start', async (req, reply) => {
    const { provider } = req.params as { provider: string };
    const { returnTo, link } = req.query as { returnTo?: string; link?: string };
    const p = socialProviders(ctx).find(x => x.id === provider);
    if (!p) throw notFound('Sign-in method');
    let linkUserId: string | undefined;
    if (link) {
      const s = await requireSession(ctx, req);
      if (!s.steppedUp) throw forbidden('Confirm it is you before linking a sign-in method.');
      linkUserId = s.userId;
    }
    const config = await oidcConfig(p);
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: `${ctx.config.baseUrl}/auth/social/${p.id}/callback`, scope: p.scope, state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      ...(p.id === 'apple' ? { response_mode: 'form_post' } : {}),
    });
    const flow = await saveChallenge(ctx, { kind: 'social', provider: p.id, verifier, state, nonce, linkUserId, returnTo: safeReturn(returnTo) });
    // Apple posts the callback cross-site, which SameSite=Lax cookies do not survive.
    reply.setCookie(FLOW_COOKIE, flow, { ...cookieOptions(ctx, 600), ...(p.id === 'apple' ? { sameSite: 'none' as const, secure: true } : {}) });
    return reply.redirect(url.href);
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/auth/social/:provider/callback',
    handler: async (req, reply) => {
      const { provider } = req.params as { provider: string };
      const p = socialProviders(ctx).find(x => x.id === provider);
      const flow = await takeChallenge(ctx, req.cookies[FLOW_COOKIE]);
      if (!p || flow.kind !== 'social' || flow.provider !== provider) throw unauthorized();
      const config = await oidcConfig(p);
      const current = new URL(req.url, ctx.config.baseUrl);
      if (req.method === 'POST') current.search = new URLSearchParams(req.body as Record<string, string>).toString();
      const tokens = await oidc.authorizationCodeGrant(config, current, {
        pkceCodeVerifier: flow.verifier, expectedState: flow.state, ...(p.id === 'github' ? {} : { expectedNonce: flow.nonce }),
      });
      let subject: string, profile: { email?: string; emailVerified?: boolean; name?: string };
      if (p.id === 'github') {
        const headers = { authorization: `Bearer ${tokens.access_token}`, 'user-agent': 'pulsegrid', accept: 'application/vnd.github+json' };
        const me: any = await (await ctx.fetch('https://api.github.com/user', { headers })).json();
        const emails: any = await (await ctx.fetch('https://api.github.com/user/emails', { headers })).json();
        const primary = Array.isArray(emails) ? emails.find(e => e.primary && e.verified) : undefined;
        subject = String(me.id);
        profile = { email: primary?.email, emailVerified: !!primary, name: me.name ?? me.login };
      } else {
        const claims = tokens.claims();
        if (!claims) throw unauthorized('The provider returned no identity.');
        subject = claims.sub;
        // Microsoft work accounts may carry unverified emails; only trust an explicit verification.
        const verified = claims.email_verified === true || claims.email_verified === 'true' || p.id === 'sso' || claims.xms_edov === true;
        profile = { email: claims.email as string | undefined, emailVerified: verified, name: claims.name as string | undefined };
        if (p.domains && !p.domains.includes(profile.email?.split('@')[1]?.toLowerCase() ?? '')) throw forbidden('Your email domain is not allowed for SSO.');
      }
      if (flow.linkUserId) {
        const taken = await ctx.db.one<{ user_id: string }>('select user_id from identities where provider = $1 and provider_subject = $2', [p.id, subject]);
        if (taken && taken.user_id !== flow.linkUserId) throw new AppError(409, 'conflict', 'That account is linked to another user.');
        await ctx.db.query('insert into identities (id, user_id, provider, provider_subject) values ($1,$2,$3,$4) on conflict (provider, provider_subject) do nothing',
          [id('idn'), flow.linkUserId, p.id, subject]);
        return reply.redirect('/settings');
      }
      const result = await completeFirstFactor(ctx, req, reply, await auth.findOrCreateUser(ctx, p.id, subject, profile));
      return reply.redirect('needsSecondFactor' in result ? `/login?step=2fa&returnTo=${encodeURIComponent(flow.returnTo)}` : flow.returnTo);
    },
  });

  // ---- Step-up, 2FA setup, password, devices ----
  app.post('/auth/step-up', async req => {
    const s = await requireSession(ctx, req);
    const { code, password, emailCode } = z.object({ code: z.string().optional(), password: z.string().optional(), emailCode: z.string().optional() }).parse(req.body);
    const user = (await ctx.db.one<auth.User>('select * from users where id = $1', [s.userId]))!;
    let ok = false;
    if (user.totp_enabled) ok = !!code && await auth.verifySecondFactor(ctx, s.userId, code);
    else if (password && user.email) ok = (await auth.passwordLogin(ctx, user.email, password)) === s.userId;
    else if (emailCode && user.email) ok = (await auth.finishEmailLogin(ctx, { email: user.email, code: emailCode })) === s.userId;
    if (!ok) throw unauthorized('Could not confirm it is you.');
    await ctx.db.query('update sessions set step_up_at = $2 where id = $1', [s.sessionId, ctx.now()]);
    return { ok: true };
  });

  app.post('/auth/totp/begin', async req => auth.beginTotp(ctx, (await requireSteppedUp(ctx, req)).userId));
  app.post('/auth/totp/confirm', async req => {
    const s = await requireSteppedUp(ctx, req);
    const { code } = z.object({ code: z.string() }).parse(req.body);
    return { recoveryCodes: await auth.confirmTotp(ctx, s.userId, code) };
  });
  app.post('/auth/password', async req => {
    const s = await requireSteppedUp(ctx, req);
    await auth.setPassword(ctx, s.userId, z.object({ password: z.string() }).parse(req.body).password);
    await ctx.db.query('delete from sessions where user_id = $1 and id <> $2', [s.userId, s.sessionId]);
    return { ok: true };
  });

  app.get('/auth/sessions', async req => {
    const s = await requireSession(ctx, req);
    const rows = await ctx.db.many('select id, device_info, ip, created_at, last_seen_at from sessions where user_id = $1 and expires_at > $2 order by last_seen_at desc', [s.userId, ctx.now()]);
    return rows.map(r => ({ id: r.id, device: r.device_info, ip: r.ip, createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: r.id === s.sessionId }));
  });
  app.delete('/auth/sessions/:id', async req => {
    const s = await requireSession(ctx, req);
    await ctx.db.query('delete from sessions where id = $1 and user_id = $2', [(req.params as any).id, s.userId]);
    return { ok: true };
  });
}

/** Only same-site paths: never redirect to another origin after sign-in. */
export const safeReturn = (v: string | undefined) => (v && /^\/(?![/\\])[^\r\n]*$/.test(v) ? v : '/');

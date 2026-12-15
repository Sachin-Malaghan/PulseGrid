// OAuth consent screen (design §6.6): the person sees the client, scopes, platforms and limits before granting.
import type { FastifyInstance } from 'fastify';
import type Provider from 'oidc-provider';
import { AUTONOMY_LEVELS, DELEGABLE_SCOPES, PLATFORMS, PLATFORM_IDS } from '@pulsegrid/shared';
import type { Actor, Ctx } from '../context.ts';
import { forbidden } from '../lib/errors.ts';
import { hmac, safeEqual } from '../lib/crypto.ts';
import { readSession } from '../modules/auth/guard.ts';
import { FIRST_PARTY_CLIENTS } from '../modules/auth/oauth.ts';
import { createGrant } from '../modules/agents.ts';
import { myWorkspaces } from '../modules/workspaces.ts';

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const SCOPE_TEXT: Record<string, string> = {
  read: 'See posts, accounts and media', draft: 'Create and edit drafts', publish: 'Publish, schedule and cancel (subject to the level below)',
  media: 'Upload media', analytics: 'Read analytics', 'inbox.read': 'Read comments and messages', 'inbox.draft': 'Draft replies', 'inbox.reply': 'Send replies (subject to the level below)',
};
const LEVEL_TEXT: Record<string, string> = {
  read_only: 'Read-only', draft_only: 'Draft-only: you review and publish (recommended)', approval_required: 'Approval required for everything it sends',
  limited_autopublish: 'Limited autopublish, within caps', full_autopublish: 'Full autopublish. It can post without asking you.',
};

const page = (body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Allow access</title>
<style>body{font:16px/1.5 system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}fieldset{border:1px solid #8884;border-radius:8px;margin:1rem 0}label{display:block}button{font:inherit;padding:.6rem 1.2rem;margin-right:.5rem;border-radius:8px}
input[type=number]{width:6rem}.warn{color:#b45309}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style>${body}`;

export function consentRoutes(app: FastifyInstance, ctx: Ctx, provider: Provider) {
  const csrf = (uid: string, userId: string) => hmac(ctx.config.cookieSecret, `consent:${uid}:${userId}`);
  const html = (reply: any, body: string) => reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
    .send(page(body));

  app.get('/oauth-interaction/:uid', async (req, reply) => {
    const details = await provider.interactionDetails(req.raw, reply.raw);
    const session = await readSession(ctx, req);
    if (!session) return reply.redirect(`/login?returnTo=${encodeURIComponent(req.url)}`);
    const client = await provider.Client.find(String(details.params.client_id));
    const firstParty = FIRST_PARTY_CLIENTS.has(String(details.params.client_id));
    // Granting an agent access is sensitive: sign in again if this session is not fresh.
    if (!firstParty && !session.steppedUp) return reply.redirect(`/login?returnTo=${encodeURIComponent(req.url)}`);
    const name = client?.clientName ?? String(details.params.client_id);
    const requested = String(details.params.scope ?? '').split(' ');
    const scopes = DELEGABLE_SCOPES.filter(s => requested.includes(s));
    const offered = scopes.length ? scopes : (['read', 'draft'] as const);
    const workspaces = await myWorkspaces(ctx, session.userId);
    const hidden = `<input type="hidden" name="csrf" value="${csrf(details.uid, session.userId)}">`;
    const host = new URL(String(details.params.redirect_uri)).host || String(details.params.redirect_uri);
    const agentForm = `
      <label>Workspace <select name="workspaceId">${workspaces.map(w => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></label>
      <fieldset><legend>It may</legend>${offered.map(s => `<label><input type="checkbox" name="scope" value="${s}" checked> ${SCOPE_TEXT[s]}</label>`).join('')}</fieldset>
      <fieldset><legend>Autonomy</legend>${AUTONOMY_LEVELS.map(l => `<label${l.endsWith('autopublish') ? ' class="warn"' : ''}><input type="radio" name="autonomy" value="${l}"${l === 'draft_only' ? ' checked' : ''}> ${LEVEL_TEXT[l]}</label>`).join('')}</fieldset>
      <fieldset><legend>Platforms (none ticked means all)</legend>${PLATFORM_IDS.map(p => `<label><input type="checkbox" name="platform" value="${p}"> ${esc(PLATFORMS[p].name)}</label>`).join('')}</fieldset>
      <label>Posts per day <input type="number" name="dailyPostCap" value="10" min="0" max="1000"></label>
      <label>Posts per 30 days <input type="number" name="monthlyPostCap" value="200" min="0" max="20000"></label>`;
    return html(reply, `<h1>${firstParty ? 'Sign in to' : 'Allow'} ${esc(name)}</h1>
      <p>${firstParty ? 'This is the official app. It gets the same access as you.' : `After you decide you will be sent to <strong>${esc(host)}</strong>. Only continue if you started this.`}</p>
      <form method="post" action="/oauth-interaction/${esc(details.uid)}">${hidden}${firstParty ? '' : agentForm}
      <p><button name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></p></form>`);
  });

  app.post('/oauth-interaction/:uid', async (req, reply) => {
    const details = await provider.interactionDetails(req.raw, reply.raw);
    const session = await readSession(ctx, req);
    const form = new URLSearchParams(req.body as Record<string, string>);
    const fields = req.body as Record<string, string | string[]>;
    const list = (k: string) => ([] as string[]).concat(fields[k] ?? []);
    if (!session || !safeEqual(form.get('csrf') ?? '', csrf(details.uid, session.userId))) throw forbidden('This form expired. Start again.');

    const finish = async (result: Record<string, unknown>) => {
      const to = await provider.interactionResult(req.raw, reply.raw, result as any, { mergeWithLastSubmission: false });
      return reply.redirect(to, 303);
    };
    if (fields.decision !== 'allow') return finish({ error: 'access_denied', error_description: 'The user denied access' });

    const clientId = String(details.params.client_id);
    const requested = String(details.params.scope ?? '').split(' ').filter(Boolean);
    let granted = requested;
    if (!FIRST_PARTY_CLIENTS.has(clientId)) {
      if (!session.steppedUp) throw forbidden('Sign in again to grant access');
      const workspace = (await myWorkspaces(ctx, session.userId)).find(w => w.id === fields.workspaceId);
      if (!workspace) throw forbidden('Choose one of your workspaces');
      const actor: Actor = { type: 'user', id: session.userId, userId: session.userId, workspaceId: workspace.id, role: workspace.role, scopes: [] };
      const scopes = list('scope');
      const client = await provider.Client.find(clientId);
      await createGrant(ctx, actor, clientId, client?.clientName ?? clientId, {
        scopes: scopes as any, autonomy: String(fields.autonomy) as any, platformAllowlist: list('platform') as any,
        limits: { dailyPostCap: Number(fields.dailyPostCap ?? 10), monthlyPostCap: Number(fields.monthlyPostCap ?? 200) },
      });
      granted = [...requested.filter(s => s === 'openid' || s === 'offline_access'), ...scopes];
    }

    const grant = new provider.Grant({ accountId: session.userId, clientId });
    grant.addOIDCScope(granted.filter(s => s === 'openid' || s === 'offline_access').join(' '));
    const apiScopes = granted.filter(s => s !== 'openid' && s !== 'offline_access').join(' ');
    grant.addOIDCScope(apiScopes);
    const resources = ([] as string[]).concat((details.params.resource as string | string[] | undefined) ?? `${ctx.config.baseUrl}/mcp`);
    for (const r of resources) grant.addResourceScope(r, apiScopes);
    return finish({ login: { accountId: session.userId }, consent: { grantId: await grant.save() } });
  });
}

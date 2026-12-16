// Outbox dispatcher: fans domain events out to notifications (in-app, email, push, live) and signed webhooks.
import { emit, type Ctx } from '../context.ts';
import { hmac, id, token } from '../lib/crypto.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { safeFetch } from '../lib/net.ts';
import type { Job } from '../lib/queue.ts';

export const WEBHOOK_EVENTS = [
  'post.edited', 'post.deleted', 'post.action.failed',
  'automation.ran', 'post.partial', 'quota.threshold', 'connection.preflight_failed',
  'post.created', 'post.scheduled', 'post.published', 'post.failed', 'post.cancelled', 'target.published', 'target.failed',
  'target.action_required', 'approval.requested', 'comment.received', 'connection.needs_reauth', 'agent.paused',
];

const NOTIFY: Record<string, { title: string; roles: string[] }> = {
  'post.published': { title: 'Your post was published', roles: ['owner', 'admin', 'editor', 'approver'] },
  'post.failed': { title: 'A post failed to publish', roles: ['owner', 'admin', 'editor', 'approver'] },
  'target.action_required': { title: 'Time to post: open the app to finish', roles: ['owner', 'admin', 'editor'] },
  'approval.requested': { title: 'Approval needed', roles: ['owner', 'admin', 'approver'] },
  'comment.received': { title: 'New comment', roles: ['owner', 'admin', 'editor'] },
  'connection.needs_reauth': { title: 'Reconnect an account', roles: ['owner', 'admin'] },
  'automation.ran': { title: 'An automation ran', roles: ['owner', 'admin'] },
  'agent.paused': { title: 'An AI agent was paused', roles: ['owner', 'admin'] },
};

async function push(ctx: Ctx, userId: string, title: string, data: unknown) {
  const tokens = await ctx.db.many('select push_token from device_tokens where user_id = $1', [userId]);
  if (!tokens.length) return;
  await ctx.fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(tokens.map(t => ({ to: t.push_token, title, data }))),
  }).catch(() => undefined);
}

export async function dispatchOutbox(ctx: Ctx, batch = 100): Promise<number> {
  const after: (() => Promise<void>)[] = [];
  const count = await ctx.db.tx(async () => {
    const events = await ctx.db.many('select * from outbox where published_at is null order by created_at limit $1 for update skip locked', [batch]);
    for (const e of events) {
      const hooks = await ctx.db.many(`select id from webhooks where workspace_id = $1 and status = 'active' and events ? $2`, [e.workspace_id, e.event_type]);
      for (const h of hooks) {
        const deliveryId = id('whd');
        await ctx.db.query('insert into webhook_deliveries (id, workspace_id, webhook_id, event_id, event_type, payload, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
          [deliveryId, e.workspace_id, h.id, e.id, e.event_type, e.payload, ctx.now()]);
        await ctx.queue.add('webhook', { deliveryId }, { workspaceId: e.workspace_id, maxAttempts: 8 });
      }
      const notify = NOTIFY[e.event_type];
      if (notify) {
        const members = await ctx.db.many(
          `select m.user_id, u.email from workspace_members m join users u on u.id = m.user_id where m.workspace_id = $1 and m.role = any(string_to_array($2, ','))`,
          [e.workspace_id, notify.roles.join(',')]);
        for (const m of members) {
          await ctx.db.query('insert into notifications (id, user_id, workspace_id, type, payload, created_at) values ($1,$2,$3,$4,$5,$6)',
            [id('ntf'), m.user_id, e.workspace_id, e.event_type, { ...e.payload, title: notify.title }, ctx.now()]);
          after.push(() => push(ctx, m.user_id, notify.title, { type: e.event_type, ...e.payload }));
          if (m.email && ['post.failed', 'approval.requested', 'connection.needs_reauth', 'agent.paused', 'target.action_required'].includes(e.event_type)) {
            after.push(() => ctx.mail({ to: m.email, subject: notify.title, text: `${notify.title}.\n\n${ctx.config.baseUrl}` }).catch(() => undefined));
          }
        }
      }
      after.push(async () => { ctx.live.emit(e.workspace_id, { type: e.event_type, payload: e.payload }); });
      await ctx.db.query('update outbox set published_at = $2 where id = $1', [e.id, ctx.now()]);
    }
    return events.length;
  });
  // Network side effects only after the fan-out is committed.
  await Promise.all(after.map(f => f().catch(err => console.error(JSON.stringify({ level: 'warn', msg: 'notify failed', error: err.message })))));
  return count;
}

export function webhookHandler(ctx: Ctx) {
  return async (job: Job) => {
    const d = await ctx.db.one(
      `select d.*, w.url, w.secret_enc, w.status as hook_status from webhook_deliveries d join webhooks w on w.id = d.webhook_id where d.id = $1`, [job.payload.deliveryId]);
    if (!d || d.hook_status !== 'active') return;
    const body = JSON.stringify({ id: d.event_id, type: d.event_type, createdAt: new Date(d.created_at).toISOString(), data: d.payload });
    const ts = Math.floor(ctx.now().getTime() / 1000);
    let status: string, ok = false;
    try {
      const res = await safeFetch(d.url, {
        method: 'POST', body,
        headers: { 'content-type': 'application/json', 'x-pulsegrid-event': d.event_type, 'x-pulsegrid-delivery': d.id, 'x-pulsegrid-signature': `t=${ts},v1=${hmac(ctx.vault.decrypt(d.secret_enc, d.webhook_id), `${ts}.${body}`)}` },
      }, ctx.fetch);
      status = String(res.status);
      ok = res.ok;
    } catch (e: any) {
      status = String(e.message).slice(0, 200);
    }
    await ctx.db.query('update webhook_deliveries set attempts = attempts + 1, last_response = $2, status = $3 where id = $1',
      [d.id, status, ok ? 'delivered' : job.attempts >= job.maxAttempts ? 'failed' : 'pending']);
    if (!ok) throw new Error(`Webhook delivery failed: ${status}`);
  };
}

export async function createWebhook(ctx: Ctx, workspaceId: string, url: string, events: string[]) {
  const unknown = events.filter(e => !WEBHOOK_EVENTS.includes(e));
  if (!events.length || unknown.length) throw badRequest(`Choose events from: ${WEBHOOK_EVENTS.join(', ')}`);
  const { assertPublicUrl } = await import('../lib/net.ts');
  await assertPublicUrl(url);
  const webhookId = id('wh');
  const secret = `whsec_${token()}`;
  await ctx.db.query('insert into webhooks (id, workspace_id, url, secret_enc, events) values ($1,$2,$3,$4,$5)',
    [webhookId, workspaceId, url, ctx.vault.encrypt(secret, webhookId), JSON.stringify(events)]);
  return { id: webhookId, url, events, secret };
}

export async function replayDelivery(ctx: Ctx, workspaceId: string, deliveryId: string) {
  const d = await ctx.db.one('select 1 from webhook_deliveries where id = $1 and workspace_id = $2', [deliveryId, workspaceId]);
  if (!d) throw notFound('Delivery');
  await ctx.db.query(`update webhook_deliveries set status = 'pending' where id = $1`, [deliveryId]);
  await ctx.queue.add('webhook', { deliveryId }, { workspaceId, maxAttempts: 3 });
}

export { emit };

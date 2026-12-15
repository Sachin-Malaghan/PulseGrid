// Plans, usage metering and payments (design §18). Limits are enforced only when BILLING_ENABLED=true.
import type { Actor, Ctx } from '../context.ts';
import { hmac, id, safeEqual } from '../lib/crypto.ts';
import { AppError, badRequest, unauthorized } from '../lib/errors.ts';

export interface Plan { id: string; name: string; priceInr: number; limits: { accounts: number; postsPerMonth: number; storageBytes: number; apiCallsPerMonth: number; members: number } }
const GB = 1024 ** 3;
// Proposal prices: set real ones after beta, once platform API costs are known.
export const PLANS: Plan[] = [
  { id: 'free', name: 'Free', priceInr: 0, limits: { accounts: 3, postsPerMonth: 30, storageBytes: GB, apiCallsPerMonth: 1000, members: 1 } },
  { id: 'pro', name: 'Pro', priceInr: 799, limits: { accounts: 15, postsPerMonth: 600, storageBytes: 20 * GB, apiCallsPerMonth: 50_000, members: 3 } },
  { id: 'business', name: 'Business', priceInr: 2999, limits: { accounts: 50, postsPerMonth: 5000, storageBytes: 200 * GB, apiCallsPerMonth: 500_000, members: 25 } },
];

export async function recordUsage(ctx: Ctx, workspaceId: string, type: string, quantity: number, ref?: string) {
  await ctx.db.query('insert into usage_events (id, workspace_id, type, quantity, occurred_at, ref_id) values ($1,$2,$3,$4,$5,$6)',
    [id('use'), workspaceId, type, quantity, ctx.now(), ref ?? null]);
}

async function planOf(ctx: Ctx, workspaceId: string) {
  const w = await ctx.db.one<{ plan_id: string }>('select plan_id from workspaces where id = $1', [workspaceId]);
  return PLANS.find(p => p.id === w?.plan_id) ?? PLANS[0]!;
}

export async function usage(ctx: Ctx, workspaceId: string) {
  const month = new Date(Date.UTC(ctx.now().getUTCFullYear(), ctx.now().getUTCMonth(), 1));
  const sum = async (type: string) => Number((await ctx.db.one('select coalesce(sum(quantity),0) as n from usage_events where workspace_id = $1 and type = $2 and occurred_at >= $3', [workspaceId, type, month]))!.n);
  const count = async (sql: string) => Number((await ctx.db.one(sql, [workspaceId]))!.n);
  return {
    accounts: await count('select count(*) as n from social_accounts where workspace_id = $1'),
    members: await count('select count(*) as n from workspace_members where workspace_id = $1'),
    storageBytes: await count('select coalesce(sum(size_bytes),0) as n from media_assets where workspace_id = $1'),
    postsPerMonth: await sum('post_published'),
    apiCallsPerMonth: await sum('api_call'),
    mediaMinutes: await sum('media_minutes'),
  };
}

export async function planLimit(ctx: Ctx, workspaceId: string, key: keyof Plan['limits'], adding = 1) {
  if (!ctx.config.billingEnabled) return;
  const plan = await planOf(ctx, workspaceId);
  const used = (await usage(ctx, workspaceId))[key];
  if (used + adding > plan.limits[key]) throw new AppError(402, 'plan_limit', `Your ${plan.name} plan limit for ${key} is reached. Upgrade to continue.`);
}

export async function billingSummary(ctx: Ctx, workspaceId: string) {
  return {
    enabled: ctx.config.billingEnabled,
    plan: await planOf(ctx, workspaceId), plans: PLANS, usage: await usage(ctx, workspaceId),
    invoices: await ctx.db.many('select provider_invoice_id as id, amount, currency, status, issued_at as "issuedAt" from invoices where workspace_id = $1 order by issued_at desc limit 24', [workspaceId]),
  };
}

export interface PaymentProvider {
  id: string;
  /** Returns a hosted checkout URL: card data never reaches this server. */
  checkout(workspaceId: string, planId: string): Promise<string>;
  handleWebhook(raw: Buffer, headers: Record<string, any>): Promise<void>;
}

async function once(ctx: Ctx, provider: string, eventId: string) {
  const r = await ctx.db.query('insert into webhook_events (provider, event_id) values ($1,$2) on conflict do nothing', [provider, eventId]);
  return r.rowCount > 0;
}

async function setSubscription(ctx: Ctx, provider: string, sub: { id: string; workspaceId: string; planId: string; status: string; start?: Date; end?: Date }) {
  if (!PLANS.some(p => p.id === sub.planId)) return;
  await ctx.db.query(
    `insert into subscriptions (id, workspace_id, plan_id, provider, provider_sub_id, status, period_start, period_end)
     values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (provider_sub_id) do update set status = excluded.status, plan_id = excluded.plan_id, period_start = excluded.period_start, period_end = excluded.period_end`,
    [id('sub'), sub.workspaceId, sub.planId, provider, sub.id, sub.status, sub.start ?? null, sub.end ?? null]);
  const active = sub.status === 'active' || sub.status === 'trialing';
  // Past-due subscriptions keep their plan during dunning; only cancellation downgrades.
  if (active || ['cancelled', 'canceled', 'halted', 'completed', 'expired', 'unpaid'].includes(sub.status)) {
    await ctx.db.query('update workspaces set plan_id = $2 where id = $1', [sub.workspaceId, active ? sub.planId : 'free']);
  }
}

async function addInvoice(ctx: Ctx, workspaceId: string, invoiceId: string, amount: number, currency: string, status: string) {
  await ctx.db.query(
    'insert into invoices (id, workspace_id, provider_invoice_id, amount, currency, status) values ($1,$2,$3,$4,$5,$6) on conflict (provider_invoice_id) do update set status = excluded.status',
    [id('inv'), workspaceId, invoiceId, amount, currency, status]);
}

export function razorpay(ctx: Ctx): PaymentProvider {
  const e = ctx.config.env_;
  return {
    id: 'razorpay',
    async checkout(workspaceId, planId) {
      const providerPlan = e[`RAZORPAY_PLAN_${planId.toUpperCase()}`];
      if (!e.RAZORPAY_KEY_ID || !providerPlan) throw badRequest('Razorpay is not configured on this server');
      const res = await ctx.fetch('https://api.razorpay.com/v1/subscriptions', {
        method: 'POST',
        headers: { authorization: `Basic ${Buffer.from(`${e.RAZORPAY_KEY_ID}:${e.RAZORPAY_KEY_SECRET}`).toString('base64')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ plan_id: providerPlan, total_count: 120, notes: { workspaceId, planId } }),
      });
      const data: any = await res.json();
      if (!res.ok) throw badRequest(data.error?.description ?? 'Razorpay rejected the request');
      return data.short_url;
    },
    async handleWebhook(raw, headers) {
      const secret = e.RAZORPAY_WEBHOOK_SECRET;
      if (!secret || !safeEqual(hmac(secret, raw), String(headers['x-razorpay-signature'] ?? ''))) throw unauthorized('Bad signature');
      const event = JSON.parse(raw.toString());
      const s = event.payload?.subscription?.entity;
      await ctx.db.tx(async () => {
        if (!(await once(ctx, 'razorpay', String(headers['x-razorpay-event-id'] ?? hmac(secret, raw))))) return;
        if (!s?.notes?.workspaceId) return;
        await setSubscription(ctx, 'razorpay', { id: s.id, workspaceId: s.notes.workspaceId, planId: s.notes.planId, status: s.status, start: s.current_start ? new Date(s.current_start * 1000) : undefined, end: s.current_end ? new Date(s.current_end * 1000) : undefined });
        const p = event.payload?.payment?.entity;
        if (p) await addInvoice(ctx, s.notes.workspaceId, p.invoice_id ?? p.id, p.amount, p.currency, p.status);
      });
    },
  };
}

export function stripe(ctx: Ctx): PaymentProvider {
  const e = ctx.config.env_;
  return {
    id: 'stripe',
    async checkout(workspaceId, planId) {
      const price = e[`STRIPE_PRICE_${planId.toUpperCase()}`];
      if (!e.STRIPE_SECRET_KEY || !price) throw badRequest('Stripe is not configured on this server');
      const res = await ctx.fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST', headers: { authorization: `Bearer ${e.STRIPE_SECRET_KEY}` },
        body: new URLSearchParams({
          mode: 'subscription', 'line_items[0][price]': price, 'line_items[0][quantity]': '1',
          'subscription_data[metadata][workspaceId]': workspaceId, 'subscription_data[metadata][planId]': planId,
          success_url: `${ctx.config.baseUrl}/billing?paid=1`, cancel_url: `${ctx.config.baseUrl}/billing`,
        }),
      });
      const data: any = await res.json();
      if (!res.ok) throw badRequest(data.error?.message ?? 'Stripe rejected the request');
      return data.url;
    },
    async handleWebhook(raw, headers) {
      const secret = e.STRIPE_WEBHOOK_SECRET;
      const parts = Object.fromEntries(String(headers['stripe-signature'] ?? '').split(',').map(p => p.split('=') as [string, string]));
      const fresh = Math.abs(ctx.now().getTime() / 1000 - Number(parts.t)) < 300;
      if (!secret || !fresh || !safeEqual(hmac(secret, `${parts.t}.${raw}`), parts.v1 ?? '')) throw unauthorized('Bad signature');
      const event = JSON.parse(raw.toString());
      const o = event.data.object;
      await ctx.db.tx(async () => {
        if (!(await once(ctx, 'stripe', event.id))) return;
        if (event.type.startsWith('customer.subscription.') && o.metadata?.workspaceId) {
          await setSubscription(ctx, 'stripe', { id: o.id, workspaceId: o.metadata.workspaceId, planId: o.metadata.planId, status: o.status });
        }
        const workspaceId = o.subscription_details?.metadata?.workspaceId ?? o.parent?.subscription_details?.metadata?.workspaceId;
        if (event.type.startsWith('invoice.') && workspaceId) await addInvoice(ctx, workspaceId, o.id, o.amount_due, o.currency.toUpperCase(), o.status);
      });
    },
  };
}

export const paymentProviders = (ctx: Ctx) => ({ razorpay: razorpay(ctx), stripe: stripe(ctx) });
export type BillingActor = Actor;

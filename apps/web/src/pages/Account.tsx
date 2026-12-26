import type { QuotaStatus } from '@pulsegrid/shared';
import { useState, type FormEvent } from 'react';
import type { Me } from '../App.tsx';
import { api, useAction, useData, when } from '../api.ts';
import { Empty, ErrorText, Loading, Page, Platform } from '../ui.tsx';
import { ask, copy, sure, toast } from '../feedback.tsx';

const ROLES = ['admin', 'editor', 'approver', 'viewer'];

export function Team({ me }: { me: Me }) {
  const members = useData<{ userId: string; email: string; role: string }[]>('/members');
  const { busy, error, run } = useAction();
  const manage = me.role === 'owner' || me.role === 'admin';
  const invite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { await api('/invites', 'POST', { email: f.get('email'), role: f.get('role') }); form.reset(); toast('Invite sent.'); });
  };
  return (
    <Page title="Team & roles">
      <ErrorText error={error ?? members.error} />
      <p className="hint">With an approver in the team, editors’ posts wait for approval.</p>
      {members.loading && <Loading />}
      <div className="table-wrap"><table>
        <thead><tr><th>Email</th><th>Role</th><th /></tr></thead>
        <tbody>{members.data?.map(m => (
          <tr key={m.userId}>
            <td>{m.email}</td>
            <td>{manage && m.role !== 'owner'
              ? <select aria-label={`Role of ${m.email}`} value={m.role} onChange={e => run(async () => { await api(`/members/${m.userId}`, 'PATCH', { role: e.target.value }); members.reload(); toast('Role changed.'); })}>{ROLES.map(r => <option key={r}>{r}</option>)}</select>
              : m.role}</td>
            <td>{manage && m.role !== 'owner' && <button className="link" onClick={async () => await sure(`Remove ${m.email}?`, 'Remove', 'They lose access to this workspace.') && run(async () => { await api(`/members/${m.userId}`, 'DELETE'); members.reload(); })}>Remove</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {manage && (
        <form className="panel row" onSubmit={invite}>
          <label>Invite by email<input name="email" type="email" required /></label>
          <label>Role<select name="role" defaultValue="editor">{ROLES.map(r => <option key={r}>{r}</option>)}</select></label>
          <button disabled={busy}>Send invite</button>
        </form>
      )}
    </Page>
  );
}

interface BillingData {
  enabled: boolean; plan: { id: string; name: string; limits: Record<string, number> };
  plans: { id: string; name: string; priceInr: number }[]; usage: Record<string, number>;
  invoices: { id: string; amount: number; currency: string; status: string; issuedAt: string }[];
}

export function Billing() {
  const { data, error: loadError } = useData<BillingData>('/billing');
  const { error, run } = useAction();
  const buy = (provider: string, planId: string) => run(async () => { window.location.assign((await api('/billing/checkout', 'POST', { provider, planId })).url); });
  return (
    <Page title="Billing">
      <ErrorText error={error ?? loadError} />
      {data && !data.enabled && <p className="notice">Billing is off: no limits are enforced.</p>}
      {data && (
        <>
          <p>Current plan: <strong>{data.plan.name}</strong></p>
          <div className="table-wrap"><table>
            <thead><tr><th>Usage this month</th><th>Used</th><th>Plan limit</th></tr></thead>
            <tbody>{Object.entries(data.plan.limits).map(([k, limit]) => {
              const label = ({ accounts: 'Connected accounts', postsPerMonth: 'Posts this month', storageBytes: 'Media storage', apiCallsPerMonth: 'API calls this month', members: 'Team members' } as Record<string, string>)[k] ?? k;
              const show = (n: number) => k === 'storageBytes' ? `${(n / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB` : Math.round(n).toLocaleString();
              return <tr key={k}><td>{label}</td><td>{show(data.usage[k] ?? 0)}</td><td>{show(limit)}</td></tr>;
            })}</tbody>
          </table></div>
          {data.enabled && <div className="row">{data.plans.filter(p => p.priceInr).map(p => (
            <figure key={p.id} className="panel">
              <strong>{p.name}</strong><p>₹{p.priceInr}/month</p>
              <button onClick={() => buy('razorpay', p.id)}>Pay with Razorpay</button>
              <button className="secondary" onClick={() => buy('stripe', p.id)}>Pay with Stripe</button>
            </figure>
          ))}</div>}
          {!!data.invoices.length && (
            <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>{data.invoices.map(i => <tr key={i.id}><td>{when(i.issuedAt)}</td><td>{(i.amount / 100).toFixed(2)} {i.currency}</td><td>{i.status}</td></tr>)}</tbody>
            </table></div>
          )}
        </>
      )}
    </Page>
  );
}

/** Today's publishing limits, with reset times in India time. */
function Quotas() {
  const { data } = useData<QuotaStatus[]>('/quotas');
  const ist = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  return (
    <>
      <h2>Publishing quotas</h2>
      {data && !data.length && <p className="hint">None of your connected accounts has a daily limit.</p>}
      <ul className="list">
        {data?.map(q => (
          <li key={q.accountId}>
            <div className="row"><Platform id={q.platform} /><strong>{q.accountName}</strong><span>{q.used} of {q.limit}{q.scope === 'project' && ' (shared by all accounts)'}</span></div>
            <meter min={0} max={q.limit} low={q.limit * 0.7} high={q.limit * 0.9} optimum={0} value={q.used} aria-label={`${q.accountName}: ${q.used} of ${q.limit} used`} />
            <small>Resets {ist(q.resetsAt)} IST</small>
          </li>
        ))}
      </ul>
    </>
  );
}

const KINDS: Record<string, string> = { post: 'Post template', reply: 'Saved reply', brand_voice: 'Brand voice', signature: 'Signature' };
/** "Edge on Windows" rather than the raw browser string, which stays in the tooltip. */
function deviceName(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = ([['Edg/', 'Edge'], ['OPR/', 'Opera'], ['Firefox/', 'Firefox'], ['Claude/', 'Claude app'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari']] as const).find(([k]) => ua.includes(k))?.[1];
  const system = ([['Android', 'Android'], ['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Windows', 'Windows'], ['Mac OS', 'Mac'], ['Linux', 'Linux']] as const).find(([k]) => ua.includes(k))?.[1];
  return browser ? `${browser}${system ? ` on ${system}` : ''}` : ua === 'node' ? 'A script' : ua.slice(0, 40);
}

export function Settings({ me }: { me: Me }) {
  const sessions = useData<{ id: string; device: string | null; lastSeenAt: string; current: boolean }[]>('/auth/sessions');
  const notifications = useData<{ id: string; payload: { title: string }; at: string; readAt: string | null }[]>('/notifications');
  const templates = useData<{ id: string; name: string; kind: string }[]>('/templates');
  const [totp, setTotp] = useState<{ secret: string; uri: string }>();
  const [recovery, setRecovery] = useState<string[]>();
  const { error, run } = useAction();

  const [allNotes, setAllNotes] = useState(false);
  const [allSessions, setAllSessions] = useState(false);
  const setPassword = async () => {
    const password = await ask({ title: 'Set a password', text: 'Use at least 10 characters. Your other devices are signed out.', label: 'New password', type: 'password', minLength: 10 });
    if (password) void run(async () => { await api('/auth/password', 'POST', { password }); toast('Password set. Other sessions were signed out.'); sessions.reload(); });
  };
  const confirmTotp = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code'));
    void run(async () => setRecovery((await api('/auth/totp/confirm', 'POST', { code })).recoveryCodes));
  };
  const saveTemplate = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void run(async () => { await api('/templates', 'POST', body); form.reset(); templates.reload(); toast('Saved.'); });
  };

  return (
    <Page title="Settings">
      <ErrorText error={error} />
      <Quotas />
      <h2>Security</h2>
      <div className="row">
        {!me.user.totpEnabled && <button className="secondary" onClick={() => run(async () => setTotp(await api('/auth/totp/begin', 'POST', {})))}>Turn on two-factor</button>}
        <button className="secondary" onClick={setPassword}>Set a password</button>
      </div>
      {totp && !recovery && (
        <form className="panel" onSubmit={confirmTotp}>
          <p>Add this key to your authenticator app: <code>{totp.secret}</code> (<a href={totp.uri}>open app</a>)</p>
          <label>Code<input name="code" required inputMode="numeric" /></label>
          <button>Confirm</button>
        </form>
      )}
      {recovery && <div className="notice">Save these recovery codes now:<pre>{recovery.join('\n')}</pre><button className="secondary" onClick={() => copy(recovery.join('\n'))}>Copy</button></div>}

      <h2>Devices and sessions</h2>
      <ul className="list">{sessions.data?.slice(0, allSessions ? undefined : 4).map(s => (
        <li key={s.id} className="row">
          <span title={s.device ?? undefined}>{deviceName(s.device)}</span><small>Last used {when(s.lastSeenAt)}</small>
          {s.current ? <span className="chip">this device</span> : <button className="link" onClick={() => run(async () => { await api(`/auth/sessions/${s.id}`, 'DELETE'); sessions.reload(); })}>Sign out</button>}
        </li>
      ))}</ul>
      {!allSessions && (sessions.data?.length ?? 0) > 4 && <button className="link" onClick={() => setAllSessions(true)}>Show all {sessions.data!.length} sessions</button>}

      <h2>Templates, saved replies and brand voice</h2>
      <ul className="list">{templates.data?.map(t => (
        <li key={t.id} className="row">{t.name}<span className="chip">{KINDS[t.kind] ?? t.kind}</span><button className="link" onClick={async () => await sure(`Remove “${t.name}”?`, 'Remove') && run(async () => { await api(`/templates/${t.id}`, 'DELETE'); templates.reload(); })}>Remove</button></li>
      ))}</ul>
      <form className="panel" onSubmit={saveTemplate}>
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>Kind<select name="kind"><option value="post">Post template</option><option value="reply">Saved reply</option><option value="brand_voice">Brand voice</option><option value="signature">Signature</option></select></label>
        </div>
        <label>Text<textarea name="body" rows={3} required /></label>
        <button>Save</button>
      </form>

      <h2>Notifications</h2>
      {notifications.data && !notifications.data.length && <Empty>No notifications.</Empty>}
      <ul className="list">{notifications.data?.slice(0, allNotes ? 50 : 5).map(n => <li key={n.id} className="row">{n.payload.title}<small>{when(n.at)}</small>{!n.readAt && <span className="chip">new</span>}</li>)}</ul>
      {!allNotes && (notifications.data?.length ?? 0) > 5 && <p><button className="link" onClick={() => setAllNotes(true)}>Show more</button></p>}
      {notifications.data?.some(n => !n.readAt) && <button className="secondary" onClick={() => run(async () => { await api('/notifications/read', 'POST', {}); notifications.reload(); })}>Mark all read</button>}

      <h2>Your data</h2>
      <div className="row">
        <a className="button secondary" href={`/api/v1/export?workspaceId=${me.workspaceId}`} download="pulsegrid-export.json">Export</a>
        <button className="danger" onClick={async () => (await ask({ title: 'Delete your account?', text: 'Your posts, media and connections are deleted for good. This cannot be undone. Type DELETE to confirm.', label: 'Type DELETE', action: 'Delete my account', danger: true }))?.trim() === 'DELETE' && run(async () => { await api('/me', 'DELETE'); window.location.assign('/login'); })}>Delete my account</button>
      </div>
    </Page>
  );
}

import { useState, type FormEvent } from 'react';
import { AUTONOMY_LEVELS, DELEGABLE_SCOPES, type AgentLimits, type AutonomyLevel } from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Badge, Empty, ErrorText, Page } from '../ui.tsx';

interface Grant { id: string; clientName: string; kind: string; keyPrefix: string | null; autonomy: AutonomyLevel; scopes: string[]; platformAllowlist: string[]; limits: AgentLimits; status: string; pausedReason: string | null }
interface Action { id: string; tool: string; input: unknown; result: string; at: string; clientName: string }
interface Hooks { events: string[]; webhooks: { id: string; url: string; events: string[] }[]; deliveries: { id: string; type: string; status: string; response: string; at: string }[] }

const LEVELS: Record<AutonomyLevel, string> = {
  read_only: 'Read-only', draft_only: 'Draft-only (recommended)', approval_required: 'Approval required', limited_autopublish: 'Limited autopublish', full_autopublish: 'Full autopublish',
};
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function Integrations() {
  const agents = useData<{ grants: Grant[]; mcpUrl: string }>('/agents');
  const actions = useData<Action[]>('/agents/actions');
  const hooks = useData<Hooks>('/webhooks');
  const [secret, setSecret] = useState<{ label: string; value: string }>();
  const { busy, error, run } = useAction();
  const update = (id: string, body: object) => run(async () => { await api(`/agents/${id}`, 'PATCH', body); agents.reload(); });

  const createKey = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      const service = f.get('kind') === 'service';
      const r = await api(service ? '/service-clients' : '/api-keys', 'POST', {
        name: f.get('name'), scopes: f.getAll('scope'), autonomy: f.get('autonomy'), expiresInDays: Number(f.get('days')) || undefined,
      });
      setSecret(service ? { label: `Client ID ${r.clientId}. Client secret`, value: r.clientSecret } : { label: 'API key', value: r.key });
      form.reset();
      agents.reload();
    });
  };
  const addHook = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const r = await api('/webhooks', 'POST', { url: f.get('url'), events: f.getAll('event') });
      setSecret({ label: 'Webhook signing secret', value: r.secret });
      hooks.reload();
    });
  };

  return (
    <Page title="AI & Integrations" actions={
      <button className="danger" disabled={busy} onClick={() => window.confirm('Revoke every agent and API key now?') && run(async () => { await api('/agents/kill-switch', 'POST', {}); agents.reload(); })}>Kill switch: revoke all</button>
    }>
      <ErrorText error={error ?? agents.error} />
      <p>Connect an AI assistant to <code>{agents.data?.mcpUrl}</code>. It will ask you here what it may do. Agents never see your platform passwords or tokens.</p>
      {secret && <p className="notice">{secret.label} (shown once): <code>{secret.value}</code> <button type="button" className="secondary" onClick={() => navigator.clipboard.writeText(secret.value)}>Copy</button></p>}

      <h2>Access</h2>
      {agents.data && !agents.data.grants.length && <Empty>No agents or keys have access.</Empty>}
      <ul className="list">
        {agents.data?.grants.map(g => (
          <li key={g.id}>
            <div className="row"><strong>{g.clientName}</strong><span className="chip">{g.kind === 'api_key' ? `key ${g.keyPrefix}…` : 'AI client'}</span><Badge status={g.status} />{g.pausedReason && <span className="error">{g.pausedReason}</span>}</div>
            <p className="hint">{g.scopes.join(', ')}{g.platformAllowlist.length > 0 && ` · only ${g.platformAllowlist.join(', ')}`}</p>
            {g.status !== 'revoked' && (
              <div className="row">
                <label>Autonomy<select value={g.autonomy} onChange={e => (!e.target.value.endsWith('autopublish') || window.confirm('Allow it to publish without asking you?')) && update(g.id, { autonomy: e.target.value })}>{AUTONOMY_LEVELS.map(l => <option key={l} value={l}>{LEVELS[l]}</option>)}</select></label>
                <label>Posts per day<input type="number" min={0} defaultValue={g.limits.dailyPostCap} onBlur={e => Number(e.target.value) !== g.limits.dailyPostCap && update(g.id, { limits: { ...g.limits, dailyPostCap: Number(e.target.value) } })} /></label>
                <label>Banned words<input defaultValue={g.limits.bannedTerms.join(', ')} onBlur={e => e.target.value !== g.limits.bannedTerms.join(', ') && update(g.id, { limits: { ...g.limits, bannedTerms: e.target.value.split(',').map(x => x.trim()).filter(Boolean) } })} /></label>
                <button className="secondary" onClick={() => update(g.id, { status: g.status === 'paused' ? 'active' : 'paused' })}>{g.status === 'paused' ? 'Resume' : 'Pause'}</button>
                <button className="link" onClick={() => run(async () => { await api(`/agents/${g.id}`, 'DELETE'); agents.reload(); })}>Revoke</button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <form className="panel" onSubmit={createKey}>
        <h2>Create a key</h2>
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>Type<select name="kind"><option value="key">API key</option><option value="service">OAuth client (headless)</option></select></label>
          <label>Autonomy<select name="autonomy" defaultValue="draft_only">{AUTONOMY_LEVELS.map(l => <option key={l} value={l}>{LEVELS[l]}</option>)}</select></label>
          <label>Expires in days<input name="days" type="number" min={1} defaultValue={90} /></label>
        </div>
        <div className="row">{DELEGABLE_SCOPES.map(s => <label key={s} className="check"><input type="checkbox" name="scope" value={s} defaultChecked={s === 'read' || s === 'draft'} />{s}</label>)}</div>
        <button disabled={busy}>Create</button>
      </form>

      <h2>Webhooks</h2>
      <ul className="list">{hooks.data?.webhooks.map(h => (
        <li key={h.id} className="row"><code>{h.url}</code><small>{h.events.join(', ')}</small><button className="link" onClick={() => run(async () => { await api(`/webhooks/${h.id}`, 'DELETE'); hooks.reload(); })}>Remove</button></li>
      ))}</ul>
      <form className="panel" onSubmit={addHook}>
        <label>Endpoint URL<input name="url" type="url" required placeholder="https://" /></label>
        <div className="row">{hooks.data?.events.map(ev => <label key={ev} className="check"><input type="checkbox" name="event" value={ev} />{ev}</label>)}</div>
        <button disabled={busy}>Add webhook</button>
      </form>
      {!!hooks.data?.deliveries.length && (
        <table>
          <thead><tr><th>When</th><th>Event</th><th>Status</th><th>Response</th><th /></tr></thead>
          <tbody>{hooks.data.deliveries.map(d => (
            <tr key={d.id}><td>{when(d.at)}</td><td>{d.type}</td><td>{d.status}</td><td>{d.response}</td>
              <td><button className="link" onClick={() => run(async () => { await api(`/webhooks/deliveries/${d.id}/replay`, 'POST', {}); hooks.reload(); })}>Replay</button></td></tr>
          ))}</tbody>
        </table>
      )}

      <h2>Agent activity</h2>
      <table>
        <thead><tr><th>When</th><th>Client</th><th>Tool</th><th>Input</th><th>Result</th></tr></thead>
        <tbody>{actions.data?.map(a => <tr key={a.id}><td>{when(a.at)}</td><td>{a.clientName}</td><td>{a.tool}</td><td className="clip">{asText(a.input)}</td><td>{a.result}</td></tr>)}</tbody>
      </table>
    </Page>
  );
}

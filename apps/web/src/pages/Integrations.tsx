import { useState, type FormEvent } from 'react';
import { AUTONOMY_LEVELS, DELEGABLE_SCOPES, type AgentLimits, type Account, type AutonomyLevel } from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Badge, Empty, ErrorText, Page, platformName } from '../ui.tsx';
import { copy, sure, toast } from '../feedback.tsx';

interface Grant { id: string; clientName: string; kind: string; keyPrefix: string | null; autonomy: AutonomyLevel; scopes: string[]; platformAllowlist: string[]; limits: AgentLimits; status: string; pausedReason: string | null }
interface Action { id: string; tool: string; input: unknown; result: string; at: string; clientName: string }
interface Hooks { events: string[]; webhooks: { id: string; url: string; events: string[] }[]; deliveries: { id: string; type: string; status: string; response: string; at: string }[] }

const LEVELS: Record<AutonomyLevel, string> = {
  read_only: 'Read-only', draft_only: 'Draft-only (recommended)', approval_required: 'Approval required', limited_autopublish: 'Limited autopublish', full_autopublish: 'Full autopublish',
};
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

function Feeds() {
  const feeds = useData<{ id: string; url: string; mode: string; accountIds: string[]; lastCheckedAt: string | null; lastError: string | null }[]>('/feeds');
  const accounts = useData<Account[]>('/accounts');
  const { busy, error, run } = useAction();
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/feeds', 'POST', { url: f.get('url'), accountIds: f.getAll('account'), mode: f.get('mode'), template: f.get('template') });
      form.reset();
      feeds.reload();
      toast('Feed added.');
    });
  };
  return (
    <section>
      <h2>Auto-post from a feed</h2>
      <p className="hint">New articles on your blog become posts by themselves.</p>
      <ul className="list">
        {feeds.data?.map(f => (
          <li key={f.id}>
            <div className="row">
              <strong>{f.url}</strong><span className="chip">{f.mode === 'publish' ? 'publishes' : 'makes drafts'}</span>
              <button className="link" onClick={async () => await sure('Remove this feed?', 'Remove') && run(async () => { await api(`/feeds/${f.id}`, 'DELETE'); feeds.reload(); })}>Remove</button>
            </div>
            <p className="hint">{f.accountIds.map(a => accounts.data?.find(x => x.id === a)?.displayName).filter(Boolean).join(', ')}{f.lastCheckedAt && ` · checked ${when(f.lastCheckedAt)}`}</p>
            {f.lastError && <p className="error">{f.lastError}</p>}
          </li>
        ))}
      </ul>
      <details className="panel fold"><summary>Add a feed</summary><form onSubmit={add}>
        <label>Feed address (RSS or Atom)<input name="url" type="url" required placeholder="https://yourblog.com/feed.xml" /></label>
        <fieldset><legend>Post to</legend>{accounts.data?.map(a => <label key={a.id} className="check"><input type="checkbox" name="account" value={a.id} />{a.displayName} ({platformName(a.platform)})</label>)}</fieldset>
        <label>Post text<textarea name="template" rows={3} required defaultValue={'{title}\n\n{link}'} /></label>
        <label>When a new item appears<select name="mode" defaultValue="draft"><option value="draft">Save a draft for me</option><option value="publish">Publish it automatically</option></select></label>
        <p className="hint">Checked every 15 minutes. Items already in the feed are skipped, and at most 3 new ones are posted per check.</p>
        <ErrorText error={error ?? feeds.error} />
        <button disabled={busy}>Add feed</button>
      </form></details>
    </section>
  );
}

interface Rule { id: string; name: string; metric: string; threshold: number; action: string; mode: string; runs: { status: string; detail: string | null; at: string }[] }
const ACTIONS: Record<string, string> = { comment: 'add a comment', repost: 'repost it', crosspost: 'post it to other accounts', notify: 'tell the team' };

function Automations() {
  const rules = useData<Rule[]>('/automations');
  const accounts = useData<Account[]>('/accounts');
  const { busy, error, run } = useAction();
  const [action, setAction] = useState('comment');
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/automations', 'POST', {
        name: f.get('name'), metric: f.get('metric'), threshold: Number(f.get('threshold')), action,
        text: f.get('text') ?? '', accountIds: f.getAll('from'), targetAccountIds: f.getAll('to'), mode: f.get('mode') ?? 'draft',
      });
      form.reset();
      setAction('comment');
      rules.reload();
      toast('Automation added.');
    });
  };
  const boxes = (name: string) => accounts.data?.map(a => <label key={a.id} className="check"><input type="checkbox" name={name} value={a.id} />{a.displayName} ({platformName(a.platform)})</label>);
  return (
    <section>
      <h2>Automations</h2>
      <p className="hint">Act when a post reaches a number of likes, comments or views.</p>
      <ul className="list">
        {rules.data?.map(r => (
          <li key={r.id}>
            <div className="row">
              <strong>{r.name}</strong><span className="chip">{r.threshold} {r.metric}: {ACTIONS[r.action]}</span>
              <button className="link" onClick={async () => await sure('Remove this automation?', 'Remove') && run(async () => { await api(`/automations/${r.id}`, 'DELETE'); rules.reload(); })}>Remove</button>
            </div>
            {r.runs.map(u => <p key={u.at} className={u.status === 'failed' ? 'error' : 'hint'}>{when(u.at)}: {u.detail ?? u.status}</p>)}
          </li>
        ))}
      </ul>
      <details className="panel fold"><summary>Add an automation</summary><form onSubmit={add}>
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>When a post reaches<input name="threshold" type="number" min={1} defaultValue={10} required /></label>
          <label>Of<select name="metric"><option>likes</option><option>comments</option><option>shares</option><option>views</option><option>clicks</option></select></label>
          <label>Then<select value={action} onChange={e => setAction(e.target.value)}>{Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
        <fieldset><legend>Watch posts from (none ticked means all)</legend>{boxes('from')}</fieldset>
        {(action === 'comment' || action === 'crosspost') && (
          <label>{action === 'comment' ? 'Comment' : 'Text (empty keeps the original)'}<textarea name="text" rows={3} required={action === 'comment'} placeholder="Use {link} for the post's address" /></label>
        )}
        {action === 'crosspost' && (
          <>
            <fieldset><legend>Post to</legend>{boxes('to')}</fieldset>
            <label>How<select name="mode" defaultValue="draft"><option value="draft">Save a draft for me</option><option value="publish">Publish it</option></select></label>
          </>
        )}
        <p className="hint">Each rule acts once per post, within 7 days of publishing. Numbers are checked about every 30 minutes.</p>
        <ErrorText error={error ?? rules.error} />
        <button disabled={busy}>Add automation</button>
      </form></details>
    </section>
  );
}

const TOOLS: [string, string][] = [['dub', 'Dub (short links)'], ['shortio', 'Short.io (short links)'], ['heygen', 'HeyGen (video)'], ['hubspot', 'HubSpot (blog posts)'], ['reelfarm', 'ReelFarm (videos)']];

function Tools() {
  const tools = useData<{ kind: string }[]>('/tools');
  const available = useData<string[]>('/tools/available');
  const { busy, error, run } = useAction();
  const [posts, setPosts] = useState<{ title: string; url: string }[]>();
  const [videos, setVideos] = useState<{ url: string; createdAt: string; type: string }[]>();
  const [prompt, setPrompt] = useState('');
  const [video, setVideo] = useState<{ id: string; status?: string; url?: string | null }>();
  const [note, setNote] = useState<string>();
  const has = (kind: string) => tools.data?.some(t => t.kind === kind);
  const connect = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api(`/tools/${f.get('kind')}`, 'PUT', { apiKey: f.get('apiKey'), domain: f.get('domain') || undefined });
      form.reset();
      tools.reload();
      toast('Connected.');
    });
  };
  const keep = (url: string) => run(async () => { await api('/media/import-url', 'POST', { url }); toast('Added to your media library.'); });
  const draft = (p: { title: string; url: string }) => run(async () => {
    const account = (await api<Account[]>('/accounts'))[0];
    if (!account) throw new Error('Connect an account first');
    await api('/posts', 'POST', { text: `${p.title}\n\n${p.url}`, targets: [{ accountId: account.id, overrides: {} }] });
    setNote(`Draft saved for ${account.displayName}. Open it from the Calendar.`);
  });
  return (
    <section>
      <h2>Tools</h2>
      <p className="hint">Short links, video makers and blogs you already use.</p>
      <ul className="list">
        {tools.data?.map(t => (
          <li key={t.kind} className="row">
            {TOOLS.find(x => x[0] === t.kind)?.[1]}<span className="chip">connected</span>
            <button className="link" onClick={async () => await sure('Disconnect this tool?', 'Disconnect') && run(async () => { await api(`/tools/${t.kind}`, 'DELETE'); tools.reload(); })}>Disconnect</button>
          </li>
        ))}
      </ul>
      <details className="panel fold"><summary>Connect a tool</summary><form onSubmit={connect}>
        <div className="row">
          <label>Tool<select name="kind">{TOOLS.filter(([k]) => available.data?.includes(k)).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>API key<input name="apiKey" type="password" autoComplete="off" required minLength={8} /></label>
          <label>Short domain (Short.io)<input name="domain" /></label>
        </div>
        <button disabled={busy}>Connect</button>
      </form></details>
      {has('hubspot') && <button className="secondary" disabled={busy} onClick={() => run(async () => setPosts(await api('/tools/hubspot/posts')))}>Show HubSpot blog posts</button>}
      <ul className="list">{posts?.map(p => <li key={p.url} className="row"><span>{p.title}</span><button className="link" onClick={() => draft(p)}>Make a draft</button></li>)}</ul>
      {has('reelfarm') && <button className="secondary" disabled={busy} onClick={() => run(async () => setVideos(await api('/tools/reelfarm/videos')))}>Show ReelFarm videos</button>}
      <ul className="list">{videos?.map(v => <li key={v.url} className="row"><span>{v.type} video, {when(v.createdAt)}</span><button className="link" onClick={() => keep(v.url)}>Add to media</button></li>)}</ul>
      {has('heygen') && (
        <div className="panel">
          <label>Make a HeyGen video (uses your HeyGen credits)<textarea rows={3} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="Describe the video" /></label>
          <div className="row">
            <button disabled={busy || !prompt.trim()} onClick={() => run(async () => setVideo({ id: (await api('/tools/heygen/videos', 'POST', { prompt })).videoId }))}>Generate</button>
            {video && <button className="secondary" onClick={() => run(async () => { const s = await api(`/tools/heygen/videos/${video.id}`); setVideo({ id: video.id, status: s.status, url: s.videoUrl }); })}>Check status</button>}
            {video && <span>{video.status ?? 'requested'}</span>}
            {video?.url && <button className="link" onClick={() => keep(video.url!)}>Add to media</button>}
          </div>
        </div>
      )}
      {note && <p className="notice">{note}</p>}
      <ErrorText error={error ?? tools.error} />
    </section>
  );
}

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
      window.scrollTo({ top: 0, behavior: 'smooth' }); // the key is shown once, at the top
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
      window.scrollTo({ top: 0, behavior: 'smooth' });
      hooks.reload();
    });
  };

  return (
    <Page title="Automate" actions={
      <button className="danger" disabled={busy || !agents.data?.grants.some(g => g.status !== 'revoked')} onClick={async () => await sure('Revoke every agent and API key?', 'Revoke all', 'All of them stop working at once.') && run(async () => { await api('/agents/kill-switch', 'POST', {}); agents.reload(); })}>Kill switch: revoke all</button>
    }>
      <ErrorText error={error ?? agents.error} />
      <p>Connect an AI assistant to <code>{agents.data?.mcpUrl}</code> {agents.data && <button className="link" onClick={() => copy(agents.data!.mcpUrl)}>Copy</button>}. It will ask you here what it may do. Agents never see your platform passwords or tokens.</p>
      {secret && <p className="notice">{secret.label} (shown once): <code>{secret.value}</code> <button type="button" className="secondary" onClick={() => copy(secret.value)}>Copy</button></p>}

      <Feeds />
      <Automations />
      <Tools />

      <h2>Access</h2>
      {agents.data && !agents.data.grants.length && <Empty>No agents or keys have access.</Empty>}
      <ul className="list">
        {agents.data?.grants.map(g => (
          <li key={g.id}>
            <div className="row"><strong>{g.clientName}</strong><span className="chip">{g.kind === 'api_key' ? `key ${g.keyPrefix}…` : 'AI client'}</span><Badge status={g.status} />{g.pausedReason && <span className="error">{g.pausedReason}</span>}</div>
            <p className="hint">{g.scopes.join(', ')}{g.platformAllowlist.length > 0 && ` · only ${g.platformAllowlist.join(', ')}`}</p>
            {g.status !== 'revoked' && (
              <div className="row">
                <label>Autonomy<select value={g.autonomy} onChange={async e => { const autonomy = e.target.value; if (!autonomy.endsWith('autopublish') || await sure('Let it publish without asking you?', 'Allow')) void update(g.id, { autonomy }); }}>{AUTONOMY_LEVELS.map(l => <option key={l} value={l}>{LEVELS[l]}</option>)}</select></label>
                <label>Posts per day<input type="number" min={0} defaultValue={g.limits.dailyPostCap} onBlur={e => Number(e.target.value) !== g.limits.dailyPostCap && update(g.id, { limits: { ...g.limits, dailyPostCap: Number(e.target.value) } })} /></label>
                <label>Banned words<input defaultValue={g.limits.bannedTerms.join(', ')} onBlur={e => e.target.value !== g.limits.bannedTerms.join(', ') && update(g.id, { limits: { ...g.limits, bannedTerms: e.target.value.split(',').map(x => x.trim()).filter(Boolean) } })} /></label>
                <button className="secondary" onClick={() => update(g.id, { status: g.status === 'paused' ? 'active' : 'paused' })}>{g.status === 'paused' ? 'Resume' : 'Pause'}</button>
                <button className="link" onClick={async () => await sure(`Revoke ${g.clientName}?`, 'Revoke', 'It loses access at once.') && run(async () => { await api(`/agents/${g.id}`, 'DELETE'); agents.reload(); })}>Revoke</button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <details className="panel fold"><summary>Create a key</summary><form onSubmit={createKey}>
        <div className="row">
          <label>Name<input name="name" required /></label>
          <label>Type<select name="kind"><option value="key">API key</option><option value="service">OAuth client (headless)</option></select></label>
          <label>Autonomy<select name="autonomy" defaultValue="draft_only">{AUTONOMY_LEVELS.map(l => <option key={l} value={l}>{LEVELS[l]}</option>)}</select></label>
          <label>Expires in days<input name="days" type="number" min={1} defaultValue={90} /></label>
        </div>
        <div className="row">{DELEGABLE_SCOPES.map(s => <label key={s} className="check"><input type="checkbox" name="scope" value={s} defaultChecked={s === 'read' || s === 'draft'} />{s}</label>)}</div>
        <button disabled={busy}>Create</button>
      </form></details>

      <h2>Webhooks</h2>
      <p className="hint">Tell your own systems when something happens here.</p>
      <ul className="list">{hooks.data?.webhooks.map(h => (
        <li key={h.id} className="row"><code>{h.url}</code><small>{h.events.join(', ')}</small><button className="link" onClick={async () => await sure('Remove this webhook?', 'Remove') && run(async () => { await api(`/webhooks/${h.id}`, 'DELETE'); hooks.reload(); })}>Remove</button></li>
      ))}</ul>
      <details className="panel fold"><summary>Add a webhook</summary><form onSubmit={addHook}>
        <label>Endpoint URL<input name="url" type="url" required placeholder="https://" /></label>
        <div className="row">{hooks.data?.events.map(ev => <label key={ev} className="check"><input type="checkbox" name="event" value={ev} />{ev}</label>)}</div>
        <button disabled={busy}>Add webhook</button>
      </form></details>
      {!!hooks.data?.deliveries.length && (
        <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Event</th><th>Status</th><th>Response</th><th /></tr></thead>
          <tbody>{hooks.data.deliveries.map(d => (
            <tr key={d.id}><td>{when(d.at)}</td><td>{d.type}</td><td>{d.status}</td><td>{d.response}</td>
              <td><button className="link" onClick={() => run(async () => { await api(`/webhooks/deliveries/${d.id}/replay`, 'POST', {}); hooks.reload(); })}>Replay</button></td></tr>
          ))}</tbody>
        </table></div>
      )}

      <h2>Agent activity</h2>
      {actions.data && !actions.data.length && <Empty>Nothing yet. What assistants do here is listed as it happens.</Empty>}
      {!!actions.data?.length && <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>Client</th><th>Tool</th><th>Input</th><th>Result</th></tr></thead>
        <tbody>{actions.data?.map(a => <tr key={a.id}><td>{when(a.at)}</td><td>{a.clientName}</td><td>{a.tool}</td><td className="clip">{asText(a.input)}</td><td>{a.result}</td></tr>)}</tbody>
      </table></div>}
    </Page>
  );
}

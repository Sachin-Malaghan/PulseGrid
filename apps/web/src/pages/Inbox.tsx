import { useState, type FormEvent } from 'react';
import { api, useAction, useData, when } from '../api.ts';
import { Badge, Empty, ErrorText, Page, Platform } from '../ui.tsx';

interface Thread { id: string; platform: string; accountName: string; status: string; labels: string[]; lastBody: string; lastAuthor: string; lastMessageAt: string }
interface Message { id: string; author: string; body: string; direction: 'in' | 'out'; state: string; error: string | null; at: string }
interface Detail { id: string; status: string; assigneeId: string | null; labels: string[]; messages: Message[] }

export function Inbox() {
  const [status, setStatus] = useState('open');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string>();
  const [reply, setReply] = useState('');
  const threads = useData<{ items: Thread[] }>(`/inbox?status=${status}&search=${encodeURIComponent(search)}`);
  const thread = useData<Detail>(open ? `/inbox/${open}` : null);
  const members = useData<{ userId: string; email: string }[]>('/members');
  const saved = useData<{ id: string; name: string; body: string; kind: string }[]>('/templates');
  const rules = useData<{ id: string; name: string }[]>('/inbox-rules');
  const { busy, error, run } = useAction();
  const current = thread.data?.id === open ? thread.data : undefined;
  const patch = (body: object) => run(async () => { await api(`/inbox/${open}`, 'PATCH', body); thread.reload(); threads.reload(); });

  const addRule = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      const words = String(f.get('words')).split(',').map(w => w.trim()).filter(Boolean);
      const action = String(f.get('action'));
      const label = String(f.get('label'));
      await api('/inbox-rules', 'POST', {
        name: `${words.join(', ')} → ${action === 'label' ? label : action}`, conditions: { contains: words },
        actions: action === 'label' ? { label } : action === 'hide' ? { hide: true } : { close: true },
      });
      form.reset();
      rules.reload();
    });
  };

  return (
    <Page title="Inbox" actions={
      <>
        <input aria-label="Search" placeholder="Search" value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label="Status" value={status} onChange={e => setStatus(e.target.value)}><option>open</option><option>closed</option><option>snoozed</option><option>hidden</option></select>
      </>
    }>
      <ErrorText error={error ?? threads.error} />
      <div className="composer">
        <section>
          {threads.data && !threads.data.items.length && <Empty>No conversations. Comments appear here for platforms that allow reading them.</Empty>}
          <ul className="list">
            {threads.data?.items.map(t => (
              <li key={t.id} className={t.id === open ? 'selected' : ''}>
                <button className="link" onClick={() => setOpen(t.id)}><strong>{t.lastAuthor}</strong>: {t.lastBody?.slice(0, 80)}</button>
                <div className="row"><Platform id={t.platform} />{t.labels.map(l => <span className="chip" key={l}>{l}</span>)}<small>{when(t.lastMessageAt)}</small></div>
              </li>
            ))}
          </ul>
        </section>
        <section>
          {current && (
            <>
              <div className="row">
                <select aria-label="Assignee" value={current.assigneeId ?? ''} onChange={e => patch({ assigneeId: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {members.data?.map(m => <option key={m.userId} value={m.userId}>{m.email}</option>)}
                </select>
                <button className="secondary" onClick={() => patch({ status: current.status === 'closed' ? 'open' : 'closed' })}>{current.status === 'closed' ? 'Reopen' : 'Close'}</button>
                <button className="secondary" onClick={() => patch({ status: 'snoozed', snoozedUntil: new Date(Date.now() + 864e5).toISOString() })}>Snooze a day</button>
                <button className="secondary" onClick={() => patch({ status: 'hidden' })}>Hide</button>
                <button className="secondary" onClick={() => { const l = window.prompt('Label'); if (l) void patch({ labels: [...new Set([...current.labels, l])] }); }}>Label</button>
              </div>
              {current.messages.map(m => (
                <div key={m.id} className={`message ${m.direction}`}>
                  <small>{m.author} · {when(m.at)}</small>
                  <p className="content">{m.body}</p>
                  {m.direction === 'out' && (
                    <div className="row">
                      <Badge status={m.state} />
                      {(m.state === 'draft' || m.state === 'failed') && <button className="secondary" onClick={() => run(async () => { await api(`/replies/${m.id}/send`, 'POST', {}); thread.reload(); setTimeout(thread.reload, 2000); setTimeout(thread.reload, 6000); })}>Send</button>}
                      {m.error && <span className="error">{m.error}</span>}
                    </div>
                  )}
                </div>
              ))}
              <select aria-label="Saved replies" value="" onChange={e => setReply(saved.data?.find(s => s.id === e.target.value)?.body ?? reply)}>
                <option value="">Saved replies…</option>
                {saved.data?.filter(s => s.kind === 'reply').map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <textarea rows={3} aria-label="Reply" value={reply} onChange={e => setReply(e.target.value)} />
              <button disabled={busy || !reply.trim()} onClick={() => run(async () => { await api(`/inbox/${open}/reply`, 'POST', { body: reply }); setReply(''); thread.reload(); setTimeout(thread.reload, 2000); setTimeout(thread.reload, 6000); })}>Reply</button>
            </>
          )}
        </section>
      </div>
      <h2>Rules</h2>
      <ul className="list">{rules.data?.map(r => (
        <li key={r.id} className="row">{r.name}<button className="link" onClick={() => run(async () => { await api(`/inbox-rules/${r.id}`, 'DELETE'); rules.reload(); })}>Remove</button></li>
      ))}</ul>
      <form className="row" onSubmit={addRule}>
        <label>If it contains (comma separated)<input name="words" required /></label>
        <label>Then<select name="action"><option value="label">add label</option><option value="close">close</option><option value="hide">hide</option></select></label>
        <label>Label<input name="label" defaultValue="follow-up" /></label>
        <button disabled={busy}>Add rule</button>
      </form>
    </Page>
  );
}

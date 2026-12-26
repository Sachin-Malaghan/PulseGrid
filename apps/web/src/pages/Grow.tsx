// Month planner, links and replies, customer photos, brand voice and the view across locations.
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Account } from '@pulsegrid/shared';
import { api, plural, useAction, useData } from '../api.ts';
import { ErrorText, Page } from '../ui.tsx';
import { copy, sure, toast } from '../feedback.tsx';
import { Assistant, Promote } from './Promote.tsx';

type Photo = { id: string; thumbUrl: string | null; url: string; handle: string; note: string };
type Location = { id: string; name: string; channels: number; scheduled: number; waiting: number; published: number; failed: number };

/** One date per idea, on the chosen weekdays, starting tomorrow. */
export function planDates(count: number, weekdays: number[], time: string, from = new Date()) {
  const [h = 9, m = 0] = time.split(':').map(Number);
  const out: Date[] = [];
  if (!weekdays.length) return out;
  for (let i = 1; out.length < count; i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, h, m);
    if (weekdays.includes(d.getDay())) out.push(d);
  }
  return out;
}

function Planner() {
  const accounts = useData<Account[]>('/accounts');
  const [ideas, setIdeas] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState([1, 3, 5]);
  const [time, setTime] = useState('09:00');
  const [done, setDone] = useState('');
  const { busy, error, run } = useAction();
  const lines = ideas.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 60);
  const dates = planDates(lines.length, days, time);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
  const save = (schedule: boolean) => run(async () => {
    setDone('');
    const rows = lines.map((text, i) => ({ text, scheduledAt: dates[i]!.toISOString() }));
    let failed: string[] = [];
    let left: string[] = [];
    if (schedule) {
      const { results } = await api<{ results: { error?: string; index: number }[] }>('/posts/bulk', 'POST', { rows: rows.map(r => ({ ...r, accountIds: picked })) });
      left = results.filter(r => r.error).map(r => lines[r.index]!);
      failed = results.filter(r => r.error).map(r => `Line ${r.index + 1}: ${r.error}`);
    } else {
      for (const [i, r] of rows.entries()) {
        await api('/posts', 'POST', { ...r, targets: picked.map(accountId => ({ accountId })) });
        setIdeas(lines.slice(i + 1).join('\n')); // a retry must not save these again
      }
    }
    setDone(`${rows.length - failed.length} ${schedule ? 'scheduled' : 'saved as drafts'}.`);
    setIdeas(left.join('\n'));
    if (failed.length) throw new Error(failed.join(' '));
  });
  const ready = !busy && lines.length > 0 && picked.length > 0 && days.length > 0;
  return (
    <section className="panel">
      <h2>Plan a month</h2>
      <p className="hint">Write one post or idea per line. Each gets its own day on the calendar.</p>
      <textarea rows={8} aria-label="Ideas, one per line" value={ideas} onChange={e => setIdeas(e.target.value)} placeholder={'Meet the team\nThis week’s offer\nA customer story'} />
      <div className="row">{accounts.data?.map(a => <label key={a.id} className="check"><input type="checkbox" checked={picked.includes(a.id)} onChange={() => setPicked(p => toggle(p, a.id))} />{a.displayName}</label>)}</div>
      <div className="row">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <label key={d} className="check"><input type="checkbox" checked={days.includes(i)} onChange={() => setDays(v => toggle(v, i))} />{d}</label>)}
        <label className="check">at<input type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
      </div>
      {dates.length > 0 && <p className="hint">{plural(lines.length, 'post')}, from {dates[0]!.toLocaleDateString()} to {dates.at(-1)!.toLocaleDateString()}.</p>}
      <div className="row">
        <button disabled={!ready} onClick={() => save(false)}>Save as drafts</button>
        <button className="secondary" disabled={!ready} onClick={() => save(true)}>Schedule all</button>
        {!busy && !ready && <small>{!lines.length ? 'Write at least one idea.' : !picked.length ? 'Pick at least one account.' : 'Pick at least one day.'}</small>}
        {done && <span className="ok" role="status">{done} <Link to="/">See the calendar</Link></span>}
      </div>
      <ErrorText error={error} />
    </section>
  );
}

function CustomerPhotos() {
  const link = useData<{ url: string | null; message: string }>('/share-link');
  const photos = useData<Photo[]>('/customer-photos');
  const { error, run } = useAction();
  const create = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    save(e.currentTarget);
  };
  const save = (form: HTMLFormElement) => {
    const message = String(new FormData(form).get('message'));
    void run(async () => { await api('/share-link', 'PUT', { message }); link.reload(); toast('Your page is ready.'); });
  };
  const url = link.data?.url;
  return (
    <section className="panel">
      <h2>Photos from your customers</h2>
      <p className="hint">Share this page on a table card, receipt or message. Photos arrive here; nothing is posted until you post it.</p>
      {url && <p><code>{url}</code> <button className="link" onClick={() => void copy(url)}>Copy</button> · <a href={url} target="_blank" rel="noreferrer">Open</a></p>}
      {link.data && (
        <form className="row" onSubmit={url ? async e => { e.preventDefault(); const form = e.currentTarget; if (await sure('Replace the link?', 'Replace', 'Cards and messages with the old link stop working.')) save(form); } : create} key={link.data.message}>
          <input name="message" aria-label="Message on the page" defaultValue={link.data.message} placeholder="Message on the page, e.g. Show us your table!" maxLength={300} />
          <button>{url ? 'Replace the link' : 'Create the page'}</button>
          {url && <button type="button" className="link" onClick={async () => await sure('Turn the page off?', 'Turn off', 'The old link stops working.') && run(async () => { await api('/share-link', 'DELETE'); link.reload(); })}>Turn off</button>}
        </form>
      )}
      <div className="grid">{photos.data?.map(p => {
        const text = p.handle ? `Thanks for sharing, @${p.handle}!` : 'Shared by one of our customers.';
        return (
          <figure key={p.id}>
            <img src={p.thumbUrl ?? p.url} alt={p.note || 'Customer photo'} />
            <figcaption><b>{p.handle ? `@${p.handle}` : 'No handle'}</b><small>{p.note}</small></figcaption>
            <Link className="button" to={`/compose?media=${p.id}&text=${encodeURIComponent(text)}`}>Write a post</Link>
          </figure>
        );
      })}</div>
      {photos.data?.length === 0 && <p className="empty">No photos yet.</p>}
      <ErrorText error={error ?? link.error ?? photos.error} />
    </section>
  );
}

function BrandVoice() {
  const voice = useData<{ text: string }>('/brand-voice');
  const [saved, setSaved] = useState(false);
  const { error, run } = useAction();
  return (
    <section className="panel">
      <h2>Brand voice</h2>
      <p className="hint">Describe how you sound. Assistants you connect read this before they draft.</p>
      {voice.data && (
        <form onSubmit={e => { e.preventDefault(); const text = String(new FormData(e.currentTarget).get('voice')); void run(async () => { await api('/brand-voice', 'PUT', { text }); setSaved(true); }); }}>
          <textarea name="voice" rows={5} maxLength={4000} aria-label="Brand voice" defaultValue={voice.data.text} onChange={() => setSaved(false)} placeholder="Warm and short. No hashtags in the first line. Always mention our city." />
          <div className="row"><button>Save</button>{saved && <span className="ok" role="status">Saved.</span>}</div>
        </form>
      )}
      <ErrorText error={error ?? voice.error} />
    </section>
  );
}

function Locations() {
  const rows = useData<Location[]>('/locations');
  return (
    <section className="panel">
      <h2>Locations and brands</h2>
      <p className="hint">Each workspace you belong to, side by side.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Channels</th><th>Scheduled</th><th>Waiting</th><th>Published, 30 days</th><th>Failed</th></tr></thead>
        <tbody>{rows.data?.map(r => (
          <tr key={r.id}>
            <td><button className="link" onClick={() => { localStorage.setItem('workspace', r.id); window.location.assign('/'); }}>{r.name}</button></td>
            <td>{r.channels}</td><td>{r.scheduled}</td><td>{r.waiting}</td><td>{r.published}</td><td>{r.failed}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <ErrorText error={rows.error} />
    </section>
  );
}

const TABS = [
  { id: 'plan', label: 'Plan', show: () => <><Planner /><Assistant /><BrandVoice /></> },
  { id: 'promote', label: 'Links and replies', show: () => <Promote /> },
  { id: 'photos', label: 'Customer photos', show: () => <CustomerPhotos /> },
  { id: 'locations', label: 'Locations', show: () => <Locations /> },
];

export function Grow() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(t => t.id === params.get('tab')) ?? TABS[0]!;
  return (
    <Page title="Grow">
      <div className="tabs" role="tablist" aria-label="Grow">{TABS.map(t => <button key={t.id} role="tab" aria-selected={t === tab} className="secondary" onClick={() => setParams(t === TABS[0] ? {} : { tab: t.id }, { replace: true })}>{t.label}</button>)}</div>
      {tab.show()}
    </Page>
  );
}

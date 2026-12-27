import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Account, Post } from '@pulsegrid/shared';
import { api, useAction, useData, plural, when } from '../api.ts';
import { Avatar, ErrorText, platformName, useTitle } from '../ui.tsx';
import { toast } from '../feedback.tsx';

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const HOURS = Array.from({ length: 24 }, (_, h) => h);
interface Planned { at: string; seriesId: string; name: string; accountIds: string[]; videoId: string | null; status: string; title: string | null }
type View = 'day' | 'week' | 'month';

/** CSV: text,scheduledAt (quotes allowed). Every row goes to the ticked accounts. */
export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
  return rows.filter(r => r.some(x => x.trim()));
}

export function Calendar() {
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState(() => new Date());
  const [view, setView] = useState<View>(() => (window.innerWidth < 760 ? 'day' : 'week'));
  const [only, setOnly] = useState<string>();
  const [picked, setPicked] = useState<string[]>([]);
  const grid = useRef<HTMLDivElement>(null);
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), view === 'month' ? 1 : anchor.getDate());
  if (view !== 'day') start.setDate(start.getDate() - start.getDay());
  const days = Array.from({ length: view === 'month' ? 42 : view === 'week' ? 7 : 1 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days.length);
  const posts = useData<{ items: Post[] }>(`/posts?limit=100&from=${start.toISOString()}&to=${end.toISOString()}`);
  const accounts = useData<Account[]>('/accounts');
  const planned = useData<Planned[]>(`/videos/planned?from=${start.toISOString()}&to=${end.toISOString()}`);
  const coming = (planned.data ?? []).filter(v => !only || v.accountIds.includes(only));
  const { error, run } = useAction();
  const shown = (posts.data?.items ?? []).filter(p => p.scheduledAt && (!only || p.targets.some(t => t.accountId === only)));

  useTitle('Calendar');
  // Open the time grid at the working day rather than at midnight.
  useEffect(() => { const row = grid.current?.querySelector<HTMLElement>('[data-hour="8"]'); if (row) grid.current!.scrollTop = row.offsetTop - (grid.current!.firstElementChild as HTMLElement).offsetHeight; }, [view]);

  const move = (step: number) => setAnchor(a => (view === 'month' ? new Date(a.getFullYear(), a.getMonth() + step, 1) : new Date(a.getFullYear(), a.getMonth(), a.getDate() + step * days.length)));
  /** Moves a scheduled post to another day, and to another hour in the time grid. */
  const drop = (e: DragEvent, day: Date, hour?: number) => {
    e.preventDefault();
    const post = posts.data?.items.find(p => p.id === e.dataTransfer.getData('text/plain'));
    if (!post?.scheduledAt) return;
    const at = new Date(post.scheduledAt);
    at.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
    if (hour !== undefined) at.setHours(hour);
    if (at.toISOString() === post.scheduledAt) return;
    if (at.getTime() < Date.now()) { toast('That time has passed. Drop it on a later one.', true); return; }
    void run(async () => { await api(`/posts/${post.id}/publish`, 'POST', { at: at.toISOString() }); posts.reload(); toast(`Moved to ${when(at.toISOString())}.`); });
  };
  const bulk = (file: File) => run(async () => {
    const rows = parseCsv(await file.text()).filter(r => !Number.isNaN(Date.parse(r[1] ?? '')))
      .map(r => ({ text: r[0]!, scheduledAt: new Date(r[1]!).toISOString(), accountIds: picked }));
    if (!rows.length) throw new Error('No rows found. Use two columns: text, scheduled time (2027-01-31T10:00).');
    const { results } = await api<{ results: { error?: string; index: number }[] }>('/posts/bulk', 'POST', { rows });
    const failed = results.filter(r => r.error);
    posts.reload();
    if (results.length > failed.length) toast(`${plural(results.length - failed.length, 'post')} scheduled.`);
    if (failed.length) throw new Error(failed.map(f => `Row ${f.index + 1}: ${f.error}`).join(' '));
  });
  const over = (day: Date, hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour + 1).getTime() <= Date.now();
  const newAt = (day: Date, hour: number) => {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour);
    navigate(at.getTime() > Date.now() ? `/compose?at=${at.toISOString()}` : '/compose');
  };
  const event = (p: Post) => (
    <Link key={p.id} to={`/compose/${p.id}`} className={`event ${p.status}`} draggable={p.status === 'scheduled'} onClick={e => e.stopPropagation()}
      onDragStart={e => e.dataTransfer.setData('text/plain', p.id)} title={`${when(p.scheduledAt)} · ${p.status.replaceAll('_', ' ')}`}>
      {p.targets.slice(0, 3).map(t => <Avatar key={t.id} id={accounts.data?.find(a => a.id === t.accountId)?.platform ?? t.platform} size={14} />)}
      {new Date(p.scheduledAt!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} <span>{p.text.slice(0, 40) || '(media)'}</span>
    </Link>
  );
  const video = (v: Planned) => {
    const state = v.status === 'planned' ? 'Will be made automatically' : v.status === 'failed' ? 'Could not be made' : v.status === 'ready' ? 'Ready' : 'Being made now';
    return (
      <Link key={v.seriesId + v.at} to="/videos#made" className={`event video ${v.status === 'failed' ? 'failed' : ''}`} onClick={e => e.stopPropagation()} title={`${when(v.at)} · ${v.name} · ${state}`}>
        {accounts.data?.filter(a => v.accountIds.includes(a.id)).slice(0, 3).map(a => <Avatar key={a.id} id={a.platform} size={14} />)}
        {new Date(v.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} <span>▶ {v.title ?? v.name}</span>
      </Link>
    );
  };
  const range = view === 'month' ? anchor.toLocaleDateString([], { month: 'long', year: 'numeric' })
    : view === 'day' ? anchor.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
      : `${days[0]!.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${days[6]!.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;

  return (
    <div className="page planner">
      <aside className="channels">
        <h1>Calendar</h1>
        <Link className="button" to="/compose">+ Create post</Link>
        <Link className="button secondary" to="/connections">Add channel</Link>
        <h2>Channels</h2>
        {accounts.data && !accounts.data.length && <p className="hint">None yet. <Link to="/setup">Set up my accounts</Link></p>}
        <ul>
          <li><button className={!only ? 'on' : ''} aria-pressed={!only} onClick={() => setOnly(undefined)}>All channels</button></li>
          {accounts.data?.map(a => (
            <li key={a.id}>
              <button className={only === a.id ? 'on' : ''} aria-pressed={only === a.id} title={platformName(a.platform)} onClick={() => setOnly(only === a.id ? undefined : a.id)}>
                <Avatar id={a.platform} size={30} /><span>{a.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section className="board">
        <div className="toolbar">
          <div className="row">
            <button className="secondary" onClick={() => move(-1)} aria-label="Previous">‹</button>
            <strong>{range}</strong>
            <button className="secondary" onClick={() => move(1)} aria-label="Next">›</button>
            <button className="secondary" onClick={() => setAnchor(new Date())}>Today</button>
          </div>
          <div className="segmented" role="group" aria-label="View">
            {(['day', 'week', 'month'] as const).map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v[0]!.toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <ErrorText error={error ?? posts.error} />
        {view === 'month' ? (
          <div className="calendar month">
            {days.slice(0, 7).map(d => <div key={d.getDay()} className="weekday">{d.toLocaleDateString([], { weekday: 'short' })}</div>)}
            {days.map(day => (
              <div key={day.toISOString()} className={`day ${day.getMonth() !== anchor.getMonth() ? 'dim' : ''} ${sameDay(day, new Date()) ? 'today' : ''}`}
                onDragOver={e => e.preventDefault()} onDrop={e => drop(e, day)}>
                <button className="date" aria-label={`Open ${day.toLocaleDateString([], { day: 'numeric', month: 'long' })}`} onClick={() => { setAnchor(day); setView('day'); }}>{day.getDate()}</button>
                {shown.filter(p => sameDay(new Date(p.scheduledAt!), day)).map(event)}
                {coming.filter(v => sameDay(new Date(v.at), day)).map(video)}
              </div>
            ))}
          </div>
        ) : (
          <div className="timegrid" ref={grid} style={{ '--days': days.length } as React.CSSProperties}>
            <div className="time-head" />
            {days.map(d => <div key={d.toISOString()} className={`time-head ${sameDay(d, new Date()) ? 'today' : ''}`}>{d.toLocaleDateString([], { weekday: 'short', day: 'numeric' })}</div>)}
            {HOURS.map(h => [
              <div key={h} className="hour" data-hour={h}>{new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' })}</div>,
              ...days.map(d => (
                <div key={`${h}-${d.getDate()}`} className={`slot ${over(d, h) ? 'over' : ''}`} onClick={over(d, h) ? undefined : () => newAt(d, h)} onDragOver={e => e.preventDefault()} onDrop={e => drop(e, d, h)}>
                  {shown.filter(p => { const at = new Date(p.scheduledAt!); return sameDay(at, d) && at.getHours() === h; }).map(event)}
                  {coming.filter(v => { const at = new Date(v.at); return sameDay(at, d) && at.getHours() === h; }).map(video)}
                </div>
              )),
            ])}
          </div>
        )}
        <p className="hint">{posts.data && !shown.length && !coming.length ? 'Nothing planned in this period. ' : ''}{view === 'month' ? 'Click a date to open that day.' : 'Click an empty slot to write a post.'} Drag a scheduled post to move it.{!!coming.length && ' Items marked ▶ with a dashed edge are automatic videos that are not made yet.'}</p>
        <details>
          <summary>Bulk schedule from a CSV file</summary>
          <p className="hint">Two columns: text, scheduled time. Tick the accounts first.</p>
          <div className="row">{accounts.data?.map(a => (
            <label key={a.id} className="check"><input type="checkbox" checked={picked.includes(a.id)} onChange={() => setPicked(p => (p.includes(a.id) ? p.filter(x => x !== a.id) : [...p, a.id]))} />{a.displayName}</label>
          ))}</div>
          <input type="file" accept=".csv,text/csv" aria-label="CSV file" disabled={!picked.length} onChange={e => { const f = e.target.files?.[0]; if (f) void bulk(f); e.target.value = ''; }} />
        </details>
      </section>
    </div>
  );
}

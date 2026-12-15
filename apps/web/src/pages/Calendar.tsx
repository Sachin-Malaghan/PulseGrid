import { useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import type { Account, Post } from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { ErrorText, Page } from '../ui.tsx';

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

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
  const [anchor, setAnchor] = useState(() => new Date());
  const [view, setView] = useState<'month' | 'week'>('month');
  const [picked, setPicked] = useState<string[]>([]);
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), view === 'month' ? 1 : anchor.getDate());
  start.setDate(start.getDate() - start.getDay());
  const days = Array.from({ length: view === 'month' ? 42 : 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days.length);
  const posts = useData<{ items: Post[] }>(`/posts?limit=100&from=${start.toISOString()}&to=${end.toISOString()}`);
  const accounts = useData<Account[]>('/accounts');
  const { error, run } = useAction();

  const move = (step: number) => setAnchor(a => (view === 'month' ? new Date(a.getFullYear(), a.getMonth() + step, 1) : new Date(a.getFullYear(), a.getMonth(), a.getDate() + 7 * step)));
  const drop = (e: DragEvent, day: Date) => {
    e.preventDefault();
    const post = posts.data?.items.find(p => p.id === e.dataTransfer.getData('text/plain'));
    if (!post?.scheduledAt) return;
    const at = new Date(post.scheduledAt);
    at.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
    void run(async () => { await api(`/posts/${post.id}/publish`, 'POST', { at: at.toISOString() }); posts.reload(); });
  };
  const bulk = (file: File) => run(async () => {
    const rows = parseCsv(await file.text()).filter(r => !Number.isNaN(Date.parse(r[1] ?? '')))
      .map(r => ({ text: r[0]!, scheduledAt: new Date(r[1]!).toISOString(), accountIds: picked }));
    if (!rows.length) throw new Error('No rows found. Use two columns: text, scheduled time (2027-01-31T10:00).');
    const { results } = await api<{ results: { error?: string; index: number }[] }>('/posts/bulk', 'POST', { rows });
    const failed = results.filter(r => r.error);
    posts.reload();
    if (failed.length) throw new Error(failed.map(f => `Row ${f.index + 1}: ${f.error}`).join(' '));
  });

  return (
    <Page title="Calendar" actions={
      <>
        <button className="secondary" onClick={() => move(-1)} aria-label="Previous">‹</button>
        <strong>{anchor.toLocaleDateString([], { month: 'long', year: 'numeric' })}</strong>
        <button className="secondary" onClick={() => move(1)} aria-label="Next">›</button>
        <button className="secondary" onClick={() => setView(view === 'month' ? 'week' : 'month')}>{view === 'month' ? 'Week' : 'Month'} view</button>
      </>
    }>
      <ErrorText error={error ?? posts.error} />
      <p className="hint">Drag a scheduled post to another day to reschedule it.</p>
      <div className={`calendar ${view}`}>
        {days.map(day => (
          <div key={day.toISOString()} className={`day ${day.getMonth() !== anchor.getMonth() && view === 'month' ? 'dim' : ''} ${sameDay(day, new Date()) ? 'today' : ''}`}
            onDragOver={e => e.preventDefault()} onDrop={e => drop(e, day)}>
            <small>{day.getDate()}</small>
            {posts.data?.items.filter(p => p.scheduledAt && sameDay(new Date(p.scheduledAt), day)).map(p => (
              <Link key={p.id} to={`/compose/${p.id}`} className={`event ${p.status}`} draggable={p.status === 'scheduled'}
                onDragStart={e => e.dataTransfer.setData('text/plain', p.id)} title={`${when(p.scheduledAt)} · ${p.status}`}>
                {p.text.slice(0, 40) || '(media)'}
              </Link>
            ))}
          </div>
        ))}
      </div>
      <h2>Bulk schedule from CSV</h2>
      <p className="hint">Two columns: text, scheduled time. Tick the accounts first.</p>
      <div className="row">{accounts.data?.map(a => (
        <label key={a.id} className="check"><input type="checkbox" checked={picked.includes(a.id)} onChange={() => setPicked(p => (p.includes(a.id) ? p.filter(x => x !== a.id) : [...p, a.id]))} />{a.displayName}</label>
      ))}</div>
      <input type="file" accept=".csv,text/csv" disabled={!picked.length} onChange={e => { const f = e.target.files?.[0]; if (f) void bulk(f); e.target.value = ''; }} />
    </Page>
  );
}

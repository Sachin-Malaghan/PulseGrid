import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useData, when } from '../api.ts';
import { Empty, ErrorText, Page } from '../ui.tsx';

interface Group { key: string; posts: number; engagement: number | null; impressions: number | null; likes: number | null; comments: number | null; shares: number | null }
interface Report {
  days: number; freshness: string | null; byPlatform: Group[]; byDay: Group[];
  bestTimes: { weekday: number; hourUtc: number; avgEngagement: number; posts: number }[];
  topPosts: { targetId: string; postId: string; platform: string; text: string; engagement: number; url: string | null }[];
}

const num = (n: number | null) => (n === null ? <span className="hint" title="Not provided by this platform, or not collected yet">n/a</span> : n.toLocaleString());

/** One series, one hue: horizontal bars with the value written at the end. The table below is the accessible view. */
function Bars({ title, rows }: { title: string; rows: { label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  if (!rows.length) return null;
  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      {rows.map(r => (
        <div className="bar-row" key={r.label} title={`${r.label}: ${r.value.toLocaleString()}`}>
          <span className="bar-label">{r.label}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="bar-value">{r.value.toLocaleString()}</span>
        </div>
      ))}
    </figure>
  );
}

export function Analytics() {
  const [days, setDays] = useState(30);
  const { data, error } = useData<Report>(`/analytics?days=${days}`);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const measured = (rows: Group[]) => rows.filter(r => r.engagement !== null).map(r => ({ label: r.key, value: r.engagement! }));
  return (
    <Page title="Analytics" actions={
      <>
        <select aria-label="Period" value={days} onChange={e => setDays(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></select>
        <a className="button secondary" href={`/api/v1/analytics.csv?days=${days}&workspaceId=${localStorage.getItem('workspace') ?? ''}`}>Export CSV</a>
      </>
    }>
      <ErrorText error={error} />
      {data && !data.byPlatform.length && <Empty>No published posts in this period.</Empty>}
      {data && !!data.byPlatform.length && (
        <>
          <p className="hint">{data.freshness ? `Metrics as of ${when(data.freshness)}.` : 'Metrics are collected 1 hour, 1 day, 7 days and 30 days after publishing.'} Engagement is likes + comments + shares.</p>
          <Bars title="Engagement by platform" rows={measured(data.byPlatform)} />
          <Bars title="Engagement by publish date" rows={measured(data.byDay)} />
          <table>
            <thead><tr><th>Platform</th><th>Posts</th><th>Impressions</th><th>Likes</th><th>Comments</th><th>Shares</th></tr></thead>
            <tbody>{data.byPlatform.map(g => <tr key={g.key}><td>{g.key}</td><td>{g.posts}</td><td>{num(g.impressions)}</td><td>{num(g.likes)}</td><td>{num(g.comments)}</td><td>{num(g.shares)}</td></tr>)}</tbody>
          </table>
          {!!data.bestTimes.length && (
            <>
              <h2>Best times so far</h2>
              <ul>{data.bestTimes.map(s => <li key={`${s.weekday}-${s.hourUtc}`}>{day[s.weekday]} {String(s.hourUtc).padStart(2, '0')}:00 UTC: {s.avgEngagement.toFixed(1)} average engagement ({s.posts} {s.posts === 1 ? 'post' : 'posts'})</li>)}</ul>
            </>
          )}
          {!!data.topPosts.length && <h2>Top posts</h2>}
          <ul className="list">{data.topPosts.map(p => <li key={p.targetId}><Link to={`/compose/${p.postId}`}>{p.text}</Link><div className="row"><span className="chip">{p.platform}</span><small>{p.engagement} engagement</small></div></li>)}</ul>
        </>
      )}
    </Page>
  );
}

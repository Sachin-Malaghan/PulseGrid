import { useState } from 'react';
import { Link } from 'react-router-dom';
import { dayLabel, plural, useData, when } from '../api.ts';
import { Empty, ErrorText, Loading, Page, Platform, platformName } from '../ui.tsx';

interface Group { key: string; posts: number; engagement: number | null; impressions: number | null; likes: number | null; comments: number | null; shares: number | null }
interface Totals { posts: number; engagement: number | null; impressions: number | null; views: number | null; engagementRate: number | null }
interface Report {
  summary: Totals; previous: Totals;
  byAccount: (Group & { name: string; followers: number | null; followerChange: number | null })[];
  byContent: (Group & { views: number | null })[];
  heatmap: { weekday: number; hourUtc: number; avgEngagement: number; posts: number }[];
  posts: { targetId: string; postId: string; platform: string; accountName: string; text: string; publishedAt: string; engagement: number | null; engagementRate: number | null; metrics: { impressions: number | null; views: number | null; likes: number | null; comments: number | null; shares: number | null; clicks: number | null } }[];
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

/** The server counts in UTC weekdays and hours; people plan in their own time. */
function local(weekday: number, hourUtc: number) {
  const d = new Date();
  d.setUTCHours(hourUtc, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + ((weekday - d.getUTCDay() + 7) % 7));
  return { day: d.getDay(), hour: d.getHours(), time: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pct = (n: number | null) => (n === null ? 'n/a' : `${(n * 100).toFixed(1)}%`);

function Tile({ label, value, before, format = (n: number) => n.toLocaleString() }: { label: string; value: number | null; before: number | null; format?: (n: number) => string }) {
  const change = value !== null && before ? ((value - before) / before) * 100 : null;
  return (
    <div className="stat">
      <small>{label}</small>
      <b>{value === null ? 'n/a' : format(value)}</b>
      <small>{change === null ? 'no earlier data' : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(0)}% on the period before`}</small>
    </div>
  );
}

/** Average engagement by weekday and hour; one hue, darker means more. */
function Heatmap({ cells }: { cells: Report['heatmap'] }) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const max = Math.max(1, ...cells.map(c => c.avgEngagement));
  const placed = cells.map(c => ({ ...c, ...local(c.weekday, c.hourUtc) }));
  const label = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
  return (
    <figure className="chart">
      <figcaption>When posts do best (your time)</figcaption>
      <div className="heat">
        {days.map((day, d) => (
          <div key={day} className="heat-row">
            <span>{day}</span>
            {Array.from({ length: 24 }, (_, h) => {
              const c = placed.find(x => x.day === d && x.hour === h);
              const text = `${day} ${c?.time ?? label(h)}, ${c ? `${c.avgEngagement.toFixed(1)} average engagement from ${plural(c.posts, 'post')}` : 'no posts'}`;
              return <i key={h} title={text} aria-label={text} style={c ? { background: `color-mix(in srgb, var(--series) ${20 + (80 * c.avgEngagement) / max}%, transparent)` } : undefined} />;
            })}
          </div>
        ))}
        <div className="heat-row heat-hours" aria-hidden="true"><span />{[0, 6, 12, 18].map(h => <span key={h}>{label(h)}</span>)}</div>
      </div>
    </figure>
  );
}

export function Analytics() {
  const [days, setDays] = useState(30);
  const { data, error } = useData<Report>(`/analytics?days=${days}`);
  const measured = (rows: Group[], name: (key: string) => string) => rows.filter(r => r.engagement !== null).map(r => ({ label: name(r.key), value: r.engagement! }));
  return (
    <Page title="Analytics" actions={
      <>
        <select aria-label="Period" value={days} onChange={e => setDays(Number(e.target.value))}><option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></select>
        <a className="button secondary" href={`/api/v1/analytics.csv?days=${days}&workspaceId=${localStorage.getItem('workspace') ?? ''}`}>Export CSV</a>
      </>
    }>
      <ErrorText error={error} />
      {!data && !error && <Loading />}
      {data && !data.byPlatform.length && <Empty>No published posts in this period. Pick a longer one, or <Link to="/compose">write a post</Link>.</Empty>}
      {data && !!data.byPlatform.length && (
        <>
          <p className="hint">{data.freshness ? `Metrics as of ${when(data.freshness)}.` : 'Metrics are collected 1 hour, 1 day, 7 days and 30 days after publishing.'} Engagement is likes + comments + shares.</p>
          <div className="stats">
            <Tile label="Posts" value={data.summary.posts} before={data.previous.posts} />
            <Tile label="Engagement" value={data.summary.engagement} before={data.previous.engagement} />
            <Tile label="Impressions" value={data.summary.impressions} before={data.previous.impressions} />
            <Tile label="Views" value={data.summary.views} before={data.previous.views} />
            <Tile label="Engagement rate" value={data.summary.engagementRate} before={data.previous.engagementRate} format={n => pct(n)} />
          </div>
          <div className="charts">
          <Bars title="Engagement by platform" rows={measured(data.byPlatform, platformName)} />
          <Bars title="Engagement by publish date" rows={measured(data.byDay, dayLabel)} />
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>Platform</th><th>Posts</th><th>Impressions</th><th>Likes</th><th>Comments</th><th>Shares</th></tr></thead>
            <tbody>{data.byPlatform.map(g => <tr key={g.key}><td><Platform id={g.key} /></td><td>{g.posts}</td><td>{num(g.impressions)}</td><td>{num(g.likes)}</td><td>{num(g.comments)}</td><td>{num(g.shares)}</td></tr>)}</tbody>
          </table></div>
          <h2>Accounts</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Account</th><th>Posts</th><th>Engagement</th><th>Followers</th><th>Change</th></tr></thead>
            <tbody>{data.byAccount.map(a => <tr key={a.key}><td>{a.name}</td><td>{a.posts}</td><td>{num(a.engagement)}</td><td>{num(a.followers)}</td><td>{a.followerChange === null ? num(null) : `${a.followerChange > 0 ? '+' : ''}${a.followerChange}`}</td></tr>)}</tbody>
          </table></div>
          <h2>Text, images and video</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Type</th><th>Posts</th><th>Engagement per post</th><th>Views</th></tr></thead>
            <tbody>{data.byContent.map(c => <tr key={c.key}><td>{c.key[0]!.toUpperCase() + c.key.slice(1)}</td><td>{c.posts}</td><td>{c.engagement === null ? num(null) : (c.engagement / c.posts).toFixed(1)}</td><td>{num(c.views)}</td></tr>)}</tbody>
          </table></div>
          {!!data.heatmap.length && <Heatmap cells={data.heatmap} />}
          <h2>Every post</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Post</th><th>Account</th><th>Impressions</th><th>Views</th><th>Likes</th><th>Comments</th><th>Shares</th><th>Clicks</th><th>Rate</th></tr></thead>
            <tbody>{data.posts.slice(0, 100).map(p => (
              <tr key={p.targetId}>
                <td><Link to={`/compose/${p.postId}`}>{p.text.length > 40 ? `${p.text.slice(0, 40).trimEnd()}…` : p.text || '(media)'}</Link></td><td>{p.accountName}</td>
                <td>{num(p.metrics.impressions)}</td><td>{num(p.metrics.views)}</td><td>{num(p.metrics.likes)}</td><td>{num(p.metrics.comments)}</td><td>{num(p.metrics.shares)}</td><td>{num(p.metrics.clicks)}</td><td>{pct(p.engagementRate)}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {!!data.bestTimes.length && (
            <>
              <h2>Best times so far</h2>
              <ul>{data.bestTimes.map(s => <li key={`${s.weekday}-${s.hourUtc}`}>{DAYS[local(s.weekday, s.hourUtc).day]} {local(s.weekday, s.hourUtc).time}: {s.avgEngagement.toFixed(1)} average engagement ({plural(s.posts, 'post')})</li>)}</ul>
            </>
          )}
          {!!data.topPosts.length && <><h2>Top posts</h2><p className="hint">“Make again” copies the post into a new one. Change the opening before you post it.</p></>}
          <ul className="list">{data.topPosts.map(p => <li key={p.targetId}><Link to={`/compose/${p.postId}`}>{p.text}</Link><div className="row"><Platform id={p.platform} /><small>{p.engagement} engagement</small><Link className="push" to={`/compose?again=${p.postId}`} aria-label={`Make again: ${p.text.slice(0, 60)}`}>Make again</Link></div></li>)}</ul>
        </>
      )}
    </Page>
  );
}

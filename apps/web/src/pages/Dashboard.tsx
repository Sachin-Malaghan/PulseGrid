import { Link } from 'react-router-dom';
import type { Account, MediaAsset, Post } from '@pulsegrid/shared';
import { dayLabel, plural, useData, when } from '../api.ts';
import { Avatar, Badge, Columns, Empty, ErrorText, Icon, Loading, Page, Platform } from '../ui.tsx';

interface Analytics { byDay: { key: string; engagement: number | null }[]; byPlatform: { key: string; engagement: number | null; impressions: number | null }[] }
interface Thread { id: string; platform: string; lastAuthor: string; lastBody: string }

export function Dashboard() {
  const accounts = useData<Account[]>('/accounts');
  const posts = useData<{ items: Post[] }>('/posts?limit=100');
  const approvals = useData<unknown[]>('/approvals');
  const media = useData<{ items: MediaAsset[] }>('/media?limit=60');
  const stats = useData<Analytics>('/analytics?days=30');
  const inbox = useData<{ items: Thread[] }>('/inbox?status=open');

  const all = posts.data?.items ?? [];
  const upcoming = all.filter(p => p.status === 'scheduled').sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!));
  const failed = all.filter(p => p.status === 'failed' || p.status === 'partial');
  const todo = all.filter(p => p.targets.some(t => t.status === 'action_required'));
  const broken = accounts.data?.filter(a => a.status === 'needs_reauth' || a.status === 'expiring') ?? [];
  const recent = all.filter(p => p.status === 'published').sort((a, b) => (b.scheduledAt ?? b.createdAt).localeCompare(a.scheduledAt ?? a.createdAt)).slice(0, 5);
  const sum = (key: 'engagement' | 'impressions') => stats.data?.byPlatform.reduce((s, g) => s + (g[key] ?? 0), 0);
  const thumb = (p: Post) => media.data?.items.find(m => m.id === p.mediaIds[0])?.thumbUrl;
  const hour = new Date().getHours();

  const tiles = [
    { to: '/calendar', tone: 'violet', icon: 'clock', value: posts.data && upcoming.length, label: 'scheduled' },
    { to: '/approvals', tone: 'amber', icon: 'approvals', value: approvals.data?.length, label: 'waiting for approval' },
    { to: '/analytics', tone: 'teal', icon: 'analytics', value: sum('impressions')?.toLocaleString(), label: 'views, 30 days' },
    { to: '/analytics', tone: 'pink', icon: 'integrations', value: sum('engagement')?.toLocaleString(), label: 'likes, comments, shares' },
  ];

  return (
    <Page title="Dashboard">
      <ErrorText error={posts.error} />
      <section className="hero">
        <div>
          <h2>{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}</h2>
          <p>{!posts.data ? 'Loading your posts…' : upcoming[0] ? `Next post goes out ${when(upcoming[0].scheduledAt)}.` : 'Nothing is scheduled yet.'}</p>
          <div className="row">{accounts.data?.map(a => <Avatar key={a.id} id={a.platform} size={30} />)}</div>
        </div>
        <div className="row">
          <Link className="button light" to="/compose">New post</Link>
          <Link className="button ghost" to="/calendar">Open calendar</Link>
        </div>
      </section>

      <div className="stats">
        {tiles.map(t => (
          <Link key={t.label} to={t.to} className={`tile ${t.tone}`}>
            <span className="tile-icon"><Icon name={t.icon} /></span>
            <b>{t.value ?? '–'}</b>{t.label}
          </Link>
        ))}
      </div>

      {accounts.data && !accounts.data.length && <p className="notice">No social accounts yet. <Link to="/setup">Set them up step by step</Link></p>}
      {broken.map(a => <p className="notice" key={a.id}>{a.displayName} <Badge status={a.status} /> <Link to="/connections">Reconnect</Link></p>)}
      {todo.map(p => <p className="notice" key={p.id}>Waiting for you to post: <Link to={`/compose/${p.id}`}>{p.text.slice(0, 60)}</Link></p>)}
      {!!failed.length && <p className="notice">{plural(failed.length, 'post')} did not go out. <Link to={`/compose/${failed[0]!.id}`}>{failed.length === 1 ? 'See why' : 'Open the latest'}</Link></p>}

      <div className="panels">
        <section className="card">
          <h2>Engagement, last 30 days</h2>
          <Columns unit="interactions" rows={(stats.data?.byDay ?? []).filter(d => d.engagement !== null).map(d => ({ label: dayLabel(d.key), value: d.engagement! }))} />
        </section>
        <section className="card">
          <h2>New comments</h2>
          {inbox.data && !inbox.data.items.length && <Empty>No open conversations.</Empty>}
          <ul className="feed">
            {inbox.data?.items.slice(0, 4).map(t => (
              <li key={t.id}><Link to={`/inbox?open=${t.id}`}><Avatar id={t.platform} /><span><b>{t.lastAuthor}</b>{t.lastBody}</span></Link></li>
            ))}
          </ul>
        </section>
      </div>

      <h2>Coming up</h2>
      {posts.loading && <Loading />}
      {posts.data && !upcoming.length && <Empty>Nothing scheduled. <Link to="/compose">Write a post</Link>.</Empty>}
      <div className="posts">
        {upcoming.slice(0, 6).map(p => (
          <Link key={p.id} to={`/compose/${p.id}`} className="post-card">
            {thumb(p) ? <img src={thumb(p)!} alt="" /> : <div className="no-picture">{p.text.slice(0, 1)}</div>}
            <div>
              <small>{when(p.scheduledAt)}</small>
              <p>{p.text}</p>
              <span className="row">{p.targets.map(t => <Avatar key={t.id} id={t.platform} />)}</span>
            </div>
          </Link>
        ))}
      </div>

      <h2>Recently published</h2>
      {posts.data && !all.length && <Empty>Nothing yet. <Link to="/connections">Connect an account</Link>, then write your first post.</Empty>}
      <ul className="list">
        {recent.map(p => (
          <li key={p.id}>
            <Link to={`/compose/${p.id}`}>{p.text.slice(0, 120) || '(media only)'}</Link>
            <div className="row"><Badge status={p.targets.some(t => t.status === 'action_required') ? 'action_required' : p.status} />{p.targets.map(t => <Platform key={t.id} id={t.platform} />)}<small>{when(p.scheduledAt ?? p.createdAt)}</small></div>
          </li>
        ))}
      </ul>
    </Page>
  );
}

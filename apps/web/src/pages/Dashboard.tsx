import { Link } from 'react-router-dom';
import type { Account, Post } from '@pulsegrid/shared';
import { useData, when } from '../api.ts';
import { Badge, Empty, ErrorText, Page } from '../ui.tsx';

export function Dashboard() {
  const accounts = useData<Account[]>('/accounts');
  const posts = useData<{ items: Post[] }>('/posts?limit=30');
  const approvals = useData<unknown[]>('/approvals');
  const failed = posts.data?.items.filter(p => p.status === 'failed' || p.status === 'partial') ?? [];
  const todo = posts.data?.items.filter(p => p.targets.some(t => t.status === 'action_required')) ?? [];
  const broken = accounts.data?.filter(a => a.status !== 'valid') ?? [];
  return (
    <Page title="Dashboard" actions={<Link className="button" to="/compose">New post</Link>}>
      <ErrorText error={posts.error} />
      <div className="stats">
        <Link to="/connections"><b>{accounts.data?.length ?? '–'}</b>accounts</Link>
        <Link to="/approvals"><b>{approvals.data?.length ?? '–'}</b>waiting for approval</Link>
        <Link to="/calendar"><b>{posts.data?.items.filter(p => p.status === 'scheduled').length ?? '–'}</b>scheduled</Link>
        <a href="#attention"><b>{failed.length + todo.length + broken.length}</b>need attention</a>
      </div>
      <div id="attention">
        {broken.map(a => <p className="notice" key={a.id}>{a.displayName} ({a.platform}) <Badge status={a.status} /> <Link to="/connections">Reconnect</Link></p>)}
        {todo.map(p => <p className="notice" key={p.id}>Waiting for you to post: <Link to={`/compose/${p.id}`}>{p.text.slice(0, 60)}</Link></p>)}
      </div>
      <h2>Recent posts</h2>
      {posts.data && !posts.data.items.length && <Empty>Nothing yet. <Link to="/connections">Connect an account</Link>, then write your first post.</Empty>}
      <ul className="list">
        {posts.data?.items.map(p => (
          <li key={p.id}>
            <Link to={`/compose/${p.id}`}>{p.text.slice(0, 120) || '(media only)'}</Link>
            <div className="row"><Badge status={p.targets.some(t => t.status === 'action_required') ? 'action_required' : p.status} />{p.targets.map(t => <span key={t.id} className="chip">{t.platform}</span>)}<small>{when(p.scheduledAt ?? p.createdAt)}</small></div>
          </li>
        ))}
      </ul>
    </Page>
  );
}

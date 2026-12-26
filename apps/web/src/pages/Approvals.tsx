import { Link } from 'react-router-dom';
import type { Post } from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Empty, ErrorText, Loading, Page, Platform } from '../ui.tsx';
import { toast } from '../feedback.tsx';

interface Approval { id: string; requestedByType: string; requestedBy: string; createdAt: string; at: string | null; post: Post | null; reply: { body: string } | null }

export function Approvals() {
  const list = useData<Approval[]>('/approvals');
  const { busy, error, run } = useAction();
  const decide = (id: string, approve: boolean) => run(async () => { await api(`/approvals/${id}`, 'POST', { approve }); toast(approve ? 'Approved.' : 'Rejected.'); list.reload(); });
  return (
    <Page title="Approvals">
      <ErrorText error={error ?? list.error} />
      {list.loading && <Loading />}
      {list.data && !list.data.length && <Empty>Nothing is waiting for you.</Empty>}
      <ul className="list">
        {list.data?.map(a => (
          <li key={a.id}>
            <p className="hint">{a.requestedByType === 'user' ? 'A teammate' : `AI / integration “${a.requestedBy}”`} · {when(a.createdAt)}{a.at && ` · for ${when(a.at)}`}</p>
            {a.post && (
              <>
                <p className="content">{a.post.text}</p>
                <div className="row">{a.post.targets.map(t => <Platform key={t.id} id={t.platform} />)}<Link to={`/compose/${a.post.id}`}>Open</Link></div>
              </>
            )}
            {a.reply && <><p className="hint">Reply to a comment:</p><p className="content">{a.reply.body}</p></>}
            <div className="row">
              <button disabled={busy} onClick={() => decide(a.id, true)}>Approve</button>
              <button className="secondary" disabled={busy} onClick={() => decide(a.id, false)}>Reject</button>
            </div>
          </li>
        ))}
      </ul>
    </Page>
  );
}

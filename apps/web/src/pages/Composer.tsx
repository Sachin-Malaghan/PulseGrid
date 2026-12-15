import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { PLATFORMS, validateForPlatform, type Account, type MediaAsset, type PlatformId, type Post } from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Badge, ErrorText, Page } from '../ui.tsx';

type Override = { text?: string; overrides: Record<string, unknown> };

/** A local datetime-input value for an ISO instant. */
const toLocal = (iso: string) => new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function Composer() {
  const { id } = useParams();
  const navigate = useNavigate();
  const accounts = useData<Account[]>('/accounts');
  const library = useData<{ items: MediaAsset[] }>('/media?limit=40');
  const templates = useData<{ id: string; name: string; body: string; kind: string }[]>('/templates');
  const existing = useData<Post>(id ? `/posts/${id}` : null);
  const [text, setText] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<Record<string, Override>>({});
  const [tab, setTab] = useState<string>();
  const [schedule, setSchedule] = useState('');
  const [repeat, setRepeat] = useState('');
  const [message, setMessage] = useState<string>();
  const { busy, error, run } = useAction();
  const post = id && existing.data?.id === id ? existing.data : undefined;
  const editable = !post || ['draft', 'pending_approval', 'scheduled', 'cancelled'].includes(post.status);

  useEffect(() => {
    if (!post) return;
    setText(post.text);
    setMediaIds(post.mediaIds);
    setSelected(Object.fromEntries(post.targets.map(t => [t.accountId, { text: t.text ?? undefined, overrides: t.overrides }])));
    setSchedule(post.scheduledAt && post.status !== 'published' ? toLocal(post.scheduledAt) : '');
    setRepeat(post.repeatEveryDays ? String(post.repeatEveryDays) : '');
  }, [post?.id]);
  useEffect(() => {
    if (id) return;
    setText(''); setMediaIds([]); setSelected({}); setSchedule(''); setRepeat('');
  }, [id]);

  const media = mediaIds.map(m => library.data?.items.find(x => x.id === m)).filter((x): x is MediaAsset => !!x);
  const chosen = useMemo(() => (accounts.data ?? []).filter(a => a.id in selected), [accounts.data, selected]);
  const active = chosen.find(a => a.id === tab) ?? chosen[0];
  const check = (a: Account) => validateForPlatform(a.platform as PlatformId, { text: selected[a.id]?.text ?? text, media, overrides: selected[a.id]?.overrides ?? {} });
  const invalid = chosen.some(a => !check(a).ok);

  const toggle = (accountId: string) => setSelected(s => {
    const next = { ...s };
    if (accountId in next) delete next[accountId];
    else next[accountId] = { overrides: {} };
    return next;
  });
  const patch = (accountId: string, p: Partial<Override>) => setSelected(s => ({ ...s, [accountId]: { ...s[accountId]!, ...p } }));

  const upload = (files: FileList) => run(async () => {
    for (const file of files) {
      const form = new FormData();
      form.set('file', file);
      const m = await api<MediaAsset>('/media', 'POST', form);
      setMediaIds(ids => (ids.includes(m.id) ? ids : [...ids, m.id]));
    }
    library.reload();
  });

  const save = () => {
    const body = {
      text, mediaIds, scheduledAt: schedule ? new Date(schedule).toISOString() : null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      repeatEveryDays: repeat ? Number(repeat) : null,
      targets: chosen.map(a => ({ accountId: a.id, text: selected[a.id]!.text, overrides: selected[a.id]!.overrides })),
    };
    return api<Post>(post ? `/posts/${post.id}` : '/posts', post ? 'PUT' : 'POST', body);
  };
  const act = (action: 'save' | 'publish' | 'submit') => run(async () => {
    setMessage(undefined);
    const saved = await save();
    if (action === 'publish') {
      const out = await api<{ approvalRequired?: string }>(`/posts/${saved.id}/publish`, 'POST', schedule ? { at: new Date(schedule).toISOString() } : {});
      setMessage(out.approvalRequired ? `Sent for approval: ${out.approvalRequired}` : schedule ? 'Scheduled.' : 'Publishing now.');
    } else if (action === 'submit') {
      await api(`/posts/${saved.id}/submit`, 'POST', {});
      setMessage('Sent for approval.');
    } else setMessage('Draft saved.');
    if (post) existing.reload();
    else navigate(`/compose/${saved.id}`);
  });
  const onTarget = (fn: () => Promise<unknown>) => run(async () => { await fn(); existing.reload(); });

  return (
    <Page title={post ? 'Post' : 'Compose'} actions={post && <Badge status={post.targets.some(t => t.status === 'action_required') ? 'action_required' : post.status} />}>
      <div className="composer">
        <section>
          <fieldset disabled={!editable}>
            <legend>Post to</legend>
            {accounts.data?.map(a => (
              <label key={a.id} className="check">
                <input type="checkbox" checked={a.id in selected} onChange={() => toggle(a.id)} />
                {a.displayName} <small>{PLATFORMS[a.platform as PlatformId].name}</small>
              </label>
            ))}
            {accounts.data && !accounts.data.length && <p>Connect an account first.</p>}
          </fieldset>
          <label>Text<textarea rows={7} value={text} onChange={e => setText(e.target.value)} disabled={!editable} /></label>
          {!!templates.data?.some(t => t.kind === 'post') && (
            <select value="" disabled={!editable} aria-label="Insert template" onChange={e => setText(t => t + (templates.data!.find(x => x.id === e.target.value)?.body ?? ''))}>
              <option value="">Insert a template…</option>
              {templates.data.filter(t => t.kind === 'post').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <div className="thumbs">
            {media.map(m => (
              <figure key={m.id}>
                {m.thumbUrl ? <img src={m.thumbUrl} alt={m.filename} /> : <span>{m.filename}</span>}
                {editable && <button onClick={() => setMediaIds(ids => ids.filter(x => x !== m.id))} aria-label={`Remove ${m.filename}`}>×</button>}
              </figure>
            ))}
          </div>
          {editable && (
            <div className="row">
              <label className="button secondary">Upload<input hidden type="file" multiple accept="image/*,video/*" onChange={e => e.target.files && upload(e.target.files)} /></label>
              <select value="" aria-label="Add from library" onChange={e => e.target.value && setMediaIds(ids => [...new Set([...ids, e.target.value])])}>
                <option value="">Add from library…</option>
                {library.data?.items.map(m => <option key={m.id} value={m.id}>{m.filename}</option>)}
              </select>
            </div>
          )}
        </section>

        <section>
          <div className="tabs" role="tablist">
            {chosen.map(a => (
              <button key={a.id} role="tab" aria-selected={a.id === active?.id} className={check(a).ok ? '' : 'bad'} onClick={() => setTab(a.id)}>
                {PLATFORMS[a.platform as PlatformId].name}
              </button>
            ))}
          </div>
          {active ? (() => {
            const caps = PLATFORMS[active.platform as PlatformId];
            const o = selected[active.id]!;
            const result = check(active);
            const setField = (name: string, value: unknown) => patch(active.id, { overrides: { ...o.overrides, [name]: value } });
            return (
              <>
                <label className="check">
                  <input type="checkbox" disabled={!editable} checked={o.text !== undefined} onChange={e => patch(active.id, { text: e.target.checked ? text : undefined })} />
                  Different text for {active.displayName}
                </label>
                {o.text !== undefined && <textarea rows={5} disabled={!editable} value={o.text} onChange={e => patch(active.id, { text: e.target.value })} aria-label="Text override" />}
                {caps.overrides.map(f => f.type === 'boolean' ? (
                  <label key={f.name} className="check">
                    <input type="checkbox" disabled={!editable} checked={!!o.overrides[f.name]} onChange={e => setField(f.name, e.target.checked)} />{f.label}
                  </label>
                ) : (
                  <label key={f.name}>
                    {f.label}{f.required && ' *'}
                    {f.type === 'select' ? (
                      <select disabled={!editable} value={String(o.overrides[f.name] ?? '')} onChange={e => setField(f.name, e.target.value || undefined)}>
                        <option value="">Default</option>
                        {f.options!.map(x => <option key={x}>{x}</option>)}
                      </select>
                    ) : (
                      <input disabled={!editable} value={String(o.overrides[f.name] ?? '')} onChange={e => setField(f.name, e.target.value || undefined)} />
                    )}
                  </label>
                ))}
                <div className="preview">
                  <strong>{active.displayName}</strong>
                  <p>{o.text ?? text}</p>
                  <div className="thumbs">{media.map(m => m.thumbUrl && <img key={m.id} src={m.thumbUrl} alt="" />)}</div>
                </div>
                <p className={result.ok ? 'ok' : 'error'}>{result.length}/{result.limit} {result.errors.join(' ')}</p>
                {[...result.warnings, caps.note].filter(Boolean).map(w => <p key={w} className="hint">{w}</p>)}
              </>
            );
          })() : <p className="empty">Select accounts to see previews.</p>}
        </section>
      </div>

      {editable && (
        <div className="row bar">
          <label>Schedule<input type="datetime-local" value={schedule} onChange={e => setSchedule(e.target.value)} /></label>
          <label>Repeat every (days)<input type="number" min={1} max={365} value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
          <button className="secondary" disabled={busy || !chosen.length} onClick={() => act('save')}>Save draft</button>
          <button className="secondary" disabled={busy || !chosen.length || invalid} onClick={() => act('submit')}>Submit for approval</button>
          <button disabled={busy || !chosen.length || invalid} onClick={() => act('publish')}>{schedule ? 'Schedule' : 'Post now'}</button>
        </div>
      )}
      <ErrorText error={error} />
      {message && <p className="ok" role="status">{message}</p>}

      {post && (
        <>
          <h2>Status</h2>
          <ul className="list">
            {post.targets.map(t => (
              <li key={t.id}>
                <div className="row">
                  <strong>{t.accountName}</strong><Badge status={t.status} /><small>{when(t.publishedAt)}</small>
                  {t.externalUrl && <a href={t.externalUrl} target="_blank" rel="noreferrer">View</a>}
                  {t.status === 'failed' && <button className="secondary" onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/retry`, 'POST', {}))}>Retry</button>}
                  {t.status === 'action_required' && (
                    <>
                      <button className="secondary" onClick={() => navigator.clipboard.writeText(t.text ?? post.text)}>Copy text</button>
                      <button onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/posted`, 'POST', { url: window.prompt('Link to your post (optional)') || undefined }))}>I posted it</button>
                    </>
                  )}
                </div>
                {t.lastError && <p className="error">{t.lastError}</p>}
              </li>
            ))}
          </ul>
          <div className="row">
            {post.status === 'scheduled' && <button className="secondary" onClick={() => onTarget(() => api(`/posts/${post.id}/cancel`, 'POST', {}))}>Cancel schedule</button>}
            {post.status !== 'publishing' && (
              <button className="link" onClick={() => window.confirm('Delete this post here? Already published copies stay on the platforms.') && run(async () => { await api(`/posts/${post.id}`, 'DELETE'); navigate('/'); })}>Delete</button>
            )}
          </div>
        </>
      )}
    </Page>
  );
}

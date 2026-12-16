import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  capabilitiesFor, countText, PLATFORMS, splitIntoThread, targetSegments, validateThread,
  type Account, type MediaAsset, type PlatformId, type Post, type QuotaStatus,
} from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Avatar, Badge, ErrorText, Page, platformColor } from '../ui.tsx';

type Poll = { options: string[]; durationMinutes: number };
type Override = { text?: string; firstComment?: string; contentType?: 'story' | 'reel' | 'short'; scheduleMode?: 'platform'; overrides: Record<string, unknown> };
const SPECIAL = ['story', 'reel', 'short'] as const;
const RATIOS = ['1:1', '4:5', '9:16', '16:9'];
const DURATIONS = [[1440, '1 day'], [4320, '3 days'], [10080, '7 days']] as const;
type Part = { key: number; text: string; mediaIds: string[] };

/** A local datetime-input value for an ISO instant. */
const toLocal = (iso: string) => new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
let nextKey = 1;
const part = (text = '', mediaIds: string[] = []): Part => ({ key: nextKey++, text, mediaIds });

export function Composer() {
  const { id } = useParams();
  const navigate = useNavigate();
  // A calendar slot passes the time it stands for.
  const query = useSearchParams()[0];
  const at = query.get('at');
  const accounts = useData<Account[]>('/accounts');
  const library = useData<{ items: MediaAsset[] }>('/media?limit=40');
  const templates = useData<{ id: string; name: string; body: string; kind: string }[]>('/templates');
  const quotas = useData<QuotaStatus[]>('/quotas');
  const sets = useData<{ id: string; name: string; accountIds: string[] }[]>('/sets');
  const existing = useData<Post>(id ? `/posts/${id}` : null);
  const [parts, setParts] = useState<Part[]>(() => [part()]);
  const [alt, setAlt] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, Override>>({});
  const [tab, setTab] = useState<string>();
  const [schedule, setSchedule] = useState('');
  const [repeat, setRepeat] = useState('');
  const [message, setMessage] = useState<string>();
  const dragged = useRef<number>(null);
  const [focal, setFocal] = useState<Record<string, [number, number]>>({});
  const { busy, error, run } = useAction();
  const post = id && existing.data?.id === id ? existing.data : undefined;
  const editable = !post || ['draft', 'pending_approval', 'scheduled', 'cancelled'].includes(post.status);

  useEffect(() => {
    if (!post) return;
    setParts(post.segments.map(s => part(s.text, s.mediaIds)));
    setAlt(post.altText);
    setSelected(Object.fromEntries(post.targets.map(t => [t.accountId, {
      text: t.text ?? undefined, firstComment: t.firstComment ?? undefined, overrides: t.overrides,
      contentType: SPECIAL.find(x => x === t.contentType), scheduleMode: t.scheduleMode === 'platform' ? 'platform' as const : undefined,
    }])));
    setSchedule(post.scheduledAt && post.status !== 'published' ? toLocal(post.scheduledAt) : '');
    setRepeat(post.repeatEveryDays ? String(post.repeatEveryDays) : '');
  }, [post?.id]);
  useEffect(() => {
    if (id) return;
    setParts([part(query.get('text') ?? '', query.get('media') ? [query.get('media')!] : [])]); setAlt({}); setSelected({}); setSchedule(at && !Number.isNaN(Date.parse(at)) ? toLocal(at) : ''); setRepeat('');
  }, [id, at]);

  const mediaOf = (ids: string[]) => ids.map(m => library.data?.items.find(x => x.id === m)).filter((x): x is MediaAsset => !!x);
  const segments = parts.map(p => ({ text: p.text, media: mediaOf(p.mediaIds).map(m => ({ ...m, alt: alt[m.id] })) }));
  const chosen = useMemo(() => (accounts.data ?? []).filter(a => a.id in selected), [accounts.data, selected]);
  const active = chosen.find(a => a.id === tab) ?? chosen[0];
  const check = (a: Account) => validateThread(a.platform as PlatformId, { segments, ...selected[a.id], overrides: selected[a.id]?.overrides ?? {} });
  const invalid = chosen.some(a => !check(a).ok);
  const canThread = !chosen.length || chosen.some(a => capabilitiesFor(a.platform as PlatformId).thread.supported);

  const toggle = (accountId: string) => setSelected(s => {
    const next = { ...s };
    if (accountId in next) delete next[accountId];
    else next[accountId] = { overrides: {} };
    return next;
  });
  const applySet = (ids: string[]) => setSelected(s => Object.fromEntries(ids.filter(x => accounts.data?.some(a => a.id === x)).map(x => [x, s[x] ?? { overrides: {} }])));
  const saveSet = () => {
    const name = window.prompt('Name this set of channels');
    if (name?.trim()) void run(async () => { await api('/sets', 'POST', { name, accountIds: chosen.map(a => a.id) }); sets.reload(); });
  };
  const addSignature = (body: string) => setParts(list => list.map((p, i) => (i === list.length - 1 ? { ...p, text: p.text.trim() ? `${p.text.trimEnd()}\n\n${body}` : body } : p)));
  const shortenLinks = () => run(async () => {
    const texts: string[] = [];
    for (const p of parts) texts.push(p.text.includes('http') ? (await api<{ text: string }>('/tools/shorten', 'POST', { text: p.text })).text : p.text);
    setParts(list => list.map((p, i) => ({ ...p, text: texts[i] ?? p.text })));
  });
  const signatures = templates.data?.filter(t => t.kind === 'signature') ?? [];
  const patch = (accountId: string, p: Partial<Override>) => setSelected(s => ({ ...s, [accountId]: { ...s[accountId]!, ...p } }));
  const edit = (key: number, change: (p: Part) => Partial<Part>) => setParts(list => list.map(p => (p.key === key ? { ...p, ...change(p) } : p)));
  const move = (from: number, to: number) => setParts(list => {
    if (to < 0 || to >= list.length || from === to) return list;
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  });
  const attach = (key: number, mediaId: string) => edit(key, p => ({ mediaIds: [...new Set([...p.mediaIds, mediaId])] }));
  const upload = (key: number, files: FileList) => run(async () => {
    for (const file of files) {
      const form = new FormData();
      form.set('file', file);
      attach(key, (await api<MediaAsset>('/media', 'POST', form)).id);
    }
    library.reload();
  });
  /** Swaps an image for a cropped copy, kept in the library beside the original. */
  const cropTo = (key: number, mediaId: string, ratio: string) => run(async () => {
    const [focalX, focalY] = focal[mediaId] ?? [0.5, 0.5];
    const copy = await api<MediaAsset>(`/media/${mediaId}/variants`, 'POST', { ratio, focalX, focalY });
    library.reload();
    if (alt[mediaId]) setAlt(a => ({ ...a, [copy.id]: a[mediaId]! }));
    edit(key, p => ({ mediaIds: p.mediaIds.map(m => (m === mediaId ? copy.id : m)) }));
  });
  /** Splits the whole text at the given platform's limit. Media stays with the first part. */
  const autoSplit = (platform: PlatformId) => setParts(list => {
    const pieces = splitIntoThread(list.map(p => p.text).join('\n\n'), platform);
    const mediaIds = list.flatMap(p => p.mediaIds);
    return pieces.map((text, i) => part(text, i === 0 ? mediaIds : []));
  });

  const save = () => {
    const thread = parts.length > 1;
    const body = {
      ...(thread ? { segments: parts.map(p => ({ text: p.text, mediaIds: p.mediaIds })) } : { text: parts[0]!.text, mediaIds: parts[0]!.mediaIds }),
      altText: Object.fromEntries(parts.flatMap(p => p.mediaIds).filter(m => alt[m]?.trim()).map(m => [m, alt[m]!])),
      scheduledAt: schedule ? new Date(schedule).toISOString() : null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      repeatEveryDays: repeat ? Number(repeat) : null,
      targets: chosen.map(a => {
        const { overrides: { poll, ...overrides }, text, firstComment, contentType, scheduleMode } = selected[a.id]!;
        return { accountId: a.id, text, firstComment: firstComment || undefined, contentType, scheduleMode, overrides, poll };
      }),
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
  const onTarget = (fn: () => Promise<unknown>) => run(async () => { await fn(); existing.reload(); setTimeout(existing.reload, 2500); });

  return (
    <Page title={post ? 'Post' : 'Compose'} actions={post && <Badge status={post.targets.some(t => t.status === 'action_required') ? 'action_required' : post.status} />}>
      <div className="composer">
        <section>
          <fieldset disabled={!editable}>
            <legend>Post to</legend>
            {accounts.data?.map(a => (
              <label key={a.id} className={`pick ${a.id in selected ? 'on' : ''}`} style={{ '--c': platformColor(a.platform) } as React.CSSProperties}>
                <input type="checkbox" checked={a.id in selected} onChange={() => toggle(a.id)} />
                <Avatar id={a.platform} size={26} />{a.displayName}
              </label>
            ))}
            {accounts.data && !accounts.data.length && <p>Connect an account first.</p>}
            {(!!sets.data?.length || !!chosen.length) && (
              <div className="row sets">
                {sets.data?.map(s => (
                  <span key={s.id} className="chip">
                    <button type="button" className="link" onClick={() => applySet(s.accountIds)}>{s.name}</button>
                    <button type="button" className="link" aria-label={`Delete set ${s.name}`} onClick={() => window.confirm(`Delete the set "${s.name}"?`) && run(async () => { await api(`/sets/${s.id}`, 'DELETE'); sets.reload(); })}>×</button>
                  </span>
                ))}
                {!!chosen.length && <button type="button" className="link" onClick={saveSet}>Save as a set</button>}
              </div>
            )}
          </fieldset>
          {!!chosen.length && (
            <ul className="types" aria-label="How each account will post this">
              {chosen.map(a => {
                const c = check(a);
                const q = quotas.data?.find(x => x.accountId === a.id);
                const need = c.segments.length;
                return (
                  <li key={a.id}>
                    <Avatar id={a.platform} size={18} />
                    <span className="chip">{c.contentType === 'thread' ? `Thread of ${need}` : c.contentType === 'feed' ? 'Single post' : c.contentType}</span>
                    {q && q.used + need > q.limit && <span className="error">Daily limit reached ({q.used}/{q.limit}): sends after {when(q.resetsAt)}</span>}
                    {q && q.used + need <= q.limit && q.used + need >= q.limit * 0.7 && <small>{q.limit - q.used} posts left today</small>}
                  </li>
                );
              })}
            </ul>
          )}

          {editable && !!signatures.length && (
            <label>Add a signature
              <select value="" onChange={e => { const s = signatures.find(x => x.id === e.target.value); if (s) addSignature(s.body); }}>
                <option value="">Choose…</option>
                {signatures.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}

          {editable && parts.some(p => /https?:\/\//.test(p.text)) && <button type="button" className="secondary" disabled={busy} onClick={shortenLinks}>Shorten links</button>}

          <ol className="parts">
            {parts.map((p, i) => (
              <li key={p.key} className={parts.length > 1 ? 'part' : ''}
                onDragOver={e => dragged.current !== null && e.preventDefault()}
                onDrop={() => { if (dragged.current !== null) move(dragged.current, i); dragged.current = null; }}>
                {parts.length > 1 && (
                  <div className="row part-head">
                    <span className="drag" draggable={editable} onDragStart={() => { dragged.current = i; }} title="Drag to reorder" aria-hidden="true">⠿</span>
                    <strong>Part {i + 1}</strong>
                    {active && selected[active.id]?.text === undefined && <small>{countText(p.text, PLATFORMS[active.platform as PlatformId].counting)}/{PLATFORMS[active.platform as PlatformId].textLimit}</small>}
                    {editable && (
                      <>
                        <button className="icon-button" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move part ${i + 1} up`}>↑</button>
                        <button className="icon-button" disabled={i === parts.length - 1} onClick={() => move(i, i + 1)} aria-label={`Move part ${i + 1} down`}>↓</button>
                        <button className="link" onClick={() => setParts(l => l.filter(x => x.key !== p.key))} aria-label={`Remove part ${i + 1}`}>Remove</button>
                      </>
                    )}
                  </div>
                )}
                <label>{parts.length > 1 ? <span className="sr-only">Text of part {i + 1}</span> : 'Text'}
                  <textarea rows={parts.length > 1 ? 4 : 7} value={p.text} disabled={!editable} onChange={e => edit(p.key, () => ({ text: e.target.value }))} />
                </label>
                <div className="thumbs">
                  {mediaOf(p.mediaIds).map(m => (
                    <div key={m.id} className="attached">
                      <figure>
                        {m.thumbUrl ? (
                          <img src={m.thumbUrl} alt={alt[m.id] || m.filename} title="Click the subject to keep it in view when cropping"
                            onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setFocal(f => ({ ...f, [m.id]: [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] })); }} />
                        ) : <span>{m.filename}</span>}
                        {editable && <button onClick={() => edit(p.key, x => ({ mediaIds: x.mediaIds.filter(v => v !== m.id) }))} aria-label={`Remove ${m.filename}`}>×</button>}
                      </figure>
                      <label>Alt text for {m.filename}
                        <input value={alt[m.id] ?? ''} disabled={!editable} maxLength={1500} placeholder="Describe the image" onChange={e => setAlt(a => ({ ...a, [m.id]: e.target.value }))} />
                        {!alt[m.id]?.trim() && <small className="missing">Missing: people using screen readers will not know what this shows.</small>}
                      </label>
                      {editable && m.mimeType.startsWith('image/') && m.mimeType !== 'image/gif' && (
                        <select value="" disabled={busy} aria-label={`Crop ${m.filename}`} onChange={e => e.target.value && cropTo(p.key, m.id, e.target.value)}>
                          <option value="">Crop…{focal[m.id] ? ' (subject marked)' : ''}</option>
                          {RATIOS.map(r => <option key={r}>{r}</option>)}
                        </select>
                      )}
                    </div>
                  ))}
                </div>
                {editable && (
                  <div className="row">
                    <label className="button secondary">Upload<input hidden type="file" multiple accept="image/*,video/*" onChange={e => e.target.files && upload(p.key, e.target.files)} /></label>
                    <select value="" aria-label={`Add from library to part ${i + 1}`} onChange={e => e.target.value && attach(p.key, e.target.value)}>
                      <option value="">Add from library…</option>
                      {library.data?.items.map(m => <option key={m.id} value={m.id}>{m.filename}</option>)}
                    </select>
                  </div>
                )}
              </li>
            ))}
          </ol>
          {editable && (
            <div className="row">
              {canThread && <button className="secondary" onClick={() => setParts(l => [...l, part()])}>+ Add to thread</button>}
              {!!templates.data?.some(t => t.kind === 'post') && (
                <select value="" aria-label="Insert template" onChange={e => edit(parts[0]!.key, p => ({ text: p.text + (templates.data!.find(x => x.id === e.target.value)?.body ?? '') }))}>
                  <option value="">Insert a template…</option>
                  {templates.data.filter(t => t.kind === 'post').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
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
            const platform = active.platform as PlatformId;
            const caps = PLATFORMS[platform];
            const o = selected[active.id]!;
            const result = check(active);
            const can = capabilitiesFor(platform);
            const special = SPECIAL.filter(x => can.contentTypes.includes(x));
            const poll = o.overrides.poll as Poll | undefined;
            const preview = targetSegments(platform, segments, o);
            const setField = (name: string, value: unknown) => patch(active.id, { overrides: { ...o.overrides, [name]: value } });
            return (
              <>
                <label className="check">
                  <input type="checkbox" disabled={!editable} checked={o.text !== undefined} onChange={e => patch(active.id, { text: e.target.checked ? parts[0]!.text : undefined })} />
                  Different text for {active.displayName}
                </label>
                {!!special.length && (
                  <label>Post as
                    <select disabled={!editable} value={o.contentType ?? ''} onChange={e => patch(active.id, { contentType: SPECIAL.find(x => x === e.target.value) })}>
                      <option value="">Normal post</option>
                      {special.map(x => <option key={x} value={x}>{x[0]!.toUpperCase() + x.slice(1)}</option>)}
                    </select>
                  </label>
                )}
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
                {can.firstComment && (
                  <label>First comment (posted right after, from your account)
                    <input disabled={!editable} value={o.firstComment ?? ''} onChange={e => patch(active.id, { firstComment: e.target.value })} />
                  </label>
                )}
                {can.poll && (
                  <fieldset disabled={!editable}>
                    <legend>Poll</legend>
                    <label className="check">
                      <input type="checkbox" checked={!!poll} onChange={e => setField('poll', e.target.checked ? { options: ['', ''], durationMinutes: 1440 } : undefined)} />Add a poll (the text is the question)
                    </label>
                    {poll && (
                      <>
                        {poll.options.map((x, i) => (
                          <input key={i} value={x} maxLength={can.poll!.optionLength} placeholder={`Choice ${i + 1}`} aria-label={`Choice ${i + 1}`}
                            onChange={e => setField('poll', { ...poll, options: poll.options.map((v, n) => (n === i ? e.target.value : v)) })} />
                        ))}
                        <div className="row">
                          {poll.options.length < can.poll!.maxOptions && <button type="button" className="link" onClick={() => setField('poll', { ...poll, options: [...poll.options, ''] })}>Add a choice</button>}
                          {poll.options.length > 2 && <button type="button" className="link" onClick={() => setField('poll', { ...poll, options: poll.options.slice(0, -1) })}>Remove last choice</button>}
                          <select value={poll.durationMinutes} aria-label="Poll length" onChange={e => setField('poll', { ...poll, durationMinutes: Number(e.target.value) })}>
                            {DURATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        </div>
                      </>
                    )}
                  </fieldset>
                )}
                {can.nativeSchedule && (
                  <label className="check">
                    <input type="checkbox" disabled={!editable} checked={o.scheduleMode === 'platform'} onChange={e => patch(active.id, { scheduleMode: e.target.checked ? 'platform' : undefined })} />
                    Let {can.name} hold the scheduled post and publish it itself
                  </label>
                )}
                <div aria-label={`Preview for ${active.displayName}`} role="group">
                  {preview.map((s, i) => (
                    <div className="preview" key={i}>
                      <div className="row"><Avatar id={active.platform} size={32} /><strong>{active.displayName}</strong><small>{preview.length > 1 ? `${i + 1} of ${preview.length}` : 'Preview'}</small></div>
                      <p>{s.text || 'Start typing to see your post here.'}</p>
                      {s.media[0]?.url && s.media[0].mimeType.startsWith('image/') && <img src={s.media[0].url} alt={s.media[0].alt || ''} />}
                      <div className="thumbs">{s.media.slice(1).map(m => m.thumbUrl && <img key={m.id} src={m.thumbUrl} alt={m.alt || ''} />)}</div>
                    </div>
                  ))}
                </div>
                <p className={result.ok ? 'ok' : 'error'}>{result.length}/{result.limit} {result.errors.join(' ')}</p>
                {result.suggestedSegments && editable && <button className="secondary" onClick={() => autoSplit(platform)}>Split into a thread of {result.suggestedSegments.length}</button>}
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
                  {['published', 'edited', 'partial', 'scheduled_on_platform'].includes(t.status) && (() => {
                    const actions = capabilitiesFor(t.platform as PlatformId).postPublishActions;
                    const url = `/posts/${post.id}/targets/${t.id}/remote`;
                    return (
                      <>
                        {actions.includes('edit') && (
                          <button className="secondary" onClick={() => {
                            const text = window.prompt('New text for the published post', t.segments[0]?.text ?? post.text);
                            if (text) onTarget(() => api(url, 'PUT', { text }));
                          }}>Edit</button>
                        )}
                        {actions.includes('delete') ? (
                          <button className="link" onClick={() => window.confirm(`Delete this from ${t.accountName} on the platform? This cannot be undone.`) && onTarget(() => api(url, 'DELETE'))}>Delete from platform</button>
                        ) : <small>{PLATFORMS[t.platform as PlatformId].name} only allows deleting in its own app</small>}
                      </>
                    );
                  })()}
                  {t.status === 'failed' && <button className="secondary" onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/retry`, 'POST', {}))}>Retry</button>}
                  {t.status === 'partial' && <button onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/resume`, 'POST', {}))}>Resume thread</button>}
                  {t.status === 'action_required' && (
                    <>
                      <button className="secondary" onClick={() => navigator.clipboard.writeText(t.text ?? post.text)}>Copy text</button>
                      <button onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/posted`, 'POST', { url: window.prompt('Link to your post (optional)') || undefined }))}>I posted it</button>
                    </>
                  )}
                </div>
                {t.segments.length > 1 && (
                  <ol className="progress">
                    {t.segments.map(s => (
                      <li key={s.position}>
                        <Badge status={s.status} /> <span>{s.text.slice(0, 80)}</span> {s.externalUrl && <a href={s.externalUrl} target="_blank" rel="noreferrer">View</a>}
                        {s.error && <span className="error"> {s.error}</span>}
                      </li>
                    ))}
                  </ol>
                )}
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

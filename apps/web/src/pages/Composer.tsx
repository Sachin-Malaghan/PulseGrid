import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  capabilitiesFor, countText, PLATFORMS, splitIntoThread, targetSegments, validateThread,
  hasAdLabel, type Account, type MediaAsset, type PlatformId, type Post, type QuotaStatus,
} from '@pulsegrid/shared';
import { api, useAction, useData, when } from '../api.ts';
import { Avatar, Badge, ErrorText, Icon, Loading, Page, platformColor } from '../ui.tsx';
import { ask, copy, sure, toast } from '../feedback.tsx';
import type { ShortLink } from './Promote.tsx';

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

type Unsaved = { parts: Omit<Part, 'key'>[]; alt: Record<string, string>; selected: Record<string, Override>; schedule: string; repeat: string };
const keptAs = () => `compose:${localStorage.getItem('workspace') ?? ''}`;
const unsaved = {
  read: (): Unsaved | null => { try { return JSON.parse(sessionStorage.getItem(keptAs()) ?? 'null'); } catch { return null; } },
  write: (v: Unsaved) => { if (v.parts.some(p => p.text || p.mediaIds.length)) sessionStorage.setItem(keptAs(), JSON.stringify(v)); else sessionStorage.removeItem(keptAs()); },
  clear: () => sessionStorage.removeItem(keptAs()),
};

export function Composer() {
  const { id } = useParams();
  const navigate = useNavigate();
  // A calendar slot passes the time it stands for.
  const query = useSearchParams()[0];
  const at = query.get('at');
  // A post that did well, copied into a new one.
  const again = id ? null : query.get('again');
  const source = useData<Post>(again ? `/posts/${again}` : null);
  const links = useData<ShortLink[]>('/links');
  const accounts = useData<Account[]>('/accounts');
  const library = useData<{ items: MediaAsset[] }>('/media?limit=200');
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
  const dragged = useRef<number>(null);
  const [focal, setFocal] = useState<Record<string, [number, number]>>({});
  const { busy, error, run } = useAction();
  const post = id && existing.data?.id === id ? existing.data : undefined;
  const loading = !!id && !post;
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
    const time = at && !Number.isNaN(Date.parse(at)) ? toLocal(at) : '';
    const kept = query.get('text') || query.get('media') ? null : unsaved.read();
    setParts(kept?.parts.length ? kept.parts.map(p => part(p.text, p.mediaIds)) : [part(query.get('text') ?? '', query.get('media') ? [query.get('media')!] : [])]);
    setAlt(kept?.alt ?? {});
    setSelected(kept?.selected ?? {});
    setSchedule(time || (kept?.schedule ?? ''));
    setRepeat(kept?.repeat ?? '');
  }, [id, at]);
  useEffect(() => {
    if (!again || source.data?.id !== again) return;
    setParts(source.data.segments.map(s => part(s.text, s.mediaIds)));
    setAlt(source.data.altText);
    setSelected(Object.fromEntries(source.data.targets.map(t => [t.accountId, { text: t.text ?? undefined, overrides: t.overrides }])));
    setSchedule(''); setRepeat('');
    navigate('/compose', { replace: true }); // so a reload keeps the changes made since
    toast('Copied. Change the opening before you post it.');
  }, [again, source.data]);
  // A new post survives a look at another screen; it is kept in this tab until saved.
  useEffect(() => { if (!id && !again) unsaved.write({ parts, alt, selected, schedule, repeat }); }, [id, again, parts, alt, selected, schedule, repeat]);
  // Publishing finishes on the server, so look again until it has.
  useEffect(() => {
    if (post?.status !== 'publishing' && !post?.targets.some(t => ['queued', 'publishing'].includes(t.status))) return;
    if (post.status === 'scheduled') return;
    const timer = setInterval(existing.reload, 2500);
    return () => clearInterval(timer);
  }, [post]);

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
  const saveSet = async () => {
    const name = await ask({ title: 'Save these channels as a set', label: 'Name' });
    if (name?.trim()) void run(async () => { await api('/sets', 'POST', { name, accountIds: chosen.map(a => a.id) }); sets.reload(); toast('Set saved.'); });
  };
  const addSignature = (body: string) => setParts(list => list.map((p, i) => (i === list.length - 1 ? { ...p, text: p.text.trim() ? `${p.text.trimEnd()}\n\n${body}` : body } : p)));
  const shortenLinks = () => run(async () => {
    const texts: string[] = [];
    for (const p of parts) texts.push(p.text.includes('http') ? (await api<{ text: string }>('/tools/shorten', 'POST', { text: p.text })).text : p.text);
    setParts(list => list.map((p, i) => ({ ...p, text: texts[i] ?? p.text })));
  });
  const labelAd = (accountId: string) => {
    const own = selected[accountId]?.text;
    if (own != null) patch(accountId, { text: `#ad ${own}` });
    else setParts(list => list.map((p, i) => (i === 0 ? { ...p, text: `#ad ${p.text}` } : p)));
  };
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
  const upload = (key: number, files: File[]) => run(async () => {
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
    return api<Post>(id ? `/posts/${id}` : '/posts', id ? 'PUT' : 'POST', body);
  };
  const late = !!schedule && new Date(schedule).getTime() < Date.now();
  const wrong = chosen.filter(a => !check(a).ok).map(a => a.displayName);
  const reason = loading ? '' : !chosen.length ? 'Pick at least one account.' : wrong.length ? `Not ready for ${wrong.join(', ')}. The preview says why.` : late ? 'That time has passed. Pick a later one, or clear it to post now.' : '';
  const act = async (action: 'save' | 'publish' | 'submit') => {
    if (action === 'publish' && !schedule && !await sure(`Post now to ${chosen.length === 1 ? chosen[0]!.displayName : `${chosen.length} accounts`}?`, 'Post now', 'It goes out straight away.')) return;
    await run(async () => {
    const saved = await save();
    // It exists now, so a retry after an error below edits it instead of making a second one.
    if (!id) { unsaved.clear(); navigate(`/compose/${saved.id}`, { replace: true }); }
    try {
    if (action === 'publish') {
      const out = await api<{ approvalRequired?: string }>(`/posts/${saved.id}/publish`, 'POST', schedule ? { at: new Date(schedule).toISOString() } : {});
      toast(out.approvalRequired ? `Sent for approval: ${out.approvalRequired}` : schedule ? 'Scheduled.' : 'Publishing now.');
    } else if (action === 'submit') {
      await api(`/posts/${saved.id}/submit`, 'POST', {});
      toast('Sent for approval.');
    } else toast('Draft saved.');
    } finally { existing.reload(); }
    });
  };
  const onTarget = (fn: () => Promise<unknown>) => run(async () => { await fn(); existing.reload(); setTimeout(existing.reload, 2500); });

  return (
    <Page title={post ? 'Post' : 'Compose'} actions={post && <Badge status={post.targets.some(t => t.status === 'action_required') ? 'action_required' : post.status} />}>
      {loading && !existing.error && <Loading />}
      <div className="composer" hidden={loading}>
        <section>
          <fieldset disabled={!editable}>
            <legend>Post to</legend>
            {accounts.data?.map(a => (
              <label key={a.id} className={`pick ${a.id in selected ? 'on' : ''}`} style={{ '--c': platformColor(a.platform) } as React.CSSProperties}>
                <input type="checkbox" checked={a.id in selected} onChange={() => toggle(a.id)} />
                <Avatar id={a.platform} size={26} />{a.displayName}
              </label>
            ))}
            {accounts.data && !accounts.data.length && <p><Link to="/connections">Connect an account</Link> to start posting.</p>}
            {(!!sets.data?.length || !!chosen.length) && (
              <div className="row sets">
                {sets.data?.map(s => (
                  <span key={s.id} className="chip">
                    <button type="button" className="link" onClick={() => applySet(s.accountIds)}>{s.name}</button>
                    <button type="button" className="link" aria-label={`Delete set ${s.name}`} onClick={async () => await sure(`Delete the set "${s.name}"?`) && run(async () => { await api(`/sets/${s.id}`, 'DELETE'); sets.reload(); })}>×</button>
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
                  <textarea rows={parts.length > 1 ? 4 : 7} placeholder={parts.length > 1 ? undefined : 'What do you want to say?'} value={p.text} disabled={!editable} onChange={e => edit(p.key, () => ({ text: e.target.value }))} />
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
                    <label className="button secondary">{busy ? 'Working…' : 'Upload'}<input hidden disabled={busy} type="file" multiple accept="image/*,video/*" onChange={e => { if (e.target.files?.length) void upload(p.key, [...e.target.files]); e.target.value = ''; }} /></label>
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
              {!!links.data?.length && (
                <select value="" aria-label="Insert a counted link" onChange={e => { const l = links.data!.find(x => x.id === e.target.value); if (l) edit(parts[0]!.key, p => ({ text: `${p.text.trimEnd()}${p.text.trim() ? '\n' : ''}${l.short}` })); }}>
                  <option value="">Insert a link…</option>
                  {links.data.map(l => <option key={l.id} value={l.id}>{l.title}</option>)}
                </select>
              )}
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
            const written = preview.map(x => x.text).join('\n');
            const ads = links.data?.some(l => l.isAd && written.includes(l.short)) && !hasAdLabel(written);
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
                        <option value="">{f.name === 'privacy' ? `Default (${f.options![0]!.toLowerCase().replaceAll('_', ' ')})` : 'Default'}</option>
                        {f.options!.map(x => <option key={x} value={x}>{x.toLowerCase().replaceAll('_', ' ')}</option>)}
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
                <p className={result.ok ? 'ok' : 'error'}>{result.length} of {result.limit} characters. {result.errors.join(' ')}</p>
                {result.suggestedSegments && editable && <button className="secondary" onClick={() => autoSplit(platform)}>Split into a thread of {result.suggestedSegments.length}</button>}
                {ads && <p className="notice">You earn from a link here, so readers must be told. {editable && <button className="link" onClick={() => labelAd(active.id)}>Add #ad</button>}</p>}
                {[...result.warnings, caps.note].filter(Boolean).map(w => <p key={w} className="hint">{w}</p>)}
              </>
            );
          })() : <div className="blank"><Icon name="compose" /><strong>Your preview appears here</strong><p>Pick an account under “Post to” to see how the post will look and whether it fits.</p></div>}
        </section>
      </div>

      {editable && !loading && (
        <div className="bar">
          <div className="row">
          <label>Schedule<input type="datetime-local" min={toLocal(new Date().toISOString())} value={schedule} onChange={e => setSchedule(e.target.value)} /></label>
          <label>Repeat every (days)<input type="number" placeholder="Never" min={1} max={365} value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
          <button className="secondary" disabled={busy || !chosen.length} onClick={() => act('save')}>Save draft</button>
          <button className="secondary" disabled={busy || !chosen.length || invalid || late} onClick={() => act('submit')}>Submit for approval</button>
          <button disabled={busy || !chosen.length || invalid || late} onClick={() => act('publish')}>{busy ? 'Working…' : schedule ? 'Schedule' : 'Post now'}</button>
          </div>
          {reason && <small role="status">{reason}</small>}
          <ErrorText error={error} />
        </div>
      )}
      <ErrorText error={existing.error} />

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
                          <button className="secondary" onClick={async () => {
                            const text = await ask({ title: 'Edit the published post', label: 'Text', type: 'textarea', value: t.segments[0]?.text ?? post.text });
                            if (text) void onTarget(() => api(url, 'PUT', { text }));
                          }}>Edit</button>
                        )}
                        {actions.includes('delete') ? (
                          <button className="link" onClick={async () => await sure(`Delete this from ${t.accountName} ?`, 'Delete', 'It is removed from the network. This cannot be undone.') && onTarget(() => api(url, 'DELETE'))}>Delete from platform</button>
                        ) : <small>{PLATFORMS[t.platform as PlatformId].name} only allows deleting in its own app</small>}
                      </>
                    );
                  })()}
                  {t.status === 'failed' && <button className="secondary" onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/retry`, 'POST', {}))}>Retry</button>}
                  {t.status === 'partial' && <button onClick={() => onTarget(() => api(`/posts/${post.id}/targets/${t.id}/resume`, 'POST', {}))}>Resume thread</button>}
                  {t.status === 'action_required' && (
                    <>
                      <button className="secondary" onClick={() => copy(t.text ?? post.text)}>Copy text</button>
                      <button onClick={async () => { const url = await ask({ title: 'Mark as posted', label: 'Link to your post (optional)', optional: true, action: 'Mark as posted' }); if (url !== null) void onTarget(() => api(`/posts/${post.id}/targets/${t.id}/posted`, 'POST', { url: url || undefined })); }}>I posted it</button>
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
              <button className="link" onClick={async () => await sure('Delete this post?', 'Delete', 'Copies already published stay on the networks.') && run(async () => { await api(`/posts/${post.id}`, 'DELETE'); navigate('/'); })}>Delete</button>
            )}
          </div>
        </>
      )}
    </Page>
  );
}

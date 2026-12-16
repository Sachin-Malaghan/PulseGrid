import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { Alert, Image, Share } from 'react-native';
import { api, useData } from './api';
import { loadDraft, saveDraft } from './draft';
import { Reorder } from './reorder';
import { Button, Card, Input, Row, Screen, T } from './ui';

interface Segment { position: number; text: string; status: string; error: string | null }
interface Target { id: string; platform: string; accountName: string; status: string; text: string | null; lastError: string | null; segments: Segment[] }
interface Post { id: string; text: string; status: string; scheduledAt: string | null; targets: Target[] }
interface Preflight { ok: boolean; checks: { id: string; label: string; ok: boolean; fix?: string }[] }
interface Account { id: string; platform: string; displayName: string; preflight: Preflight | null }
interface Quota { accountId: string; accountName: string; used: number; limit: number; resetsAt: string }
interface Check { accountId: string; errors: string[]; warnings: string[]; contentType: string; segments: unknown[]; suggestedSegments?: string[] }
interface Part { text: string; mediaIds: string[] }
type PostType = 'story' | 'reel' | 'short';
interface Extra { contentType?: PostType; firstComment?: string; poll?: string[]; platformHold?: boolean }
interface Caps { contentTypes: string[]; firstComment: boolean; nativeSchedule: boolean; poll: { maxOptions: number; optionLength: number } | null; postPublishActions: string[] }
interface Media { id: string; thumbUrl: string | null; filename: string }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');
const words = (s: string) => s.replace(/_/g, ' ');
/** Run an action and show why it failed. */
const attempt = (fn: () => Promise<unknown>) => fn().catch((e: Error) => Alert.alert('Could not do that', e.message));
const confirm = (title: string, fn: () => Promise<unknown>) =>
  Alert.alert(title, undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Yes', style: 'destructive', onPress: () => void attempt(fn) }]);

/** Delete from the platform, where its API allows. */
function Remote({ post, target, done }: { post: string; target: Target; done: () => Promise<unknown> }) {
  const caps = useData<Caps>(`/platforms/${target.platform}/capabilities`);
  if (!caps.data?.postPublishActions.includes('delete')) return null;
  return <Button quiet label="Delete from platform" onPress={() => confirm(`Delete this from ${target.accountName}? This cannot be undone.`, async () => { await api(`/posts/${post}/targets/${target.id}/remote`, 'DELETE'); await done(); })} />;
}

/** What this account can do beyond a plain post. */
function Extras({ account, value, onChange }: { account: Account; value: Extra; onChange: (v: Extra) => void }) {
  const { data } = useData<Caps>(`/platforms/${account.platform}/capabilities`);
  if (!data) return null;
  const special = (['story', 'reel', 'short'] as const).filter(x => data.contentTypes.includes(x));
  const { poll } = value;
  return (
    <>
      {!!special.length && (
        <Row>
          <Button quiet={!!value.contentType} label="Normal post" onPress={() => onChange({ ...value, contentType: undefined })} />
          {special.map(x => <Button key={x} quiet={value.contentType !== x} label={x} onPress={() => onChange({ ...value, contentType: x })} />)}
        </Row>
      )}
      {data.firstComment && <Input placeholder="First comment (optional)" accessibilityLabel={`First comment for ${account.displayName}`} value={value.firstComment ?? ''} onChangeText={firstComment => onChange({ ...value, firstComment })} />}
      {data.poll && <Button quiet label={poll ? 'Remove poll' : 'Add a 1-day poll'} onPress={() => onChange({ ...value, poll: poll ? undefined : ['', ''] })} />}
      {poll?.map((choice, i) => (
        <Input key={i} placeholder={`Choice ${i + 1}`} maxLength={data.poll!.optionLength} value={choice} onChangeText={v => onChange({ ...value, poll: poll.map((x, n) => (n === i ? v : x)) })} />
      ))}
      {poll && poll.length < data.poll!.maxOptions && <Button quiet label="Add a choice" onPress={() => onChange({ ...value, poll: [...poll, ''] })} />}
      {data.nativeSchedule && <Button quiet={!value.platformHold} label={value.platformHold ? 'Platform holds it: on' : 'Let the platform hold it'} onPress={() => onChange({ ...value, platformHold: !value.platformHold })} />}
    </>
  );
}

export function Posts() {
  const { data, error, loading, reload } = useData<{ items: Post[] }>('/posts?limit=50');
  return (
    <Screen loading={loading} reload={reload}>
      {error && <T bad>{error}</T>}
      {data && !data.items.length && <T muted>No posts yet.</T>}
      {data?.items.map(p => (
        <Card key={p.id}>
          <T>{p.text || '(media only)'}</T>
          <T muted>{words(p.status)} {when(p.scheduledAt)}</T>
          {p.targets.map(t => (
            <Card key={t.id}>
              <T>{t.accountName}: {words(t.status)}</T>
              {t.segments.length > 1 && t.segments.map(s => <T key={s.position} muted>{s.position + 1}. {words(s.status)} · {s.text.slice(0, 50)}</T>)}
              {t.lastError && <T bad>{t.lastError}</T>}
              <Row>
                {t.status === 'action_required' && (
                  <>
                    {/* Assisted publishing: the person posts it themselves in the platform's own app. */}
                    <Button label="Share" onPress={() => void attempt(async () => { await Clipboard.setStringAsync(t.text ?? p.text); await Share.share({ message: t.text ?? p.text }); })} />
                    <Button quiet label="I posted it" onPress={() => void attempt(async () => { await api(`/posts/${p.id}/targets/${t.id}/posted`, 'POST', {}); await reload(); })} />
                  </>
                )}
                {['published', 'edited', 'partial', 'scheduled_on_platform'].includes(t.status) && <Remote post={p.id} target={t} done={reload} />}
                {t.status === 'partial' && <Button label="Resume thread" onPress={() => void attempt(async () => { await api(`/posts/${p.id}/targets/${t.id}/resume`, 'POST', {}); await reload(); })} />}
                {t.status === 'failed' && <Button quiet label="Retry" onPress={() => void attempt(async () => { await api(`/posts/${p.id}/targets/${t.id}/retry`, 'POST', {}); await reload(); })} />}
              </Row>
            </Card>
          ))}
          {p.status === 'scheduled' && <Button quiet label="Cancel schedule" onPress={() => confirm('Cancel this scheduled post?', async () => { await api(`/posts/${p.id}/cancel`, 'POST', {}); await reload(); })} />}
        </Card>
      ))}
    </Screen>
  );
}

const WHEN = [['Now', 0], ['In 1 hour', 1], ['Tomorrow', 24]] as const;

export function Compose({ done }: { done: () => void }) {
  const accounts = useData<Account[]>('/accounts');
  const quotas = useData<Quota[]>('/quotas');
  const [parts, setParts] = useState<Part[]>([{ text: '', mediaIds: [] }]);
  const [alt, setAlt] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [delay, setDelay] = useState<number>(0);
  const [checks, setChecks] = useState<Check[]>([]);
  const [busy, setBusy] = useState(false);
  const restored = useRef(false);
  const [extra, setExtra] = useState<Record<string, Extra>>({});
  const [dragging, setDragging] = useState(false);
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  // A stable id per part, so a moved part keeps its own box and keyboard focus.
  while (keys.current.length < parts.length) keys.current.push(nextKey.current++);
  keys.current.length = parts.length;

  useEffect(() => {
    void loadDraft().then(d => {
      if (d) { setParts(d.parts); setAlt(d.alt); setPicked(d.picked); setMedia(d.media); }
      restored.current = true;
    });
  }, []);
  useEffect(() => {
    if (restored.current) void saveDraft({ parts, alt, picked, media });
  }, [parts, alt, picked, media]);

  const body = () => ({
    ...(parts.length > 1 ? { segments: parts } : { text: parts[0]!.text, mediaIds: parts[0]!.mediaIds }),
    altText: Object.fromEntries(Object.entries(alt).filter(([, v]) => v.trim())),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    targets: picked.map(accountId => {
      const { contentType, firstComment, poll, platformHold } = extra[accountId] ?? {};
      return { accountId, overrides: {}, contentType, firstComment: firstComment || undefined, scheduleMode: platformHold ? 'platform' : undefined, poll: poll && { options: poll, durationMinutes: 1440 } };
    }),
  });
  // The server knows each platform's limits; ask it while the person types.
  useEffect(() => {
    if (!picked.length) return setChecks([]);
    const timer = setTimeout(() => void api<Check[]>('/posts/validate', 'POST', body()).then(setChecks, () => {}), 500);
    return () => clearTimeout(timer);
  }, [parts, alt, picked, extra]);

  const edit = (i: number, change: Partial<Part>) => setParts(list => list.map((p, n) => (n === i ? { ...p, ...change } : p)));
  const move = (i: number, to: number) => setParts(list => {
    if (to < 0 || to >= list.length) return list;
    const next = [...list];
    next.splice(to, 0, ...next.splice(i, 1));
    keys.current.splice(to, 0, ...keys.current.splice(i, 1));
    return next;
  });
  const upload = async (i: number, result: ImagePicker.ImagePickerResult) => {
    if (result.canceled) return;
    setBusy(true);
    await attempt(async () => {
      for (const asset of result.assets) {
        const form = new FormData();
        form.append('file', { uri: asset.uri, name: asset.fileName ?? 'upload', type: asset.mimeType ?? 'image/jpeg' } as unknown as Blob);
        const m = await api<Media>('/media', 'POST', form);
        setMedia(list => [...list, m]);
        setParts(list => list.map((p, n) => (n === i ? { ...p, mediaIds: [...p.mediaIds, m.id] } : p)));
      }
    });
    setBusy(false);
  };
  const library = async (i: number) => upload(i, await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true }));
  const camera = async (i: number) => {
    if ((await ImagePicker.requestCameraPermissionsAsync()).granted) await upload(i, await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'] }));
  };
  const submit = async (publish: boolean) => {
    setBusy(true);
    await attempt(async () => {
      const post = await api<Post>('/posts', 'POST', body());
      await saveDraft(null);
      if (publish) {
        const out = await api<{ approvalRequired?: string }>(`/posts/${post.id}/publish`, 'POST', delay ? { at: new Date(Date.now() + delay * 3600_000).toISOString() } : {});
        if (out.approvalRequired) Alert.alert('Sent for approval', out.approvalRequired);
      }
      restored.current = false;
      done();
    });
    setBusy(false);
  };

  const split = checks.find(c => c.suggestedSegments);
  const full = (quotas.data ?? []).filter(q => picked.includes(q.accountId) && q.used >= q.limit * 0.9);
  const invalid = checks.some(c => c.errors.length);

  return (
    <Screen scroll={!dragging}>
      {accounts.error && <T bad>{accounts.error}</T>}
      {accounts.data && !accounts.data.length && <T muted>Connect an account on the website first.</T>}
      {full.map(q => <T key={q.accountId} bad>{q.accountName}: {q.used} of {q.limit} posts used today. Resets {when(q.resetsAt)}.</T>)}
      <Row>{accounts.data?.map(a => (
        <Button key={a.id} quiet={!picked.includes(a.id)} label={a.displayName} onPress={() => setPicked(p => (p.includes(a.id) ? p.filter(x => x !== a.id) : [...p, a.id]))} />
      ))}</Row>
      {checks.map(c => {
        const name = accounts.data?.find(a => a.id === c.accountId)?.displayName;
        return (
          <Card key={c.accountId}>
            <T>{name}: {c.contentType === 'thread' ? `thread of ${c.segments.length}` : 'single post'}</T>
            {c.errors.map(e => <T key={e} bad>{e}</T>)}
            {c.warnings.map(w => <T key={w} muted>{w}</T>)}
            {accounts.data?.filter(a => a.id === c.accountId).map(a => <Extras key={a.id} account={a} value={extra[a.id] ?? {}} onChange={v => setExtra(x => ({ ...x, [a.id]: v }))} />)}
          </Card>
        );
      })}
      {split && <Button quiet label={`Auto-split into ${split.suggestedSegments!.length} parts`} onPress={() => setParts(split.suggestedSegments!.map((text, i) => ({ text, mediaIds: i === 0 ? parts.flatMap(p => p.mediaIds) : [] })))} />}

      <Reorder keys={keys.current.slice()} onMove={move} onDragging={setDragging} render={(i, handle) => {
        const p = parts[i]!;
        return (
        <Card>
          {parts.length > 1 && (
            <Row>
              {handle}
              <T>Part {i + 1}</T>
              <Button quiet label="Up" disabled={i === 0} onPress={() => move(i, i - 1)} />
              <Button quiet label="Down" disabled={i === parts.length - 1} onPress={() => move(i, i + 1)} />
              <Button quiet label="Remove" onPress={() => { keys.current.splice(i, 1); setParts(l => l.filter((_, n) => n !== i)); }} />
            </Row>
          )}
          <Input multiline placeholder={i ? 'Next part' : 'What do you want to say?'} accessibilityLabel={`Text of part ${i + 1}`} value={p.text} onChangeText={text => edit(i, { text })} />
          <Row>
            <Button quiet label="Photo library" disabled={busy} onPress={() => void library(i)} />
            <Button quiet label="Camera" disabled={busy} onPress={() => void camera(i)} />
          </Row>
          {p.mediaIds.map(id => {
            const m = media.find(x => x.id === id);
            if (!m) return null;
            return (
              <Card key={id}>
                {m.thumbUrl ? <Image source={{ uri: m.thumbUrl }} accessibilityLabel={alt[id] || m.filename} style={{ width: 72, height: 72, borderRadius: 8 }} /> : <T muted>{m.filename}</T>}
                <Input placeholder="Describe this for people who cannot see it" accessibilityLabel={`Alt text for ${m.filename}`} value={alt[id] ?? ''} onChangeText={v => setAlt(a => ({ ...a, [id]: v }))} />
                {!alt[id]?.trim() && <T muted>Alt text is missing.</T>}
                <Button quiet label="Remove media" onPress={() => edit(i, { mediaIds: p.mediaIds.filter(x => x !== id) })} />
              </Card>
            );
          })}
        </Card>
        );
      }} />
      <Button quiet label="Add to thread" onPress={() => setParts(l => [...l, { text: '', mediaIds: [] }])} />
      <Row>{WHEN.map(([label, hours]) => <Button key={label} quiet={delay !== hours} label={label} onPress={() => setDelay(hours)} />)}</Row>
      <Button label={delay ? 'Schedule' : 'Post now'} disabled={busy || !picked.length || invalid} onPress={() => void submit(true)} />
      <Button quiet label="Save draft" disabled={busy || !picked.length} onPress={() => void submit(false)} />
    </Screen>
  );
}

/** Connected accounts with their pre-flight checklist. */
export function AccountChecks() {
  const { data, error, reload } = useData<Account[]>('/accounts');
  return (
    <>
      <T title>Accounts</T>
      {error && <T bad>{error}</T>}
      {data?.map(a => (
        <Card key={a.id}>
          <T>{a.displayName}: {a.preflight ? (a.preflight.ok ? 'ready to post' : 'needs attention') : 'not checked'}</T>
          {a.preflight?.checks.filter(c => !c.ok).map(c => <T key={c.id} bad>{c.label}. {c.fix}</T>)}
          <Button quiet label="Check again" onPress={() => void attempt(async () => { await api(`/connections/${a.id}/preflight`, 'POST', {}); await reload(); })} />
        </Card>
      ))}
    </>
  );
}

interface Approval { id: string; requestedBy: string; requestedByType: string; post: Post | null; reply: { body: string } | null }

export function Approvals() {
  const { data, error, loading, reload } = useData<Approval[]>('/approvals');
  const decide = (id: string, approve: boolean) => void attempt(async () => { await api(`/approvals/${id}`, 'POST', { approve }); await reload(); });
  return (
    <Screen loading={loading} reload={reload}>
      {error && <T bad>{error}</T>}
      {data && !data.length && <T muted>Nothing is waiting for you.</T>}
      {data?.map(a => (
        <Card key={a.id}>
          <T muted>{a.requestedByType === 'user' ? 'A teammate' : a.requestedBy}</T>
          <T>{a.post?.text ?? a.reply?.body ?? ''}</T>
          {a.post && <T muted>{a.post.targets.map(t => t.accountName).join(', ')}</T>}
          <Row><Button label="Approve" onPress={() => decide(a.id, true)} /><Button quiet label="Reject" onPress={() => decide(a.id, false)} /></Row>
        </Card>
      ))}
    </Screen>
  );
}

export function Inbox() {
  const { data, error, loading, reload } = useData<{ items: { id: string; lastAuthor: string; lastBody: string; accountName: string }[] }>('/inbox?status=open');
  const [open, setOpen] = useState<string>();
  const [reply, setReply] = useState('');
  return (
    <Screen loading={loading} reload={reload}>
      {error && <T bad>{error}</T>}
      {data && !data.items.length && <T muted>No open conversations.</T>}
      {data?.items.map(t => (
        <Card key={t.id}>
          <T>{t.lastAuthor}: {t.lastBody}</T>
          <T muted>{t.accountName}</T>
          {open === t.id ? (
            <>
              <Input multiline value={reply} onChangeText={setReply} placeholder="Your reply" />
              <Button label="Send" disabled={!reply.trim()} onPress={() => void attempt(async () => { await api(`/inbox/${t.id}/reply`, 'POST', { body: reply }); setOpen(undefined); setReply(''); await reload(); })} />
            </>
          ) : <Button quiet label="Reply" onPress={() => { setOpen(t.id); setReply(''); }} />}
        </Card>
      ))}
    </Screen>
  );
}

export function Stats() {
  const { data, error, loading, reload } = useData<{ byPlatform: { key: string; posts: number; engagement: number | null }[] }>('/analytics?days=30');
  return (
    <Screen loading={loading} reload={reload}>
      <T title>Last 30 days</T>
      {error && <T bad>{error}</T>}
      {data && !data.byPlatform.length && <T muted>No published posts yet.</T>}
      {data?.byPlatform.map(g => (
        <Card key={g.key}>
          <T>{g.key}</T>
          <T muted>{g.posts} posts, engagement {g.engagement ?? 'not available'}</T>
        </Card>
      ))}
    </Screen>
  );
}

export function Agents() {
  const { data, error, loading, reload } = useData<{ grants: { id: string; clientName: string; autonomy: string; status: string }[] }>('/agents');
  const act = (fn: () => Promise<unknown>) => async () => { await fn(); await reload(); };
  return (
    <Screen loading={loading} reload={reload}>
      {error && <T bad>{error}</T>}
      {data && !data.grants.length && <T muted>No agents or keys have access.</T>}
      {data?.grants.map(g => (
        <Card key={g.id}>
          <T>{g.clientName}</T>
          <T muted>{words(g.autonomy)}, {g.status}</T>
          {g.status !== 'revoked' && (
            <Row>
              <Button quiet label={g.status === 'paused' ? 'Resume' : 'Pause'} onPress={() => void attempt(act(() => api(`/agents/${g.id}`, 'PATCH', { status: g.status === 'paused' ? 'active' : 'paused' })))} />
              <Button quiet label="Revoke" onPress={() => confirm(`Revoke ${g.clientName}?`, act(() => api(`/agents/${g.id}`, 'DELETE')))} />
            </Row>
          )}
        </Card>
      ))}
      <Button label="Kill switch: revoke all" onPress={() => confirm('Revoke every agent and API key now?', act(() => api('/agents/kill-switch', 'POST', {})))} />
    </Screen>
  );
}

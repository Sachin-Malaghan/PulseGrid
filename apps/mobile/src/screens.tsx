import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Alert, Image, Share } from 'react-native';
import { api, useData } from './api';
import { Button, Card, Input, Row, Screen, T } from './ui';

interface Target { id: string; platform: string; accountName: string; status: string; text: string | null; lastError: string | null }
interface Post { id: string; text: string; status: string; scheduledAt: string | null; targets: Target[] }
interface Account { id: string; platform: string; displayName: string }
interface Media { id: string; thumbUrl: string | null; filename: string }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');
const words = (s: string) => s.replace(/_/g, ' ');
/** Run an action and show why it failed. */
const attempt = (fn: () => Promise<unknown>) => fn().catch((e: Error) => Alert.alert('Could not do that', e.message));
const confirm = (title: string, fn: () => Promise<unknown>) =>
  Alert.alert(title, undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Yes', style: 'destructive', onPress: () => void attempt(fn) }]);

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
              {t.lastError && <T bad>{t.lastError}</T>}
              <Row>
                {t.status === 'action_required' && (
                  <>
                    {/* Assisted publishing: the person posts it themselves in the platform's own app. */}
                    <Button label="Share" onPress={() => void attempt(async () => { await Clipboard.setStringAsync(t.text ?? p.text); await Share.share({ message: t.text ?? p.text }); })} />
                    <Button quiet label="I posted it" onPress={() => void attempt(async () => { await api(`/posts/${p.id}/targets/${t.id}/posted`, 'POST', {}); await reload(); })} />
                  </>
                )}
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
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [delay, setDelay] = useState<number>(0);
  const [busy, setBusy] = useState(false);

  const upload = async (result: ImagePicker.ImagePickerResult) => {
    if (result.canceled) return;
    setBusy(true);
    await attempt(async () => {
      for (const asset of result.assets) {
        const form = new FormData();
        form.append('file', { uri: asset.uri, name: asset.fileName ?? 'upload', type: asset.mimeType ?? 'image/jpeg' } as unknown as Blob);
        const m = await api<Media>('/media', 'POST', form);
        setMedia(list => [...list, m]);
      }
    });
    setBusy(false);
  };
  const library = async () => upload(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true }));
  const camera = async () => {
    if ((await ImagePicker.requestCameraPermissionsAsync()).granted) await upload(await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'] }));
  };
  const submit = async (publish: boolean) => {
    setBusy(true);
    await attempt(async () => {
      const post = await api<Post>('/posts', 'POST', {
        text, mediaIds: media.map(m => m.id), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        targets: picked.map(accountId => ({ accountId, overrides: {} })),
      });
      if (publish) {
        const out = await api<{ approvalRequired?: string }>(`/posts/${post.id}/publish`, 'POST', delay ? { at: new Date(Date.now() + delay * 3600_000).toISOString() } : {});
        if (out.approvalRequired) Alert.alert('Sent for approval', out.approvalRequired);
      }
      done();
    });
    setBusy(false);
  };

  return (
    <Screen>
      {accounts.error && <T bad>{accounts.error}</T>}
      {accounts.data && !accounts.data.length && <T muted>Connect an account on the website first.</T>}
      <Row>{accounts.data?.map(a => (
        <Button key={a.id} quiet={!picked.includes(a.id)} label={a.displayName} onPress={() => setPicked(p => (p.includes(a.id) ? p.filter(x => x !== a.id) : [...p, a.id]))} />
      ))}</Row>
      <Input multiline placeholder="What do you want to say?" value={text} onChangeText={setText} />
      <Row>
        <Button quiet label="Photo library" disabled={busy} onPress={() => void library()} />
        <Button quiet label="Camera" disabled={busy} onPress={() => void camera()} />
      </Row>
      <Row>{media.map(m => (m.thumbUrl ? <Image key={m.id} source={{ uri: m.thumbUrl }} style={{ width: 72, height: 72, borderRadius: 8 }} /> : <T key={m.id} muted>{m.filename}</T>))}</Row>
      <Row>{WHEN.map(([label, hours]) => <Button key={label} quiet={delay !== hours} label={label} onPress={() => setDelay(hours)} />)}</Row>
      <Button label={delay ? 'Schedule' : 'Post now'} disabled={busy || !picked.length} onPress={() => void submit(true)} />
      <Button quiet label="Save draft" disabled={busy || !picked.length} onPress={() => void submit(false)} />
    </Screen>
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

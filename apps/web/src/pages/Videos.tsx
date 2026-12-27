// Videos PulseGrid researches, writes, draws and speaks itself: one at a time, or several every day.
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PLATFORMS, VIDEO_FORMATS, VIDEO_GENRES, VIDEO_LANGUAGES, VIDEO_TONES, VIDEO_VOICES, type Account, type PlatformId, type VideoGenre, type VideoSeriesInput, type VideoStatus } from '@pulsegrid/shared';
import { api, plural, useAction, useData, when } from '../api.ts';
import { Avatar, Empty, ErrorText, Loading, Page, platformColor, platformName } from '../ui.tsx';
import { useConnect, type Network } from '../connect.tsx';
import { sure, toast } from '../feedback.tsx';

interface Video {
  id: string; seriesId: string | null; status: VideoStatus; progress: number; title: string; url: string | null; mediaId: string | null; postId: string | null;
  publishAt: string | null; note: string | null; error: string | null; createdAt: string; sources: { title: string; url: string }[]; script: string[];
}
type Series = VideoSeriesInput & { id: string; enabled: boolean };
interface VideoSetup { hasKey: boolean; ownKey: boolean; localVoice: boolean }

const DOING: Record<VideoStatus, string> = {
  queued: 'Waiting its turn', researching: 'Researching the topic', writing: 'Writing the script', checking: 'Checking the facts', drawing: 'Drawing the scenes',
  speaking: 'Recording the voice', filming: 'Putting the video together', ready: 'Ready', failed: 'Stopped',
};
const clean = (e?: string) => e?.replace(/^\w+: /, '');

export function Videos() {
  const setup = useData<VideoSetup>('/videos/setup');
  const videos = useData<Video[]>('/videos');
  const series = useData<Series[]>('/video-series');
  const [params] = useSearchParams();
  const working = videos.data?.some(v => v.status !== 'ready' && v.status !== 'failed');
  const { reload } = videos;
  useEffect(() => { sessionStorage.removeItem('connect-from'); }, []);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [working, reload]);
  return (
    <Page title="Auto Videos" actions={<Link to="/">See the calendar</Link>}>
      <p className="hint">Choose a genre and how many videos you want. PulseGrid makes them, puts them on your calendar and posts them to your accounts.</p>
      {params.get('error') && <p className="error" role="alert">{params.get('error')}</p>}
      {params.get('connected') && <p className="notice good" role="status">Connected. Carry on below.</p>}
      <ErrorText error={setup.error ?? series.error} />
      {setup.loading && <Loading />}
      {setup.data && !setup.data.hasKey && <Key setup={setup.data} done={setup.reload} />}
      {setup.data && <Plan ready={setup.data.hasKey} done={() => { series.reload(); reload(); }} />}
      <Running series={series} done={reload} />
      <Made hindi={!!setup.data?.hasKey} videos={videos} canTry={!!setup.data && (setup.data.hasKey || setup.data.localVoice)} />
      {setup.data?.hasKey && <><details className="panel"><summary>Make one video about something specific</summary><One done={reload} /></details><Key setup={setup.data} done={setup.reload} /></>}
    </Page>
  );
}

const WANTED: PlatformId[] = ['youtube', 'instagram', 'facebook'];
const TIMES = ['09:00', '13:00', '18:00', '21:00'];
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const Step = ({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) => (
  <section className="card"><div className="row"><i className={`step ${done ? 'done' : ''}`}>{done ? '✓' : n}</i><h2>{title}</h2></div>{children}</section>
);

/** Accounts, genre, how many, and start. */
function Plan({ ready, done }: { ready: boolean; done: () => void }) {
  const navigate = useNavigate();
  const accounts = useData<Account[]>('/accounts');
  const platforms = useData<Network[]>('/platforms');
  const link = useConnect(accounts.reload, '/videos');
  const { busy, error, run } = useAction();
  const [off, setOff] = useState<string[]>([]);
  const [genre, setGenre] = useState<VideoGenre>();
  const [theme, setTheme] = useState('');
  const [total, setTotal] = useState(9);
  const [forever, setForever] = useState(false);
  const [times, setTimes] = useState(TIMES.slice(0, 3));
  const [start, setStart] = useState(() => isoDay(new Date()));
  const able = accounts.data?.filter(a => PLATFORMS[a.platform as PlatformId]?.media.maxVideos && a.status !== 'needs_reauth') ?? [];
  const expired = (id: string) => accounts.data?.some(a => a.platform === id && a.status === 'needs_reauth');
  const chosen = able.filter(a => !off.includes(a.id));
  const missing = platforms.data?.filter(p => WANTED.includes(p.id) && !able.some(a => a.platform === p.id)) ?? [];
  const themed = !!genre && (genre !== 'custom' || theme.trim().length >= 3);
  const countOk = forever || (total >= 1 && total <= 120);
  const different = new Set(times).size === times.length;
  const days = Math.ceil(total / times.length);
  const block = !ready ? 'Add the Google AI key above first.' : !chosen.length ? 'Connect and choose at least one account.' : !themed ? 'Choose a genre.' : !countOk ? 'Choose between 1 and 120 videos.' : !different ? 'Use a different time for each video.' : undefined;
  const begin = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (block) return;
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api('/video-series', 'POST', {
        name: genre === 'custom' ? theme.trim().slice(0, 60) : VIDEO_GENRES[genre!].name, genre, theme, ...styleOf(f), times, startDate: start, ...(forever ? {} : { total }),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, accountIds: chosen.map(a => a.id), mode: f.get('mode'),
      });
      done(); toast('Your videos are on the calendar.'); navigate('/');
    });
  };
  return (
    <>{link.dialog}<form className="setup" onSubmit={begin}>
      <Step n={1} done={!!chosen.length} title="Where to post">
        <ErrorText error={link.error ?? accounts.error} />
        {accounts.loading && <Loading rows={1} />}
        <div className="row">
          {able.map(a => {
            const on = !off.includes(a.id);
            return <label key={a.id} className={`pick ${on ? 'on' : ''}`} style={{ '--c': platformColor(a.platform) } as CSSProperties}><input type="checkbox" checked={on} onChange={() => setOff(o => (on ? [...o, a.id] : o.filter(x => x !== a.id)))} /><Avatar id={a.platform} />{a.displayName}</label>;
          })}
          {missing.map(p => <button key={p.id} type="button" className="secondary" disabled={link.busy || !p.available} title={p.available ? undefined : 'Not set up on this site yet'} onClick={() => link.connect(p)}>{expired(p.id) ? 'Reconnect' : 'Connect'} {p.name}</button>)}
        </div>
        {missing.some(p => !p.available) && <p className="hint">A grey button means this site has no approved app for that network yet. <Link to="/setup">See how to set it up</Link></p>}
      </Step>
      <Step n={2} done={themed} title="Choose a genre">
        <div className="genres" role="radiogroup" aria-label="Genre">
          {(Object.keys(VIDEO_GENRES) as VideoGenre[]).map(g => <label key={g} className={genre === g ? 'on' : ''}><input type="radio" name="genre" checked={genre === g} onChange={() => setGenre(g)} /><i aria-hidden="true">{VIDEO_GENRES[g].icon}</i>{VIDEO_GENRES[g].name}</label>)}
        </div>
        {genre && <label>{genre === 'custom' ? 'Describe your theme' : 'Anything to focus on or avoid? (optional)'}<textarea rows={2} maxLength={2000} value={theme} onChange={e => setTheme(e.target.value)} placeholder={genre === 'custom' ? 'Facts about trains and railways for curious students' : VIDEO_GENRES[genre].theme} /></label>}
      </Step>
      <Step n={3} done={countOk && different} title="How many, and when">
        <div className="setup-form">
          <label>Number of videos<input type="number" min={1} max={120} value={forever ? '' : total || ''} disabled={forever} required={!forever} onChange={e => setTotal(Number(e.target.value))} /></label>
          <label>Videos a day<select value={times.length} onChange={e => setTimes(t => TIMES.slice(0, Number(e.target.value)).map((x, i) => t[i] ?? x))}>{[1, 2, 3, 4].map(n => <option key={n}>{n}</option>)}</select></label>
          <label>Start on<input type="date" required min={isoDay(new Date())} value={start} onChange={e => setStart(e.target.value)} /></label>
          {times.map((t, i) => <label key={i}>Time {i + 1}<input type="time" required value={t} onChange={e => setTimes(all => all.map((x, k) => (k === i ? e.target.value : x)))} /></label>)}
        </div>
        <label className="check"><input type="checkbox" checked={forever} onChange={e => setForever(e.target.checked)} />Keep going until I stop it</label>
      </Step>
      <Step n={4} done={false} title="How they should sound, and start">
        <div className="setup-form">
          <Style />
          <label>When a video is ready<select name="mode" defaultValue="review"><option value="review">Ask me first, in Approvals</option><option value="publish">Post it at its time without asking</option></select></label>
        </div>
        <p className="notice" role="status">{forever ? `${plural(times.length, 'video')} every day` : `${plural(total || 0, 'video')} over ${plural(days || 0, 'day')}`} to {plural(chosen.length, 'account')}, starting {new Date(`${start}T00:00`).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}. Each one is made up to 20 hours before its time.</p>
        <p className="hint">Facts are checked, but AI can still be wrong. Watch the first few before you let it post by itself. A video without web sources always asks you first.</p>
        <ErrorText error={clean(error)} />
        <div className="row"><button disabled={busy || !!block}>{busy ? 'Adding…' : 'Add them to my calendar'}</button>{block && <small>{block}</small>}</div>
      </Step>
    </form></>
  );
}

function Running({ series, done }: { series: ReturnType<typeof useData<Series[]>>; done: () => void }) {
  const accounts = useData<Account[]>('/accounts');
  const { busy, error, run } = useAction();
  const nameOf = (id: string) => { const a = accounts.data?.find(x => x.id === id); return a && `${a.displayName} (${platformName(a.platform)})`; };
  const change = (fn: () => Promise<unknown>) => run(async () => { await fn(); series.reload(); done(); });
  if (!series.data?.length) return null;
  return (
    <section className="panel">
      <h2>Your video plans</h2>
      <ErrorText error={clean(error)} />
      <ul className="list">
        {series.data.map(s => (
          <li key={s.id}>
            <div className="row"><strong>{VIDEO_GENRES[s.genre]?.icon} {s.name}</strong>{!s.enabled && <span className="chip">stopped</span>}<span className="chip">{s.mode === 'publish' ? 'posts by itself' : 'you approve each one'}</span>
              <span className="push row">
                <button className="link" disabled={busy} aria-label={`${s.enabled ? 'Stop' : 'Start'} ${s.name}`} onClick={async () => (!s.enabled || await sure(`Stop ${s.name}?`, 'Stop', 'Videos it has not finished are dropped. Finished ones stay.')) && change(() => api(`/video-series/${s.id}`, 'PUT', { enabled: !s.enabled }))}>{s.enabled ? 'Stop' : 'Start'}</button>
                <button className="link" disabled={busy} aria-label={`Delete ${s.name}`} onClick={async () => await sure(`Delete ${s.name}?`, 'Delete', 'Finished videos and their posts stay.') && change(() => api(`/video-series/${s.id}`, 'DELETE'))}>Delete</button>
              </span></div>
            {s.theme && <p>{s.theme}</p>}
            <small>{s.total ? plural(s.total, 'video') : 'Until you stop it'} · {s.times.join(', ')} · {s.accountIds.map(nameOf).filter(Boolean).join(', ') || 'no account connected any more'}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Key({ setup, done }: { setup: VideoSetup; done: () => void }) {
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    void run(async () => { await api('/tools/gemini', 'PUT', { apiKey: new FormData(form).get('apiKey') }); form.reset(); setOpen(false); done(); toast('Key saved. You can make videos now.'); });
  };
  if (setup.hasKey && !setup.ownKey && !open) return <p className="hint">Videos are included here. Want to make more each day? <button className="link" onClick={() => setOpen(true)}>Use your own free Google AI key</button></p>;
  if (setup.hasKey && !open) return (
    <p className="hint row">Google AI is connected.
      <button className="link" onClick={() => setOpen(true)}>Change the key</button>
      <button className="link" disabled={busy} onClick={async () => await sure('Remove the Google AI key?', 'Remove', 'Videos that are not finished will stop until you add a key again.') && run(async () => { await api('/tools/gemini', 'DELETE'); done(); })}>Remove it</button>
    </p>
  );
  return (
    <section className="panel">
      <h2>Add your free Google AI key</h2>
      <p>PulseGrid uses it to research, write, draw and speak your videos. The free plan is enough to start and needs no card.</p>
      <ol>
        <li><a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Open Google AI Studio</a> and sign in.</li>
        <li>Press <b>Create API key</b> and copy it.</li>
        <li>Paste it here. We store it encrypted and never show it again.</li>
      </ol>
      <form onSubmit={save} className="row">
        <label>Google AI key<input name="apiKey" type="password" required minLength={10} maxLength={500} autoComplete="off" /></label>
        <button disabled={busy}>{busy ? 'Checking…' : 'Save the key'}</button>
        {open && <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>}
      </form>
      <ErrorText error={clean(error)} />
      <p className="hint">On the free plan Google limits how much you can make each day and may use what is sent to improve its products. If the day’s allowance runs out, your videos wait and continue later.</p>
    </section>
  );
}

const Style = () => (
  <>
    <label>Language<select name="language" defaultValue="hinglish">{Object.entries(VIDEO_LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <label>Kind of story<select name="format" defaultValue="auto"><option value="auto">Choose the best fit</option>{Object.entries(VIDEO_FORMATS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></label>
    <label>Voice<select name="voice" defaultValue="Puck">{Object.entries(VIDEO_VOICES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <label>How it sounds<select name="tone" defaultValue="curious">{Object.entries(VIDEO_TONES).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></label>
    <label>Background music<select name="music" defaultValue=""><option value="">None</option><option value="on">Soft</option></select></label>
    <label>Length<select name="seconds" defaultValue="60">{[30, 45, 60, 90, 120].map(s => <option key={s} value={s}>About {s} seconds</option>)}</select></label>
    <label>Your name on the video (optional)<input name="handle" maxLength={40} placeholder="@yourname" /></label>
  </>
);
const styleOf = (f: FormData) => ({ language: f.get('language'), format: f.get('format'), voice: f.get('voice'), tone: f.get('tone'), music: f.get('music') === 'on', seconds: Number(f.get('seconds')), handle: f.get('handle') ?? '' });

function One({ done }: { done: () => void }) {
  const { busy, error, run } = useAction();
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { await api('/videos', 'POST', { topic: f.get('topic'), ...styleOf(f) }); (form.elements.namedItem('topic') as HTMLTextAreaElement).value = ''; done(); toast('Started. You can leave this page.'); });
  };
  return (
      <form onSubmit={add}>
        <div className="setup-form">
          <label className="wide">What is it about?<textarea name="topic" rows={2} required minLength={3} maxLength={400} placeholder="How a jet engine works, starting from a simple pipe" /></label>
          <Style />
        </div>
        <ErrorText error={clean(error)} />
        <button disabled={busy}>Make the video</button>
      </form>
  );
}

function Made({ videos, canTry, hindi }: { videos: ReturnType<typeof useData<Video[]>>; canTry: boolean; hindi: boolean }) {
  const { busy, error, run } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); videos.reload(); });
  return (
    <section className="panel" id="made">
      <h2>Your videos</h2>
      <ErrorText error={clean(error) ?? videos.error} />
      {videos.loading && <Loading rows={2} />}
      {videos.data?.length === 0 && <Empty>No videos yet.</Empty>}
      {canTry && <button className="secondary" disabled={busy} onClick={() => act(() => api('/videos/example', 'POST'))}>{hindi ? 'Make the example in Hindi' : 'Make the example video'}</button>}
      <ul className="video-list">
        {videos.data?.map(v => (
          <li key={v.id}>
            {v.url ? <video src={v.url} controls preload="metadata" playsInline aria-label={v.title} />
              : <div className={`video-wait ${v.status}`}><span>{DOING[v.status]}</span>{v.status !== 'failed' && <progress max={100} value={v.progress} aria-label={`Progress of ${v.title}`} />}</div>}
            <strong>{v.title}</strong>
            {v.publishAt && <small>For {when(v.publishAt)}</small>}
            {v.error && <p className={v.status === 'failed' ? 'error' : 'hint'}>{v.error}{v.status !== 'failed' && '. It will try again by itself.'}</p>}
            {v.note && <p className="hint">{v.note}</p>}
            {!!v.script.length && <details><summary>Script{!!v.sources.length && ` and ${plural(v.sources.length, 'source')}`}</summary><p>{v.script.join(' ')}</p>
              {!!v.sources.length && <ul>{v.sources.map(s => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></li>)}</ul>}</details>}
            <div className="row">
              {v.mediaId && !v.postId && <Link to={`/compose?media=${v.mediaId}`}>Write a post</Link>}
              {v.postId && <Link to={`/compose/${v.postId}`}>See the post</Link>}
              {v.status === 'failed' && <button className="link" disabled={busy} onClick={() => act(() => api(`/videos/${v.id}/retry`, 'POST'))}>Try again</button>}
              <button className="link" disabled={busy} aria-label={`Remove ${v.title}`} onClick={async () => await sure(`Remove ${v.title}?`, 'Remove', v.url ? 'It leaves this list. The file stays in Media.' : 'Work on it stops.') && act(() => api(`/videos/${v.id}`, 'DELETE'))}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

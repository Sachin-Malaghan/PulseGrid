// Guided account setup: business details once, then open and connect an account on each network.
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BUSINESS_KINDS, SETUP_GUIDES, fitText, type Account, type MediaAsset, type PlatformId, type Setup as Saved } from '@pulsegrid/shared';
import type { Me } from '../App.tsx';
import { api, plural, useAction, useData } from '../api.ts';
import { Avatar, Empty, ErrorText, Loading, Page, platformColor, platformName } from '../ui.tsx';
import { copy, toast } from '../feedback.tsx';
import { useConnect, type Network } from '../connect.tsx';

type SetupData = Saved & { logo: MediaAsset | null };
const LOGO_LIMIT = 8 * 1024 * 1024;

function CopyRow({ label, text, missing }: { label: string; text?: string; missing?: string }) {
  if (!text) return missing ? <li><small>{label}</small><span className="hint">{missing}</span></li> : null;
  return <li><small>{label}</small><span>{text}</span><button type="button" className="link" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(text)}>Copy</button></li>;
}

function Details({ data, save, busy, onDone }: { data: SetupData; save: (c: Partial<Saved>) => Promise<unknown>; busy: boolean; onDone: () => void }) {
  const [logo, setLogo] = useState(data.logo);
  const [uploading, setUploading] = useState(false);
  const pickLogo = async (file?: File) => {
    if (!file) return;
    if (file.size > LOGO_LIMIT) return toast('Choose a logo under 8 MB.', true);
    setUploading(true);
    try {
      const form = new FormData();
      form.set('folder', 'Logo');
      form.set('file', file);
      setLogo(await api<MediaAsset>('/media', 'POST', form));
    } catch (e) { toast((e as Error).message, true); } finally { setUploading(false); }
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    // Suggest networks the first time, and again if the kind of business changes before any was set up.
    const fresh = !data.chosen?.length || (f.kind !== data.kind && !data.made?.length);
    if (await save({ kind: f.kind, name: f.name, handle: f.handle, about: f.about, website: f.website, logoId: logo?.id ?? null, ...(fresh && { chosen: BUSINESS_KINDS[f.kind!]!.networks }) })) onDone();
  };
  return (
    <form onSubmit={submit}>
      <p className="hint">Fill this in once. You can copy it into every sign-up page.</p>
      <div className="setup-form">
        <label>What kind of business is it?
          <select name="kind" required defaultValue={data.kind ?? ''}><option value="" disabled>Choose…</option>{Object.entries(BUSINESS_KINDS).map(([id, k]) => <option key={id} value={id}>{k.label}</option>)}</select>
        </label>
        <label>Name<input name="name" required maxLength={100} defaultValue={data.name} placeholder="Bloom Café" /></label>
        <label>Username you would like<input name="handle" maxLength={31} defaultValue={data.handle} placeholder="bloom.cafe" autoCapitalize="none" /></label>
        <label>Website (optional)<input name="website" maxLength={200} defaultValue={data.website} placeholder="bloomcafe.com" inputMode="url" autoCapitalize="none" /></label>
        <label className="wide">Describe it in a sentence or two<textarea name="about" rows={3} maxLength={1000} defaultValue={data.about} placeholder="What you do, for whom, and where. Put the most important words first." /></label>
      </div>
      <div className="row">
        {logo && <img className="logo" src={logo.thumbUrl ?? logo.url} alt="Your logo" />}
        <label className="button secondary">{uploading ? 'Uploading…' : logo ? 'Change logo' : 'Add logo'}<input className="sr-only" type="file" accept="image/*" disabled={uploading} onChange={e => { void pickLogo(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <button className="push" disabled={busy || uploading}>{busy ? 'Saving…' : 'Save and continue'}</button>
      </div>
    </form>
  );
}

export function Setup({ me }: { me: Me }) {
  const [params] = useSearchParams();
  const saved = useData<SetupData>('/setup');
  const accounts = useData<Account[]>('/accounts');
  const platforms = useData<Network[]>('/platforms');
  const { busy, error, run } = useAction();
  const link = useConnect(accounts.reload, '/setup');
  const [editing, setEditing] = useState(false);
  const [guide, setGuide] = useState<PlatformId>();
  const [local, setLocal] = useState<Partial<SetupData>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { setLocal({}); }, [saved.data]);
  useEffect(() => { sessionStorage.removeItem('connect-from'); }, []);

  const canEdit = ['owner', 'admin', 'editor'].includes(me.role);
  const canConnect = me.role === 'owner' || me.role === 'admin';
  const data = saved.data && { ...saved.data, ...local };
  // Saves run one after another, so quick taps cannot overwrite each other.
  // Ticks show at once; the details form waits for the server, so a refused value never clears what was typed.
  const save = async (changes: Partial<Saved>) => {
    let ok = false;
    const wait = 'name' in changes;
    if (!wait) setLocal(l => ({ ...l, ...changes }));
    await run(() => {
      const next = queue.current.then(() => api<SetupData>('/setup', 'PUT', changes));
      queue.current = next.catch(() => null);
      return next.then(d => { ok = true; if (wait) setLocal(d); }, e => { setLocal({}); throw e; });
    });
    if (ok) saved.reload();
    return ok;
  };

  const networks = platforms.data?.filter(p => SETUP_GUIDES[p.id]) ?? [];
  const connected = new Set(accounts.data?.map(a => a.platform));
  const chosen = networks.filter(p => data?.chosen?.includes(p.id));
  const ready = chosen.filter(p => connected.has(p.id)).length;
  const toggle = (list: PlatformId[] = [], id: PlatformId) => list.includes(id) ? list.filter(x => x !== id) : [...list, id];
  const started = !!data?.name;

  return (
    <Page title="Set up my accounts" actions={<Link to="/connections">All connections</Link>}>
      {params.get('error') && <p className="error" role="alert">{params.get('error')}</p>}
      {params.get('connected') && <p className="notice good" role="status">Connected. {ready < chosen.length ? 'Carry on with the next one.' : <Link to="/compose">Write your first post</Link>}</p>}
      <ErrorText error={error?.replace(/^\w+: /, '') ?? link.error ?? saved.error ?? accounts.error ?? platforms.error} />
      {(saved.loading || accounts.loading || platforms.loading) && <Loading />}
      {data && accounts.data && platforms.data && (
        <div className="setup">
          <section className="card">
            <div className="row"><i className={`step ${started ? 'done' : ''}`}>{started ? '✓' : 1}</i><h2>Your business</h2>
              {started && !editing && canEdit && <button className="link push" onClick={() => setEditing(true)}>Edit</button>}</div>
            {(!started || editing) && canEdit
              ? <Details data={data} save={save} busy={busy} onDone={() => setEditing(false)} />
              : started ? <p className="row">{data.logo && <img className="logo" src={data.logo.thumbUrl ?? data.logo.url} alt="" />}<span><b>{data.name}</b>{data.handle && ` · @${data.handle}`}</span></p>
                : <Empty>Ask an owner, admin or editor to fill this in.</Empty>}
          </section>

          {started && !editing && (
            <>
              <section className="card">
                <div className="row"><i className={`step ${chosen.length ? 'done' : ''}`}>{chosen.length ? '✓' : 2}</i><h2>Where to post</h2></div>
                <p className="hint">Three or four is plenty to start. We suggested some for your kind of business.</p>
                <div className="row">
                  {networks.map(p => {
                    const on = !!data.chosen?.includes(p.id);
                    return (
                      <label key={p.id} className={`pick ${on ? 'on' : ''}`} style={{ '--c': platformColor(p.id) } as CSSProperties}>
                        <input type="checkbox" checked={on} disabled={!canEdit} onChange={() => void save({ chosen: toggle(data.chosen, p.id) })} /><Avatar id={p.id} />{p.name}
                      </label>
                    );
                  })}
                </div>
              </section>

              {!!chosen.length && (
                <section className="card">
                  <div className="row"><i className={`step ${ready === chosen.length ? 'done' : ''}`}>{ready === chosen.length ? '✓' : 3}</i><h2>Create and connect</h2><small className="push">{ready} of {chosen.length} connected</small></div>
                  <progress max={chosen.length} value={ready} aria-label="Accounts connected" />
                  <ul className="list networks">
                    {chosen.map(p => {
                      const g = SETUP_GUIDES[p.id]!;
                      const isOn = connected.has(p.id);
                      const made = !!data.made?.includes(p.id);
                      const open = guide === p.id && !isOn;
                      return (
                        <li key={p.id}>
                          <div className="row">
                            <Avatar id={p.id} size={34} />
                            <span className="grow"><strong>{p.name}</strong><small>{isOn ? 'Connected' : made ? 'Account ready. Connect it next.' : g.google === 'only' ? 'Your Google account is all you need' : 'Not connected yet'}</small></span>
                            {isOn ? <span className="ok">✓ Done</span> : (
                              <>
                                <button className="secondary" aria-expanded={open} onClick={() => setGuide(open ? undefined : p.id)}>{open ? 'Hide steps' : made ? 'Show steps' : 'I need an account'}</button>
                                {canConnect && p.available && <button className={made ? '' : 'secondary'} disabled={link.busy} aria-label={`Connect ${p.name}`} onClick={() => link.connect(p)}>{made ? 'Connect' : 'I have one: connect'}</button>}
                              </>
                            )}
                          </div>
                          {!isOn && !p.available && <p className="hint">You can create the account now. Connecting {p.name} is not switched on in PulseGrid yet.</p>}
                          {!isOn && p.available && !canConnect && <p className="hint">Ask an owner or admin to connect it.</p>}
                          {open && (
                            <div className="guide">
                              <div>
                                <ol>{g.steps.map(s => <li key={s}>{s}</li>)}</ol>
                                {g.google === 'offered' && <p className="hint">If you see “Continue with Google”, use it: there is no new password to remember.</p>}
                                {g.connect && <p className="hint"><b>To connect:</b> {g.connect}</p>}
                                <div className="row">
                                  <a className="button" href={g.url} target="_blank" rel="noreferrer">Open {platformName(p.id)}</a>
                                  {canEdit && !made && <button className="secondary" onClick={() => void save({ made: [...(data.made ?? []), p.id] })}>I have created it</button>}
                                </div>
                              </div>
                              <ul className="copies" aria-label="Your details to copy">
                                <CopyRow label="Name" text={data.name} />
                                <CopyRow label="Username" text={data.handle} missing="Add one under Your business" />
                                <CopyRow label="Description" text={data.about && fitText(data.about, g.bio)} missing="Add one under Your business" />
                                <CopyRow label="Website" text={data.website} />
                                {data.logo && <li><small>Logo</small><img className="logo" src={data.logo.thumbUrl ?? data.logo.url} alt="Your logo" /><a href={data.logo.url} download={data.logo.filename}>Download</a></li>}
                              </ul>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {ready > 0 && <p><Link className="button" to="/compose">Write a post</Link> <small>{plural(ready, 'account')} ready.</small></p>}
                </section>
              )}
              <p className="hint">Each network makes you open the account yourself, on its own page. PulseGrid never asks for those passwords.</p>
            </>
          )}
        </div>
      )}
      {link.dialog}
    </Page>
  );
}

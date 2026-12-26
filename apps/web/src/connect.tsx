// Connecting an account: a sign-in page for some networks, a short form for the others.
import { useState, type FormEvent } from 'react';
import { SETUP_GUIDES, type PlatformCapabilities } from '@pulsegrid/shared';
import { api, useAction } from './api.ts';
import { ErrorText } from './ui.tsx';
import { toast } from './feedback.tsx';

export type Network = PlatformCapabilities & { available: boolean };

/** `from` is the page to come back to after signing in at the network. */
export function useConnect(done: () => void, from = '/connections') {
  const [adding, setAdding] = useState<Network>();
  const { busy, error, run } = useAction();
  const connect = (p: Network) => {
    if (p.connect === 'oauth') void run(async () => {
      const { url } = await api<{ url: string }>(`/accounts/${p.id}/oauth`, 'POST', {});
      sessionStorage.setItem('connect-from', from);
      window.location.assign(url);
    });
    else setAdding(p);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => { await api(`/accounts/${adding!.id}`, 'POST', fields); setAdding(undefined); done(); toast('Connected.'); });
  };
  const help = adding && SETUP_GUIDES[adding.id]?.connect;
  const dialog = adding && (
    <dialog ref={d => { if (d && !d.open) d.showModal(); }} onClose={() => setAdding(undefined)}><form onSubmit={submit}>
      <h2>Connect {adding.name}</h2>
      {help && <p>{help}</p>}
      {adding.note && <p className="hint">{adding.note}</p>}
      {adding.connectFields?.map(f => <label key={f.name}>{f.label}<input name={f.name} type={f.secret ? 'password' : 'text'} placeholder={f.placeholder} required autoComplete="off" /></label>)}
      <ErrorText error={error} />
      <div className="row end"><button type="button" className="secondary" onClick={() => setAdding(undefined)}>Cancel</button><button disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button></div>
    </form></dialog>
  );
  return { connect, dialog, busy, error: adding ? undefined : error };
}

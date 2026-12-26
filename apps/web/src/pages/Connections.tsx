import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Account, PlatformCapabilities } from '@pulsegrid/shared';
import type { Me } from '../App.tsx';
import { api, useAction, useData, when } from '../api.ts';
import { Avatar, Badge, Empty, ErrorText, Loading, Page, platformColor, Platform as Chip } from '../ui.tsx';
import { sure, toast } from '../feedback.tsx';

type Platform = PlatformCapabilities & { available: boolean };

export function Connections({ me }: { me: Me }) {
  const [params] = useSearchParams();
  const accounts = useData<Account[]>('/accounts');
  const platforms = useData<Platform[]>('/platforms');
  const [adding, setAdding] = useState<Platform>();
  const { busy, error, run } = useAction();
  const missing = platforms.data?.filter(p => !p.available) ?? [];
  const manage = me.role === 'owner' || me.role === 'admin';

  const connect = (p: Platform) => {
    if (p.connect === 'oauth') void run(async () => { window.location.assign((await api<{ url: string }>(`/accounts/${p.id}/oauth`, 'POST', {})).url); });
    else setAdding(p);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => { await api(`/accounts/${adding!.id}`, 'POST', fields); setAdding(undefined); accounts.reload(); toast('Connected.'); });
  };
  return (
    <Page title="Connections">
      {params.get('error') && <p className="error" role="alert">{params.get('error')}</p>}
      {params.get('connected') && <p className="notice good" role="status">Connected. <Link to="/compose">Write a post</Link></p>}
      <ErrorText error={error ?? accounts.error} />
      {accounts.loading && <Loading />}
      {accounts.data && !accounts.data.length && <Empty>No accounts yet. Pick one below to start.</Empty>}
      <ul className="list">
        {accounts.data?.map(a => (
          <li key={a.id}>
            <div className="row">
            <Avatar id={a.platform} size={30} /><strong>{a.displayName}</strong><Badge status={a.status} />
            {manage && <button className="link" onClick={async () => await sure(`Disconnect ${a.displayName}? `, 'Disconnect', 'Its stored sign-in is deleted. Posts already published stay up.') && run(async () => { await api(`/accounts/${a.id}`, 'DELETE'); accounts.reload(); })}>Disconnect</button>}
              <button className="link" disabled={busy} onClick={() => run(async () => { await api(`/connections/${a.id}/preflight`, 'POST', {}); accounts.reload(); })}>{a.preflight ? 'Re-check' : 'Check'}</button>
            </div>
            {a.preflight && (
              <details open={!a.preflight.ok}>
                <summary className={a.preflight.ok ? 'ok' : 'error'}>{a.preflight.ok ? 'Ready to post' : 'Needs attention'} · checked {when(a.preflight.checkedAt)}</summary>
                <ul className="checks">
                  {a.preflight.checks.map(c => <li key={c.id}><span className={c.ok ? 'ok' : 'error'}>{c.ok ? '✓' : '✗'}</span> {c.label}{c.fix && <small> {c.fix}</small>}</li>)}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
      {adding && (
        <dialog ref={d => { if (d && !d.open) d.showModal(); }} onClose={() => setAdding(undefined)}><form onSubmit={submit}>
          <h2>Connect {adding.name}</h2>
          {adding.note && <p className="hint">{adding.note}</p>}
          {adding.connectFields?.map(f => <label key={f.name}>{f.label}<input name={f.name} type={f.secret ? 'password' : 'text'} placeholder={f.placeholder} required autoComplete="off" /></label>)}
          <ErrorText error={error} />
          <div className="row end"><button type="button" className="secondary" onClick={() => setAdding(undefined)}>Cancel</button><button disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button></div>
        </form></dialog>
      )}
      {manage && (
        <>
          <h2>Add an account</h2>
          {platforms.loading && <Loading />}
          <div className="grid">
            {platforms.data?.filter(p => p.available).map(p => (
              <figure key={p.id} style={{ '--c': platformColor(p.id) } as React.CSSProperties}>
                <figcaption><Avatar id={p.id} size={34} /><strong>{p.name}</strong><small>{p.note}</small></figcaption>
                <button className="secondary" disabled={busy} onClick={() => connect(p)} aria-label={`Connect ${p.name}`}>Connect</button>
              </figure>
            ))}
          </div>
          {!!missing.length && (
            <>
              <h2>Needs app keys first</h2>
              <p className="hint">These networks ask for a developer app. Add its keys to the server and they move up to the list above.</p>
              <div className="row">{missing.map(p => <Chip key={p.id} id={p.id} />)}</div>
            </>
          )}
        </>
      )}
    </Page>
  );
}

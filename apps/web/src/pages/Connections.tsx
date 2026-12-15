import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Account, PlatformCapabilities } from '@pulsegrid/shared';
import type { Me } from '../App.tsx';
import { api, useAction, useData } from '../api.ts';
import { Badge, ErrorText, Page } from '../ui.tsx';

type Platform = PlatformCapabilities & { available: boolean };

export function Connections({ me }: { me: Me }) {
  const [params] = useSearchParams();
  const accounts = useData<Account[]>('/accounts');
  const platforms = useData<Platform[]>('/platforms');
  const [adding, setAdding] = useState<Platform>();
  const { busy, error, run } = useAction();
  const manage = me.role === 'owner' || me.role === 'admin';

  const connect = (p: Platform) => {
    if (p.connect === 'oauth') void run(async () => { window.location.assign((await api<{ url: string }>(`/accounts/${p.id}/oauth`, 'POST', {})).url); });
    else setAdding(p);
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => { await api(`/accounts/${adding!.id}`, 'POST', fields); setAdding(undefined); accounts.reload(); });
  };
  return (
    <Page title="Connections">
      {params.get('error') && <p className="error" role="alert">{params.get('error')}</p>}
      {params.get('connected') && <p className="ok">Connected.</p>}
      <ErrorText error={error ?? accounts.error} />
      <ul className="list">
        {accounts.data?.map(a => (
          <li key={a.id} className="row">
            <strong>{a.displayName}</strong><span className="chip">{a.platform}</span><Badge status={a.status} />
            {manage && <button className="link" onClick={() => window.confirm(`Disconnect ${a.displayName}? Its stored tokens are deleted.`) && run(async () => { await api(`/accounts/${a.id}`, 'DELETE'); accounts.reload(); })}>Disconnect</button>}
          </li>
        ))}
      </ul>
      {adding && (
        <form className="panel" onSubmit={submit}>
          <h2>Connect {adding.name}</h2>
          {adding.connectFields?.map(f => <label key={f.name}>{f.label}<input name={f.name} type={f.secret ? 'password' : 'text'} placeholder={f.placeholder} required autoComplete="off" /></label>)}
          <div className="row"><button disabled={busy}>Connect</button><button type="button" className="link" onClick={() => setAdding(undefined)}>Cancel</button></div>
        </form>
      )}
      {manage && (
        <>
          <h2>Add an account</h2>
          <div className="grid">
            {platforms.data?.map(p => (
              <figure key={p.id}>
                <figcaption><strong>{p.name}</strong><small>{p.available ? p.note : 'Not set up on this server: app keys are missing.'}</small></figcaption>
                <button disabled={!p.available || busy} onClick={() => connect(p)}>Connect</button>
              </figure>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}

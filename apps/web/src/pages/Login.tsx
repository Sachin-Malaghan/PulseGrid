import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { startAuthentication } from '@simplewebauthn/browser';
import { api, useAction } from '../api.ts';
import { ErrorText } from '../ui.tsx';

const safe = (v: string | null) => (v && /^\/(?![/\\])/.test(v) ? v : '/');

export function Login() {
  const [params] = useSearchParams();
  const returnTo = safe(params.get('returnTo'));
  const [step, setStep] = useState<'start' | 'code' | '2fa'>(params.get('step') === '2fa' ? '2fa' : 'start');
  const [mode, setMode] = useState<'email' | 'phone' | 'password'>('email');
  const [identity, setIdentity] = useState('');
  const [code, setCode] = useState('');
  const [methods, setMethods] = useState<{ social: { id: string; label: string }[]; phone: boolean }>({ social: [], phone: false });
  const { busy, error, run } = useAction();
  useEffect(() => { void api('/auth/methods').then(setMethods); }, []);

  // A full navigation, so server-rendered consent pages work too.
  const signedIn = (r: { needsSecondFactor?: boolean }) => {
    if (r.needsSecondFactor) { setCode(''); setStep('2fa'); }
    else window.location.assign(returnTo);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (step === '2fa') return signedIn(await api('/auth/2fa', 'POST', { code }));
      if (step === 'code') return signedIn(await api(`/auth/${mode}/verify`, 'POST', mode === 'phone' ? { phone: identity, code } : { email: identity, code }));
      if (mode === 'password') return signedIn(await api('/auth/password/login', 'POST', { email: identity, password: code }));
      await api(`/auth/${mode}/start`, 'POST', mode === 'phone' ? { phone: identity } : { email: identity });
      setCode('');
      setStep('code');
    });
  };
  const passkey = () => run(async () => {
    const optionsJSON = await api('/auth/passkey/login/options', 'POST', {});
    await api('/auth/passkey/login/verify', 'POST', await startAuthentication({ optionsJSON }));
    window.location.assign(returnTo);
  });

  return (
    <div className="auth">
      <h1>PulseGrid</h1>
      <p>Write once, post everywhere.</p>
      {step === 'start' && (
        <>
          <button disabled={busy} onClick={passkey}>Sign in with a passkey</button>
          {methods.social.map(p => <a className="button secondary" key={p.id} href={`/auth/social/${p.id}/start?returnTo=${encodeURIComponent(returnTo)}`}>Continue with {p.label}</a>)}
          <hr />
        </>
      )}
      <form onSubmit={submit}>
        {step === 'start' ? (
          <>
            <label>{mode === 'phone' ? 'Phone, with country code' : 'Email'}
              <input required autoFocus type={mode === 'phone' ? 'tel' : 'email'} value={identity} onChange={e => setIdentity(e.target.value)} autoComplete={mode === 'phone' ? 'tel' : 'email'} />
            </label>
            {mode === 'password' && <label>Password<input type="password" required value={code} onChange={e => setCode(e.target.value)} autoComplete="current-password" /></label>}
            <button disabled={busy}>{mode === 'password' ? 'Sign in' : 'Send me a code'}</button>
          </>
        ) : (
          <>
            <p>{step === '2fa' ? 'Enter your authenticator or recovery code.' : `We sent a code to ${identity}.`}</p>
            <label>Code<input required autoFocus value={code} onChange={e => setCode(e.target.value)} autoComplete="one-time-code" /></label>
            <button disabled={busy}>Verify</button>
          </>
        )}
      </form>
      <ErrorText error={error} />
      {step === 'start' && (
        <p className="row">
          {mode !== 'email' && <button className="link" onClick={() => setMode('email')}>Use email code</button>}
          {mode !== 'password' && <button className="link" onClick={() => { setMode('password'); setCode(''); }}>Use password</button>}
          {mode !== 'phone' && methods.phone && <button className="link" onClick={() => setMode('phone')}>Use phone</button>}
        </p>
      )}
    </div>
  );
}

/** Magic link target. Needs a click so mail scanners that open links cannot use it up. */
export function Verify() {
  const [params] = useSearchParams();
  const { busy, error, run } = useAction();
  return (
    <div className="auth">
      <h1>Finish signing in</h1>
      <button disabled={busy} onClick={() => run(async () => {
        const r = await api('/auth/email/verify', 'POST', { token: params.get('token') });
        window.location.assign(r.needsSecondFactor ? '/login?step=2fa' : '/');
      })}>Sign in</button>
      <ErrorText error={error} />
    </div>
  );
}

export function Invite() {
  const [params] = useSearchParams();
  const { error, run } = useAction();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run(async () => {
      try {
        const { workspaceId } = await api('/invites/accept', 'POST', { token: params.get('token') });
        localStorage.setItem('workspace', workspaceId);
        window.location.assign('/');
      } catch (e: any) {
        if (e.status === 401) window.location.assign(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        else throw e;
      }
    });
  }, []);
  return <div className="auth"><h1>Joining workspace…</h1><ErrorText error={error} /></div>;
}

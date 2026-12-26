import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useAction } from '../api.ts';
import { Avatar, ErrorText, useTitle } from '../ui.tsx';

// What the product does, shown as example activity rather than as testimonials.
const CARDS = [
  ['instagram', 'Scheduled', 'The new menu photo goes out at 9:00 tomorrow.'],
  ['linkedin', 'Results', 'See which day and hour your posts do best.'],
  ['youtube', 'Approval', 'Your assistant drafted a video post. You decide if it goes out.'],
  ['mastodon', 'Inbox', 'Answer new comments without opening each app.'],
  ['bluesky', 'Threads', 'Long text is split into parts that fit each network.'],
  ['discord', 'Automation', 'When a post gets 50 likes, share it with the team channel.'],
  ['wordpress', 'Feeds', 'A new blog article becomes a draft by itself.'],
  ['telegram', 'Sets', 'Pick all your launch channels in one click.'],
];
const safe = (v: string | null) => (v && /^\/(?![/\\])/.test(v) ? v : '/');

const GoogleMark = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
    <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
    <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.7H.96v2.33A9 9 0 0 0 9 18z" />
    <path fill="#FBBC05" d="M3.96 10.71a5.4 5.4 0 0 1 0-3.42V4.96H.96a9 9 0 0 0 0 8.08z" />
    <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A8.65 8.65 0 0 0 9 0 9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58z" />
  </svg>
);

export function Login() {
  useTitle('Sign in');
  const [params] = useSearchParams();
  const returnTo = safe(params.get('returnTo'));
  const [step, setStep] = useState<'start' | 'code' | '2fa'>(params.get('step') === '2fa' ? '2fa' : 'start');
  // Signing up and a forgotten password both prove the email address with a code.
  const [mode, setMode] = useState<'password' | 'signup' | 'forgot'>(params.get('signup') ? 'signup' : 'password');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const [google, setGoogle] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => { api<{ social: { id: string }[] }>('/auth/methods').then(m => setGoogle(m.social.some(p => p.id === 'google')), () => {}); }, []);
  const switchTo = (next: typeof mode) => { setMode(next); setCode(''); setNotice(''); };

  // A full navigation, so server-rendered consent pages work too.
  const signedIn = (r: { needsSecondFactor?: boolean }) => {
    if (r.needsSecondFactor) { setCode(''); setStep('2fa'); }
    else window.location.assign(returnTo);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (step === '2fa') return signedIn(await api('/auth/2fa', 'POST', { code }));
      if (step === 'code') return signedIn(await api('/auth/email/verify', 'POST', { email, code }));
      if (mode === 'password') return signedIn(await api('/auth/password/login', 'POST', { email, password: code }));
      await api('/auth/email/start', 'POST', { email });
      setCode('');
      setStep('code');
    });
  };
  const withGoogle = () => {
    if (google) window.location.assign(`/auth/social/google/start?returnTo=${encodeURIComponent(returnTo)}`);
    else setNotice('Google sign-in is not set up yet. Use your email below.');
  };

  return (
    <div className="split">
      <div className="auth-side" role="main">
        <div className="auth">
          <a className="brand" href="/"><img src="/icon.svg" alt="" />PulseGrid</a>
          <h1>{step === '2fa' ? 'One more step' : step === 'code' ? 'Check your email' : mode === 'signup' ? 'Sign Up' : mode === 'forgot' ? 'Forgot password' : 'Sign In'}</h1>
          {step === 'start' && mode !== 'forgot' && (
            <>
              <span className="with">Continue With</span>
              <button type="button" className="provider" onClick={withGoogle}><GoogleMark />Google</button>
              {notice && <small role="status">{notice}</small>}
              <div className="or">OR</div>
            </>
          )}
          <form onSubmit={submit}>
            {step === 'start' ? (
              <>
                {mode === 'forgot' && <p>We will email you a code to sign in. Then set a new password in Settings.</p>}
                <label>Email<input required autoFocus type="email" placeholder="Email Address" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>
                {mode === 'password' && <label>Password<input type="password" required placeholder="Password" value={code} onChange={e => setCode(e.target.value)} autoComplete="current-password" /></label>}
                <button disabled={busy}>{busy ? 'One moment…' : mode === 'password' ? 'Sign in' : 'Send me a code'}</button>
              </>
            ) : (
              <>
                <p>{step === '2fa' ? 'Enter your authenticator or recovery code.' : `We sent a code to ${email}.`}</p>
                <label>Code<input required autoFocus value={code} onChange={e => setCode(e.target.value)} autoComplete="one-time-code" /></label>
                <button disabled={busy}>Verify</button>
                <p className="switch"><button type="button" className="link" onClick={() => { setStep('start'); setCode(''); }}>Start again</button></p>
              </>
            )}
          </form>
          <ErrorText error={error} />
          {step === 'start' && (
            mode === 'password' ? (
              <>
                <p className="switch">Don't Have An Account? <button type="button" className="link" onClick={() => switchTo('signup')}>Sign Up</button></p>
                <p className="switch"><button type="button" className="link" onClick={() => switchTo('forgot')}>Forgot password</button></p>
              </>
            ) : <p className="switch">Have An Account? <button type="button" className="link" onClick={() => switchTo('password')}>Sign In</button></p>
          )}
          <p className="legal"><a href="/privacy.html">Privacy</a> · <a href="/terms.html">Terms</a></p>
        </div>
      </div>
      <aside className="showcase">
        <h2>One calendar for <em>every channel</em> you post to</h2>
        <div className="reel" aria-hidden="true">
          {[0, 1].map(col => (
            <div key={col} className="track">
              {[0, 1].flatMap(copy => CARDS.filter((_, i) => i % 2 === col).map(([p, title, text]) => (
                <div key={`${copy}-${title}`} className="sample"><span className="row"><Avatar id={p!} size={28} /><b>{title}</b></span>{text}</div>
              )))}
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

/** Magic link target. Needs a click so mail scanners that open links cannot use it up. */
export function Verify() {
  const [params] = useSearchParams();
  const { busy, error, run } = useAction();
  return (
    <div className="auth alone">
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
  return <div className="auth alone"><h1>Joining workspace…</h1><ErrorText error={error} /></div>;
}

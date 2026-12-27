import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, onStepUp, useAction, useData } from './api.ts';
import { ErrorText, Icon } from './ui.tsx';
import { Feedback } from './feedback.tsx';
import { Landing } from './pages/Landing.tsx';
import { Grow } from './pages/Grow.tsx';
import { Share } from './pages/Share.tsx';
import { Invite, Login, Verify } from './pages/Login.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Composer } from './pages/Composer.tsx';
import { Calendar } from './pages/Calendar.tsx';
import { Approvals } from './pages/Approvals.tsx';
import { Inbox } from './pages/Inbox.tsx';
import { Analytics } from './pages/Analytics.tsx';
import { Media } from './pages/Media.tsx';
import { Videos } from './pages/Videos.tsx';
import { Connections } from './pages/Connections.tsx';
import { Setup } from './pages/Setup.tsx';
import { Integrations } from './pages/Integrations.tsx';
import { Billing, Settings, Team } from './pages/Account.tsx';

export interface Me {
  user: { id: string; email: string | null; name: string | null; totpEnabled: boolean };
  workspaceId: string; role: string; workspaces: { id: string; name: string; role: string }[];
}

const NAV = [['/', 'Calendar'], ['/compose', 'Compose'], ['/videos', 'Auto Videos'], ['/dashboard', 'Dashboard'], ['/grow', 'Grow'], ['/approvals', 'Approvals'], ['/inbox', 'Inbox'], ['/analytics', 'Analytics'],
  ['/media', 'Media'], ['/connections', 'Connections'], ['/integrations', 'Automate'], ['/team', 'Team'], ['/billing', 'Billing'], ['/settings', 'Settings']] as const;

function StepUp({ me }: { me: Me }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef<(ok: boolean) => void>(() => {});
  const [value, setValue] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => onStepUp(() => new Promise(resolve => {
    done.current = resolve;
    setValue('');
    setSent(false);
    dialog.current?.showModal();
  })), []);
  const finish = (ok: boolean) => { dialog.current?.close(); done.current(ok); };
  const byTotp = me.user.totpEnabled;
  return (
    <dialog ref={dialog} onCancel={() => done.current(false)}>
      <h2>Confirm it is you</h2>
      <p>This action is sensitive.</p>
      {!byTotp && !sent && <button disabled={busy} onClick={() => run(async () => { await api('/auth/email/start', 'POST', { email: me.user.email }); setSent(true); })}>Email me a code</button>}
      {(byTotp || sent) && (
        <form onSubmit={e => { e.preventDefault(); void run(async () => { await api('/auth/step-up', 'POST', byTotp ? { code: value } : { emailCode: value }); finish(true); }); }}>
          <label>{byTotp ? 'Authenticator code' : 'Code from the email'}<input autoFocus inputMode="numeric" value={value} onChange={e => setValue(e.target.value)} /></label>
          <button disabled={busy}>Confirm</button>
        </form>
      )}
      <ErrorText error={error} />
      <button className="link" onClick={() => finish(false)}>Cancel</button>
    </dialog>
  );
}

function Shell({ me }: { me: Me }) {
  const [menu, setMenu] = useState(false);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme);
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    setTheme(next);
  };
  const { pathname } = useLocation();
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [menu]);
  useEffect(() => {
    // A browser allows about six connections per site, so a tab nobody is looking at gives its own back.
    let events: EventSource | undefined;
    const refresh = () => window.dispatchEvent(new Event('pulsegrid:event'));
    const close = () => { events?.close(); events = undefined; };
    const open = () => { if (!events) { events = new EventSource(`/api/v1/events?workspaceId=${me.workspaceId}`); events.onmessage = refresh; } };
    const seen = () => { if (document.hidden) close(); else if (!events) { open(); refresh(); } };
    if (!document.hidden) open();
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', seen);
    return () => {
      close();
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', seen);
    };
  }, [me.workspaceId]);
  const signOut = async () => {
    await api('/auth/logout', 'POST', {});
    localStorage.removeItem('workspace');
    sessionStorage.clear(); // unsaved post text must not reach the next person
    window.location.assign('/login');
  };
  return (
    <div className="shell">
      <a className="skip" href="#content">Skip to content</a>
      <header>
        <button className="menu secondary" aria-controls="nav" aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? 'Close' : 'Menu'}</button>
        <strong><img src="/icon.svg" alt="" /><span>PulseGrid</span></strong>
        <select aria-label="Workspace" value={me.workspaceId} onChange={e => { localStorage.setItem('workspace', e.target.value); window.location.assign('/'); }}>
          {me.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <button className="icon-button" onClick={flip} aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'} title="Light or dark"><Icon name="theme" /></button>
        <button className="link signout" onClick={signOut}>Sign out</button>
      </header>
      <nav id="nav" aria-label="Main" className={`rail ${menu ? 'open' : ''}`}><img src="/icon.svg" alt="PulseGrid" />{NAV.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'}><Icon name={to.slice(1) || 'calendar'} /><span>{label}</span></NavLink>)}<button className="secondary rail-out" onClick={signOut}>Sign out</button></nav>
      <main id="content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Calendar />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/grow" element={<Grow />} />
          <Route path="/compose" element={<Composer />} />
          <Route path="/compose/:id" element={<Composer />} />
          <Route path="/calendar" element={<Navigate to="/" replace />} />
          <Route path="/approvals" element={<Approvals />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/videos" element={<Videos />} />
          <Route path="/media" element={<Media />} />
          <Route path="/connections" element={<Connections me={me} />} />
          <Route path="/setup" element={<Setup me={me} />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/team" element={<Team me={me} />} />
          <Route path="/billing" element={<Billing />} />
          <Route path="/settings" element={<Settings me={me} />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
      <StepUp me={me} />
      <Feedback />
    </div>
  );
}

function SignedIn() {
  const location = useLocation();
  const { data: me, error, status, reload } = useData<Me>('/me');
  if (me) return <Shell me={me} />;
  // An outage is not a sign-out.
  if (error && (status === 0 || status! >= 500)) return <div className="auth alone"><h1>We could not load PulseGrid</h1><ErrorText error={error} /><button onClick={reload}>Try again</button></div>;
  if (error) {
    // A stale workspace choice must not lock the user out.
    if (localStorage.getItem('workspace')) {
      localStorage.removeItem('workspace');
      window.location.reload();
      return null;
    }
    // Visitors see the front page; a deep link still goes to sign-in and back.
    if (location.pathname === '/') return <Landing />;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`} />;
  }
  return <div className="splash" role="status" aria-label="Loading"><img src="/icon.svg" alt="" /></div>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/share/:token" element={<Share />} />
      <Route path="/auth/verify" element={<Verify />} />
      <Route path="/invite" element={<Invite />} />
      <Route path="*" element={<SignedIn />} />
    </Routes>
  );
}

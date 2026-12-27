import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { PLATFORMS, type PlatformId } from '@pulsegrid/shared';

export const ErrorText = ({ error }: { error?: string }) => (error ? <p className="error" role="alert">{error}</p> : null);
export const Badge = ({ status }: { status: string }) => <span className={`badge ${status}`}>{status.replaceAll('_', ' ')}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Loading = ({ rows = 3 }: { rows?: number }) => <div className="skeleton" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
export const useTitle = (title: string) => useEffect(() => { document.title = `${title} · PulseGrid`; }, [title]);
export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  useTitle(title);
  return (
    <div className="page">
      <div className="title"><h1>{title}</h1><div className="row">{actions}</div></div>
      {children}
    </div>
  );
}

// Recognisable colour and initials per platform (not their logos).
const LOOK: Record<string, [string, string]> = {
  instagram: ['#c13584', 'Ig'], facebook: ['#1877f2', 'f'], x: ['#24292f', 'X'], linkedin: ['#0a66c2', 'in'], youtube: ['#d60000', 'Yt'],
  threads: ['#3a3a3a', '@'], tiktok: ['#111111', 'Tk'], pinterest: ['#bd081c', 'P'], reddit: ['#d93a00', 'R'], bluesky: ['#0970d6', 'Bs'],
  mastodon: ['#5b4ee4', 'M'], telegram: ['#1b7fb8', 'Tg'], googlebusiness: ['#1a73e8', 'G'], tumblr: ['#36465d', 't'],
  medium: ['#191919', 'Md'], devto: ['#0a0a0a', 'DEV'], discord: ['#4752c4', 'Dc'], slack: ['#4a154b', 'Sl'], wordpress: ['#21759b', 'W'], lemmy: ['#2f7d32', 'Le'], hashnode: ['#2962ff', 'H'], vk: ['#0061c2', 'VK'], listmonk: ['#0055d4', 'Lm'], moltbook: ['#c2410c', 'Mb'], whop: ['#d9480f', 'Wh'], farcaster: ['#7c5cbf', 'Fc'], nostr: ['#6b21a8', 'N'], kick: ['#166534', 'K'], twitch: ['#7b2ff7', 'Tw'], dribbble: ['#c2185b', 'Dr'], skool: ['#1f2937', 'Sk'], mewe: ['#0e7490', 'Mw'], assisted: ['#7c3aed', 'Me'], sandbox: ['#0f766e', 'S'],
};
export const platformColor = (id: string) => LOOK[id]?.[0] ?? '#6366f1';
export const platformName = (id: string) => PLATFORMS[id as PlatformId]?.name ?? id;
export const Avatar = ({ id, size = 22 }: { id: string; size?: number }) => (
  <span className="avatar" title={platformName(id)} style={{ '--c': platformColor(id), '--s': `${size}px` } as CSSProperties}>{LOOK[id]?.[1] ?? '?'}</span>
);
export const Platform = ({ id }: { id: string }) => <span className="chip platform"><Avatar id={id} size={16} />{platformName(id)}</span>;

const ICONS: Record<string, string> = {
  dashboard: 'M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z',
  compose: 'M4 20h4L20 8l-4-4L4 16zM14 6l4 4',
  calendar: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  approvals: 'M20 6 9 17l-5-5',
  inbox: 'M4 4h16v16H4zM4 14h5l1 2h4l1-2h5',
  analytics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  grow: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  videos: 'M4 5h16v14H4zM10 9l5 3-5 3z',
  media: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  connections: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  integrations: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM19 16l1 2 2 1-2 1-1 2-1-2-2-1 2-1z',
  team: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2 20a7 7 0 0 1 14 0M17 11a3 3 0 0 0 0-6M18 14a6 6 0 0 1 4 6',
  billing: 'M3 6h18v12H3zM3 10h18M7 15h4',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1',
  theme: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
};
export const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

/** One series over time: thin bars, value shown for the hovered or focused day. */
export function Columns({ rows, unit }: { rows: { label: string; value: number }[]; unit: string }) {
  const [hover, setHover] = useState<number>();
  const max = Math.max(1, ...rows.map(r => r.value));
  const shown = rows[hover ?? rows.length - 1];
  if (!shown) return <Empty>No measurements yet.</Empty>;
  return (
    <div className="columns">
      <p className="hint"><b>{shown.value.toLocaleString()}</b> {unit} on {shown.label}</p>
      <div className="bars" onMouseLeave={() => setHover(undefined)}>
        {rows.map((r, i) => (
          <button key={r.label} className="col" aria-label={`${r.label}: ${r.value} ${unit}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)}>
            <span style={{ height: `${Math.max(3, (r.value / max) * 100)}%` }} />
          </button>
        ))}
      </div>
    </div>
  );
}

import type { ReactNode } from 'react';

export const ErrorText = ({ error }: { error?: string }) => (error ? <p className="error" role="alert">{error}</p> : null);
export const Badge = ({ status }: { status: string }) => <span className={`badge ${status}`}>{status.replaceAll('_', ' ')}</span>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Page = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => (
  <>
    <div className="title"><h1>{title}</h1><div className="row">{actions}</div></div>
    {children}
  </>
);

// Plans without listed prices and a demo request form, shown on the front page.
import { useState, type FormEvent } from 'react';

const PLANS: [string, string, string[]][] = [
  ['Creator', 'For one person building an audience.', ['One visual calendar', 'Month planner', 'Your own AI assistant', 'Feeds to drafts']],
  ['Business', 'For a business that wants posting to just happen.', ['Everything in Creator', 'Customer photo page', 'Automations', 'Analytics and inbox']],
  ['Team', 'For teams that check before they publish.', ['Everything in Business', 'Roles and approvals', 'API, webhooks and SDKs', 'Activity history']],
  ['Multi-location', 'For brands, franchises and agencies.', ['Everything in Team', 'A workspace per location', 'Locations side by side', 'Brand voice per workspace']],
];

export function Sales() {
  const [plan, setPlan] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pick = (name: string) => {
    setPlan(name);
    document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth' });
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch('/public/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error?.message ?? 'Something went wrong');
      setSent(true);
    } catch (x) { setError((x as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <>
      <section id="plans">
        <h2>Find the plan that <u>fits you</u></h2>
        <div className="plans">
          {PLANS.map(([name, text, items]) => (
            <article key={name}>
              <h3>{name}</h3>
              <p>{text}</p>
              <ul>{items.map(i => <li key={i}>{i}</li>)}</ul>
              <button type="button" className="light" onClick={() => pick(name)}>Book a demo</button>
            </article>
          ))}
        </div>
      </section>
      <section id="demo" className="demo">
        <h2>Book a demo</h2>
        {sent ? <p className="lead" role="status">Thank you. We have your request and will reply by email.</p> : (
          <form onSubmit={submit}>
            <label>Name<input name="name" required maxLength={100} autoComplete="name" /></label>
            <label>Work email<input name="email" type="email" required maxLength={200} autoComplete="email" /></label>
            <label>Business<input name="company" maxLength={150} autoComplete="organization" /></label>
            <label>Plan<select name="plan" value={plan} onChange={e => setPlan(e.target.value)}><option value="">Not sure yet</option>{PLANS.map(([n]) => <option key={n}>{n}</option>)}</select></label>
            <label className="wide">What do you want to do?<textarea name="message" rows={4} maxLength={2000} /></label>
            <p className="hint wide">We use these details only to reply to you. <a href="/privacy.html">Privacy</a></p>
            {error && <p className="error wide" role="alert">{error}</p>}
            <button className="wide" disabled={busy}>Request a demo</button>
          </form>
        )}
      </section>
    </>
  );
}

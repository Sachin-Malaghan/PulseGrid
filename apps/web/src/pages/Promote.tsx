// Links that count clicks, answers to a word in a comment, and ready-made requests for an assistant.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { hasAdLabel, PLATFORMS, type Account, type PlatformId, type Setup } from '@pulsegrid/shared';
import { api, plural, useAction, useData } from '../api.ts';
import { Empty, ErrorText, Loading, platformName } from '../ui.tsx';
import { copy, sure, toast } from '../feedback.tsx';
import { PROMPTS } from '../prompts.ts';

export interface ShortLink { id: string; title: string; url: string; short: string; isAd: boolean; clicks: number; clicksThisWeek: number }
interface Replies { privateOn: string[]; items: { id: string; word: string; text: string; publicText: string; accountIds: string[]; total: number; sent: number; failed: number }[] }

const local = /^https?:\/\/(localhost|127\.)/;

export function Promote() {
  const links = useData<ShortLink[]>('/links');
  return <><Links links={links} /><KeywordReplies links={links.data ?? []} /></>;
}

function Links({ links }: { links: ReturnType<typeof useData<ShortLink[]>> }) {
  const { busy, error, run } = useAction();
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { await api('/links', 'POST', { title: f.get('title'), url: f.get('url'), isAd: f.get('isAd') === 'on' }); form.reset(); links.reload(); toast('Link ready.'); });
  };
  return (
    <section className="panel">
      <h2>Links that count clicks</h2>
      <p className="hint">Use the short address in posts, replies and your bio to see what brings people in. We count clicks, not who clicked.</p>
      {links.data?.some(l => local.test(l.short)) && <p className="notice">These links work only on this computer until PulseGrid is online at its own address.</p>}
      {links.loading && <Loading rows={2} />}
      {links.data?.length === 0 && <Empty>No links yet.</Empty>}
      <ul className="list">
        {links.data?.map(l => (
          <li key={l.id}>
            <div className="row">
              <strong>{l.title}</strong>{l.isAd && <span className="chip">earns money</span>}
              <span className="push"><b>{l.clicks.toLocaleString()}</b> {l.clicks === 1 ? 'click' : 'clicks'} <small>{l.clicksThisWeek.toLocaleString()} this week</small></span>
            </div>
            <div className="row">
              <code>{l.short}</code>
              <button className="link" aria-label={`Copy the link ${l.title}`} onClick={() => void copy(l.short)}>Copy</button>
              <Link to={`/compose?text=${encodeURIComponent(`${l.isAd ? '#ad ' : ''}${l.title}\n${l.short}`)}`}>Write a post</Link>
              <button className="link" aria-label={`Delete the link ${l.title}`} onClick={async () => await sure(`Delete ${l.title}?`, 'Delete', 'Posts that use this link will lead nowhere, and its clicks are lost.') && run(async () => { await api(`/links/${l.id}`, 'DELETE'); links.reload(); })}>Delete</button>
            </div>
            <small className="cut">{l.url}</small>
          </li>
        ))}
      </ul>
      <form onSubmit={add}>
        <div className="setup-form">
          <label>Name<input name="title" required maxLength={100} placeholder="Winter menu" /></label>
          <label>Where it leads<input name="url" required maxLength={2000} inputMode="url" autoCapitalize="none" placeholder="yourshop.com/menu" /></label>
        </div>
        <label className="check"><input type="checkbox" name="isAd" />I earn money when someone buys through this link</label>
        <p className="hint">Readers must be told when you earn from a link. If you tick this, PulseGrid reminds you to add #ad.</p>
        <ErrorText error={error?.replace(/^\w+: /, '') ?? links.error} />
        <button disabled={busy}>Make the link</button>
      </form>
    </section>
  );
}

function KeywordReplies({ links }: { links: ShortLink[] }) {
  const replies = useData<Replies>('/keyword-replies');
  const accounts = useData<Account[]>('/accounts');
  const { busy, error, run } = useAction();
  const [text, setText] = useState('');
  const able = accounts.data?.filter(a => PLATFORMS[a.platform as PlatformId]?.inbox) ?? [];
  const privateOn = replies.data?.privateOn ?? [];
  const nameOf = (id: string) => accounts.data?.find(a => a.id === id)?.displayName;
  const unlabelled = links.some(l => l.isAd && text.includes(l.short)) && !hasAdLabel(text);
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/keyword-replies', 'POST', { word: f.get('word'), text, publicText: f.get('publicText') ?? '', accountIds: f.getAll('account') });
      form.reset(); setText(''); replies.reload(); toast('Switched on.');
    });
  };
  return (
    <section className="panel">
      <h2>Answer a word in the comments</h2>
      <p className="hint">Say “Comment MENU and I will send it to you” in a post. PulseGrid then answers everyone who does, usually within 5 minutes.</p>
      {replies.data && (privateOn.length
        ? <p className="hint">On {privateOn.map(platformName).join(' and ')} the answer is a private message. Elsewhere it is a public reply.</p>
        : <p className="hint">Answers are public replies under the comment for now. Private messages on Instagram and Facebook need Meta’s approval of your app first.</p>)}
      {replies.loading && <Loading rows={2} />}
      <ul className="list">
        {replies.data?.items.map(r => (
          <li key={r.id}>
            <div className="row"><strong>{r.word}</strong><small>{r.accountIds.length ? r.accountIds.map(nameOf).filter(Boolean).join(', ') : 'all accounts'}</small>
              <span className="push"><b>{r.sent}</b> answered{r.failed > 0 && <span className="error"> · {r.failed} failed</span>}</span>
              <button className="link" onClick={async () => await sure(`Stop answering “${r.word}”?`, 'Stop', 'Answers already sent stay up.') && run(async () => { await api(`/keyword-replies/${r.id}`, 'DELETE'); replies.reload(); })}>Stop</button></div>
            <p>{r.text}</p>
          </li>
        ))}
      </ul>
      {accounts.data && !able.length ? <Empty>None of your accounts lets us read comments yet. <Link to="/setup">Set up an account</Link></Empty> : (
        <form onSubmit={add}>
          <div className="setup-form">
            <label>Word<input name="word" required maxLength={30} placeholder="MENU" autoComplete="off" /></label>
            {!!links.length && <label>Add a link<select value="" onChange={e => { const l = links.find(x => x.id === e.target.value); if (l) setText(t => `${t.trimEnd()}${t.trim() ? '\n' : ''}${l.short}${l.isAd && !hasAdLabel(t) ? ' #ad' : ''}`); }}><option value="">Choose…</option>{links.map(l => <option key={l.id} value={l.id}>{l.title}</option>)}</select></label>}
            <label className="wide">Answer<textarea rows={3} required maxLength={900} value={text} onChange={e => setText(e.target.value)} placeholder="Thanks for asking! Here is our menu:" /></label>
            {!!privateOn.length && <label className="wide">Short public reply under the comment (optional)<input name="publicText" maxLength={200} defaultValue="Sent! Check your messages." /></label>}
          </div>
          {unlabelled && <p className="error" role="alert">You earn from this link, so the answer must say so. <button type="button" className="link" onClick={() => setText(t => `${t.trimEnd()} #ad`)}>Add #ad</button></p>}
          <fieldset><legend>Accounts (none ticked means all)</legend>{able.map(a => <label key={a.id} className="check"><input type="checkbox" name="account" value={a.id} />{a.displayName} ({platformName(a.platform)})</label>)}</fieldset>
          <p className="hint">It answers new comments of up to 8 words, once per person per day. Answered comments move to Closed in your inbox.</p>
          <ErrorText error={error?.replace(/^\w+: /, '') ?? replies.error} />
          <button disabled={busy || unlabelled}>Switch on</button>
        </form>
      )}
    </section>
  );
}

export function Assistant() {
  const setup = useData<Setup>('/setup');
  const voice = useData<{ text: string }>('/brand-voice');
  const [facts, setFacts] = useState({ promote: '', audience: '', word: '' });
  const [shown, setShown] = useState<string>();
  const set = (key: keyof typeof facts) => (e: { target: { value: string } }) => setFacts(f => ({ ...f, [key]: e.target.value }));
  return (
    <section className="panel">
      <h2>Ask your assistant</h2>
      <p className="hint">Ready-made requests for Claude, ChatGPT or another assistant, filled in with your details. Copy one and paste it there.{setup.data && !setup.data.name && <> <Link to="/setup">Add your business details</Link> to fill in more.</>}</p>
      <div className="setup-form">
        <label>What do you want to promote?<input value={facts.promote} onChange={set('promote')} maxLength={300} placeholder="Our winter menu" /></label>
        <label>Who should see it?<input value={facts.audience} onChange={set('audience')} maxLength={300} placeholder="Families in Pune" /></label>
        <label>Word to comment<input value={facts.word} onChange={set('word')} maxLength={30} placeholder="MENU" /></label>
      </div>
      <ul className="list">
        {PROMPTS.map(p => {
          const body = p.body({ ...facts, setup: setup.data, voice: voice.data?.text });
          const open = shown === p.id;
          return (
            <li key={p.id}>
              <div className="row"><span className="grow"><strong>{p.title}</strong><small>{p.text} For: {p.where}.</small></span>
                <button className="link" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Read'}: ${p.title}`} onClick={() => setShown(open ? undefined : p.id)}>{open ? 'Hide' : 'Read'}</button>
                <button className="secondary" aria-label={`Copy: ${p.title}`} onClick={() => void copy(body)}>Copy</button></div>
              {open && <pre className="prompt">{body}</pre>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

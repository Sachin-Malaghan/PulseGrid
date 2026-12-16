// Public front page. Everything it claims is something the product does.
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { PAID_PLATFORMS, PLATFORM_IDS, PLATFORMS } from '@pulsegrid/shared';
import { Avatar, Icon } from '../ui.tsx';
import { Sales } from './Sales.tsx';

const networks = PLATFORM_IDS.filter(p => !PAID_PLATFORMS.includes(p) && p !== 'sandbox' && p !== 'assisted');
const ASSISTANTS = ['Claude', 'ChatGPT', 'your agent', 'Claude'];

const AUDIENCE: [string, string, string][] = [
  ['integrations', 'AI-first marketers', 'Ask your assistant to draft and schedule the week. You approve what goes out.'],
  ['media', 'Developers', 'Build on the API, the TypeScript and Python SDKs, the command line or webhooks.'],
  ['team', 'Teams', 'Give people roles, ask for approval before publishing and see who did what.'],
];
const WAYS: [string, string, string, string][] = [
  ['Through MCP', 'Connect Claude, ChatGPT or another assistant that supports MCP. It asks you what it may do.', 'You', 'Draft three posts for Friday’s launch and schedule them.'],
  ['Command line', 'Schedule from a terminal or a script, with a key you can revoke at any time.', 'Terminal', 'pulsegrid post schedule --text "We are open" --to ID --at 2027-01-01T09:00:00Z'],
  ['REST API and SDKs', 'Create, schedule and read results from your own app.', 'Request', 'POST /api/v1/posts'],
  ['Webhooks', 'Tell your automation tool when a post is published or fails.', 'Event', 'post.published → your workflow'],
];

const USES: [string, string][] = [
  ['Restaurants and cafés', 'Plan the month’s specials and collect photos from your tables.'],
  ['Real estate', 'Schedule new listings and open days across your channels.'],
  ['Fitness and wellness', 'Post class times each week and share members’ photos with their permission.'],
  ['Clinics', 'Keep health tips going, with approval before anything is published.'],
  ['Retail and franchises', 'Give each branch its own workspace and see them side by side.'],
];

const Row = ({ p, text, tag }: { p: string; text: string; tag?: string }) => <div className="shot-row"><Avatar id={p} size={22} /><span>{text}</span>{tag && <b>{tag}</b>}</div>;
const SLOTS: [string, string][] = [['instagram', '9:00'], ['linkedin', '11:30'], ['youtube', '13:00'], ['mastodon', '16:15'], ['bluesky', '18:00']];

/** A drawing of the calendar screen, built from the same parts as the app. */
function CalendarShot() {
  return (
    <div className="shot planner-shot" aria-hidden="true">
      <div className="shot-rail">{['calendar', 'compose', 'approvals', 'inbox', 'analytics', 'connections'].map(n => <Icon key={n} name={n} />)}</div>
      <div className="shot-side"><em>+ Create post</em>{SLOTS.map(([p]) => <Row key={p} p={p} text={PLATFORMS[p as keyof typeof PLATFORMS].name} />)}</div>
      <div className="shot-days">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d, i) => (
          <div key={d}><b>{d}</b>{SLOTS.filter((_, j) => (i + j) % 3 !== 0).map(([p, at]) => <span key={p}><Avatar id={p} size={18} />{at}</span>)}</div>
        ))}
      </div>
    </div>
  );
}

const TOOLS: [string, string, string, ReactNode][] = [
  ['Planning', 'Schedule everywhere at once', 'Write a post once, pick your channels and give it a time. Drag it on the calendar if plans change.', <CalendarShot />],
  ['Writing', 'Fit every network', 'Each network gets its own version, a preview and a check against its limits before you schedule.',
    <div className="shot"><Row p="instagram" text="Our winter menu is here ☕" tag="Ready" /><Row p="linkedin" text="We added three seasonal dishes this week." tag="Ready" /><Row p="bluesky" text="Long text is split into a thread." tag="2 parts" /></div>],
  ['Approvals', 'Nothing goes out unseen', 'Drafts from people or assistants can wait for a yes. Your rules decide which ones.',
    <div className="shot"><Row p="youtube" text="New video: behind the counter" tag="Waiting" /><Row p="facebook" text="Weekend opening hours" tag="Approved" /><em>Approve</em></div>],
  ['Automations', 'React when a post takes off', 'At a number of likes or comments you choose, comment, repost or share it to other accounts.',
    <div className="shot"><Row p="mastodon" text="When a post reaches 50 likes" /><div className="shot-arrow">↓</div><Row p="discord" text="Share it with the team channel" /></div>],
  ['Analytics', 'See what works', 'Compare periods, accounts and content types, and find your best day and hour.',
    <div className="shot"><div className="shot-bars">{[34, 52, 41, 68, 57, 88, 73, 95, 62, 80].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div></div>],
  ['Inbox', 'Answer in one place', 'Read comments from the networks that allow it, and reply without switching apps.',
    <div className="shot"><Row p="instagram" text="Do you open on Sunday?" tag="Reply" /><Row p="youtube" text="Loved this one!" tag="Reply" /><Row p="linkedin" text="Are you hiring?" tag="Reply" /></div>],
];

const FAQ: [string, string][] = [
  ['What is PulseGrid?', 'A social media scheduler. You write posts, plan them on a calendar, publish them to your channels and follow the results.'],
  ['Can Claude or ChatGPT post for me?', 'An assistant that supports MCP can connect to PulseGrid. You choose what it may do, and you can require approval before anything is published.'],
  ['Which channels can I connect?', `${networks.length} are listed above. Some need your own app keys or the network’s approval first, and a few are manual: PulseGrid prepares the post and you publish it.`],
  ['Can a post repeat?', 'Yes. Set it to repeat every so many days when you schedule it.'],
  ['How much does it cost?', 'Prices are not listed yet. Book a demo and we will reply about your plan.'],
  ['Is there an API?', 'Yes, with keys, webhooks, a command line tool and SDKs for TypeScript and Python.'],
  ['Can I manage more than one brand?', 'Yes. Each workspace has its own channels, posts and team.'],
  ['Who on my team can do what?', 'Owners, admins, editors, approvers and viewers each get different rights.'],
];

const Start = ({ children = 'Start scheduling' }: { children?: ReactNode }) => <Link className="button light big" to="/login?signup=1">{children} »</Link>;

export function Landing() {
  return (
    <div className="landing">
      <nav className="top" aria-label="Site">
        <span className="brand"><img src="/icon.svg" alt="" />PulseGrid</span>
        <div className="links"><a href="#assistants">AI assistants</a><a href="#tools">Tools</a><a href="#channels">Channels</a><a href="#plans">Plans</a><a href="#faq">FAQ</a></div>
        <Link className="button outline" to="/login">Log In</Link>
        <Link className="button light" to="/login?signup=1">Get started »</Link>
      </nav>

      <div className="pitch">
        <h1>Run your social media from one calendar with
          <span className="swap" aria-label="your AI assistant"><span aria-hidden="true">{ASSISTANTS.map((a, i) => <i key={i}>{a}</i>)}</span></span>
        </h1>
        <p>PulseGrid plans and publishes to {networks.length} networks. Your AI assistant drafts, you review everything on one visual calendar.</p>
        <Start />
        <div className="frame"><CalendarShot /></div>
      </div>

      <section>
        <h2>Who is PulseGrid for?</h2>
        <div className="three">{AUDIENCE.map(([icon, title, text]) => <article key={title}><Icon name={icon} /><h3>{title}</h3><p>{text}</p></article>)}</div>
      </section>

      <section>
        <h2>Made for businesses like <u>yours</u></h2>
        <div className="uses">{USES.map(([name, text]) => <article key={name}><h3>{name}</h3><p>{text}</p></article>)}</div>
      </section>

      <section id="assistants">
        <h2>Power your content<br />with <u>AI and automation</u></h2>
        <div className="ways">
          {WAYS.map(([title, text, who, sample]) => (
            <article key={title}><h3>{title}</h3><p>{text}</p><div className="chat"><b>{who}</b><code>{sample}</code></div></article>
          ))}
        </div>
      </section>

      <section id="tools">
        <h2>All the tools you need,<br /><u>in one place</u></h2>
        <div className="tools">
          {TOOLS.map(([tag, title, text, art]) => (
            <article key={tag}><div className="art">{art}</div><div><span className="pill">{tag}</span><h3>{title}</h3><p>{text}</p></div></article>
          ))}
        </div>
      </section>

      <section id="channels">
        <h2>Publish to {networks.length}<br /><u>channels</u></h2>
        <p className="lead">Connect the channels you already use and manage them all from one calendar.</p>
        <div className="marquee">
          {[0, 1, 2].map(row => (
            <ul key={row} style={{ '--speed': `${60 + row * 12}s` } as CSSProperties}>
              {[0, 1].flatMap(copy => networks.filter((_, i) => i % 3 === row).map(p => (
                <li key={`${copy}-${p}`} aria-hidden={copy === 1}><Avatar id={p} size={46} /><small>{PLATFORMS[p].name}</small></li>
              )))}
            </ul>
          ))}
        </div>
      </section>

      <Sales />

      <section className="cta"><h3>Ready to get started?</h3><p>Connect a channel and schedule your first post.</p><Start>Create your account</Start></section>

      <section id="faq" className="faq">
        <h2><u>Frequently asked questions</u></h2>
        <div>{FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div>
      </section>

      <footer><span className="brand"><img src="/icon.svg" alt="" />PulseGrid</span><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a><Link to="/login">Log In</Link></footer>
    </div>
  );
}

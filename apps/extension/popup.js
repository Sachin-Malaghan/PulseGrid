// Assisted publishing only: this fills the box you are typing in. It never clicks Post, reads pages or signs in anywhere.
const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; };

/** Runs inside the page, only when you press "Fill". */
function insert(text) {
  const usable = el => el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text'));
  const shown = el => el.getClientRects().length > 0;
  const el = usable(document.activeElement) ? document.activeElement
    : [...document.querySelectorAll('[contenteditable="true"][role="textbox"], textarea, [contenteditable="true"]')].find(shown);
  if (!el) return false;
  el.focus();
  // insertText goes through the editor's own input handling, so rich editors keep it.
  return document.execCommand('insertText', false, text);
}

async function fill(text) {
  await navigator.clipboard.writeText(text);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: insert, args: [text] });
  say(result?.result ? 'Filled. Check it, then click Post yourself.' : 'No text box found. The text is on your clipboard: paste it.');
}

async function load() {
  const { server, key } = await chrome.storage.local.get(['server', 'key']);
  if (!server || !key) return;
  $('server').value = server;
  $('list').replaceChildren();
  say('Loading…');
  const res = await fetch(`${server}/api/v1/posts?limit=50`, { headers: { authorization: `Bearer ${key}` } });
  const data = await res.json();
  if (!res.ok) return say(data.error?.message ?? `Request failed (${res.status})`);
  const waiting = data.items.flatMap(post => post.targets.filter(t => t.status === 'action_required').map(target => ({ post, target })));
  say(waiting.length ? '' : 'Nothing is waiting to be posted.');
  for (const { post, target } of waiting) {
    const text = target.text ?? post.text;
    const item = document.createElement('article');
    const who = document.createElement('strong');
    who.textContent = target.accountName;
    const body = document.createElement('p');
    body.textContent = text;
    const button = document.createElement('button');
    button.textContent = 'Fill';
    button.onclick = () => fill(text).catch(e => say(e.message));
    const done = document.createElement('a');
    done.textContent = 'Mark as posted';
    done.href = `${server}/compose/${encodeURIComponent(post.id)}`;
    done.target = '_blank';
    item.append(who, body, button, ' ', done);
    $('list').append(item);
  }
}

$('settings').addEventListener('submit', async e => {
  e.preventDefault();
  const url = new URL($('server').value);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return say('Use an https address.');
  // Ask for access to your own server only.
  if (!await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] })) return say('Permission was not granted.');
  await chrome.storage.local.set({ server: url.origin, key: $('key').value.trim() });
  $('key').value = '';
  await load().catch(err => say(err.message));
});

load().catch(err => say(err.message));

// Command line client (design §7): PULSEGRID_URL and PULSEGRID_API_KEY in the environment.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { PulseGrid } from '@pulsegrid/sdk';

const HELP = `pulsegrid <command>

  accounts                              list connected accounts
  post create --text T --to ID[,ID]     save a draft (--media FILE, repeatable)
  post schedule --text T --to ID --at 2027-01-01T10:00:00+05:30
  post publish <postId>                 publish a draft now
  post cancel <postId>
  status [postId]                       one post, or recent posts

Environment: PULSEGRID_URL (default http://localhost:4000), PULSEGRID_API_KEY`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { text: { type: 'string' }, to: { type: 'string' }, at: { type: 'string' }, media: { type: 'string', multiple: true }, help: { type: 'boolean' } },
  });
  const [group, action, id] = positionals;
  if (values.help || !group) return console.log(HELP);
  const token = process.env.PULSEGRID_API_KEY;
  if (!token) throw new Error('Set PULSEGRID_API_KEY (create one under AI & Integrations in the web app).');
  const api = new PulseGrid({ baseUrl: process.env.PULSEGRID_URL ?? 'http://localhost:4000', token });

  const show = (p: Awaited<ReturnType<PulseGrid['post']>>) => {
    console.log(`${p.id}  ${p.status}${p.scheduledAt ? `  at ${p.scheduledAt}` : ''}  ${p.text.slice(0, 60)}`);
    for (const t of p.targets) console.log(`    ${t.platform.padEnd(12)} ${t.status.padEnd(16)} ${t.externalUrl ?? t.lastError ?? ''}`);
  };
  const create = async () => {
    if (values.text === undefined || !values.to) throw new Error('--text and --to are required');
    const mediaIds = [];
    for (const file of values.media ?? []) mediaIds.push((await api.upload(new Blob([await readFile(file)]), basename(file))).id);
    return api.createPost({ text: values.text, mediaIds, targets: values.to.split(',').map(accountId => ({ accountId })) });
  };

  if (group === 'accounts') for (const a of await api.accounts()) console.log(`${a.id}  ${a.platform.padEnd(12)} ${a.status.padEnd(12)} ${a.displayName}`);
  else if (group === 'status') {
    if (action) show(await api.post(action));
    else (await api.posts()).items.forEach(show);
  } else if (group === 'post' && action === 'create') show(await create());
  else if (group === 'post' && (action === 'schedule' || action === 'publish')) {
    if (action === 'schedule' && !values.at) throw new Error('--at is required');
    const postId = id ?? (await create()).id;
    const result = await api.publish(postId, values.at);
    show(result.post);
    if (result.approvalRequired) console.log(`Waiting for approval: ${result.approvalRequired}`);
  } else if (group === 'post' && action === 'cancel' && id) show(await api.cancel(id));
  else throw new Error(`Unknown command.\n\n${HELP}`);
}

main().catch(e => { console.error(e.message); process.exitCode = 1; });

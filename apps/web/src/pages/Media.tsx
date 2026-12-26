import { useState } from 'react';
import type { MediaAsset } from '@pulsegrid/shared';
import { api, useAction, useData } from '../api.ts';
import { Empty, ErrorText, Loading, Page } from '../ui.tsx';
import { sure, toast } from '../feedback.tsx';

const CHUNK = 8 * 1024 * 1024;

export function Media() {
  const list = useData<{ items: MediaAsset[] }>('/media?limit=200');
  const [progress, setProgress] = useState<string>();
  const [folder, setFolder] = useState('');
  const { error, run } = useAction();
  const upload = (files: File[]) => run(async () => {
    for (const file of files) {
      setProgress(`Uploading ${file.name}…`);
      if (file.size <= CHUNK) {
        const form = new FormData();
        form.set('folder', folder);
        form.set('file', file);
        await api('/media', 'POST', form);
      } else {
        // Large files go in resumable chunks.
        const { uploadId } = await api<{ uploadId: string }>('/uploads', 'POST', { filename: file.name, size: file.size, folder });
        for (let offset = 0; offset < file.size; offset += CHUNK) {
          setProgress(`${file.name}: ${Math.round((offset / file.size) * 100)}%`);
          await api(`/uploads/${uploadId}?offset=${offset}`, 'PUT', file.slice(offset, offset + CHUNK));
        }
      }
    }
    list.reload();
    toast(files.length === 1 ? 'File added.' : `${files.length} files added.`);
  }).finally(() => setProgress(undefined));
  const folders = [...new Set(list.data?.items.map(m => m.folder).filter(Boolean))];
  return (
    <Page title="Media library" actions={
      <>
        <input aria-label="Folder: filters the list and receives uploads" placeholder="Folder (optional)" list="folders" value={folder} onChange={e => setFolder(e.target.value)} />
        <datalist id="folders">{folders.map(f => <option key={f} value={f} />)}</datalist>
        <label className="button">Upload<input hidden type="file" multiple accept="image/*,video/*" onChange={e => { if (e.target.files?.length) void upload([...e.target.files]); e.target.value = ''; }} /></label>
      </>
    }>
      <ErrorText error={error ?? list.error} />
      {progress && <p role="status">{progress}</p>}
      {list.loading && <Loading />}
      {list.data && !list.data.items.length && <Empty>No files yet. Upload images or videos to use them in posts.</Empty>}
      <div className="grid">
        {list.data?.items.filter(m => !folders.includes(folder) || m.folder === folder).map(m => (
          <figure key={m.id}>
            {m.thumbUrl ? <img src={m.thumbUrl} alt={m.filename} /> : <div className="noimg">{m.mimeType}</div>}
            <figcaption>
              {m.filename}
              <small>{m.sizeBytes < 1e5 ? `${Math.ceil(m.sizeBytes / 1e3)} KB` : `${(m.sizeBytes / 1e6).toFixed(1)} MB`}{m.folder && ` · ${m.folder}`}</small>
              <button className="link" onClick={async () => await sure('Delete this file?', 'Delete', 'Posts that have not gone out yet will lose it.') && run(async () => { await api(`/media/${m.id}`, 'DELETE'); list.reload(); })}>Delete</button>
            </figcaption>
          </figure>
        ))}
      </div>
    </Page>
  );
}

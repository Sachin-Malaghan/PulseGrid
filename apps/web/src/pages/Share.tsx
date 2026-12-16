// Public page where a customer sends a photo to a business. No sign-in.
import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { ErrorText } from '../ui.tsx';

export function Share() {
  const { token } = useParams();
  const [page, setPage] = useState<{ name: string; message: string }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const url = `/public/share/${encodeURIComponent(token ?? '')}`;
  const read = async (res: Response) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message ?? 'Something went wrong');
    return data;
  };
  useEffect(() => { fetch(url).then(read).then(setPage, e => setError(e.message)); }, [url]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = new FormData(e.currentTarget);
    // Text fields must come before the file for the server to see them.
    const file = body.get('photo')!;
    body.delete('photo');
    body.append('photo', file);
    setBusy(true);
    setError(undefined);
    try { await read(await fetch(url, { method: 'POST', body })); setSent(true); }
    catch (x) { setError((x as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="auth share">
      {page && <h1>{page.name}</h1>}
      {page && !sent && (
        <form onSubmit={submit}>
          <p>{page.message || 'Send us your photo.'}</p>
          <label>Photo<input type="file" name="photo" required accept="image/jpeg,image/png,image/webp,image/gif" /></label>
          <label>Your social handle (optional)<input name="handle" placeholder="@you" maxLength={31} /></label>
          <label>A few words (optional)<textarea name="note" rows={3} maxLength={500} /></label>
          <label className="check"><input type="checkbox" name="consent" value="yes" required />{page.name} may post this photo and mention my handle.</label>
          <button disabled={busy}>{busy ? 'Sending…' : 'Send photo'}</button>
        </form>
      )}
      {sent && <p role="status">Thank you. Your photo has been sent.</p>}
      <ErrorText error={error} />
      <p className="legal"><a href="/privacy.html">Privacy</a> · <a href="/terms.html">Terms</a></p>
    </div>
  );
}

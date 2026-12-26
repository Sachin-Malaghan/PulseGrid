// Short messages and in-app dialogs, used instead of the browser's own prompt and confirm boxes.
import { useEffect, useRef, useState, type FormEvent } from 'react';

interface Question { title: string; text?: string; label?: string; type?: 'text' | 'password' | 'textarea'; value?: string; minLength?: number; optional?: boolean; action?: string; danger?: boolean }
let open: (q: Question) => Promise<string | null> = async () => null;
let show: (message: string, bad?: boolean) => void = () => {};

/** Asks for a value. Null when cancelled. */
export const ask = (q: Question) => open(q);
/** Asks for a yes. */
export const sure = async (title: string, action = 'Delete', text?: string) => (await open({ title, action, text, danger: true })) !== null;
export const toast = (message: string, bad?: boolean) => show(message, bad);
export const copy = async (text: string) => {
  try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Could not copy. Select the text and copy it yourself.', true); }
};

export function Feedback() {
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef<(v: string | null) => void>(() => {});
  const [q, setQ] = useState<Question & { key: number }>();
  const [notes, setNotes] = useState<{ id: number; message: string; bad?: boolean }[]>([]);
  useEffect(() => {
    let id = 0;
    open = question => new Promise(resolve => { done.current(null); done.current = resolve; setQ({ ...question, key: ++id }); });
    show = (message, bad) => {
      const note = { id: ++id, message, bad };
      setNotes(n => [...n.slice(-2), note]);
      setTimeout(() => setNotes(n => n.filter(x => x.id !== note.id)), bad ? 8000 : 4500);
    };
  }, []);
  useEffect(() => { if (q) dialog.current?.showModal(); }, [q]);
  const finish = (v: string | null) => { done.current(v); done.current = () => {}; dialog.current?.close(); };
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); finish(String(new FormData(e.currentTarget).get('value') ?? '')); };
  const field = q && { name: 'value', defaultValue: q.value, required: !q.optional, minLength: q.minLength, autoFocus: true };
  return (
    <>
      <dialog ref={dialog} aria-labelledby="question" onClose={() => finish(null)}>
        {q && (
          <form key={q.key} onSubmit={submit}>
            <h2 id="question">{q.title}</h2>
            {q.text && <p>{q.text}</p>}
            {q.label && <label>{q.label}{q.type === 'textarea' ? <textarea rows={6} {...field} /> : <input type={q.type ?? 'text'} autoComplete={q.type === 'password' ? 'new-password' : 'off'} {...field} />}</label>}
            <div className="row end">
              <button type="button" className="secondary" autoFocus={!q.label} onClick={() => finish(null)}>Cancel</button>
              <button className={q.danger ? 'danger' : ''}>{q.action ?? 'Save'}</button>
            </div>
          </form>
        )}
      </dialog>
      <div className="toasts" role="status" aria-live="polite">{notes.map(n => <p key={n.id} className={n.bad ? 'bad' : ''}>{n.message}</p>)}</div>
    </>
  );
}

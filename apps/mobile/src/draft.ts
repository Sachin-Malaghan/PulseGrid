// The unsent post, kept on the phone so it survives being offline or closed.
import * as SecureStore from 'expo-secure-store';

export interface Draft {
  parts: { text: string; mediaIds: string[] }[];
  media: { id: string; thumbUrl: string | null; filename: string }[];
  alt: Record<string, string>;
  picked: string[];
}

// Secure storage is meant for small values, so a long thread is stored in pieces.
const SIZE = 1800;

export async function saveDraft(draft: Draft | null) {
  const raw = draft ? JSON.stringify(draft) : '';
  const count = Math.ceil(raw.length / SIZE);
  const before = Number(await SecureStore.getItemAsync('draft_count')) || 0;
  for (let i = 0; i < count; i++) await SecureStore.setItemAsync(`draft_${i}`, raw.slice(i * SIZE, (i + 1) * SIZE));
  await SecureStore.setItemAsync('draft_count', String(count));
  for (let i = count; i < before; i++) await SecureStore.deleteItemAsync(`draft_${i}`);
}

export async function loadDraft(): Promise<Draft | null> {
  const count = Number(await SecureStore.getItemAsync('draft_count')) || 0;
  let raw = '';
  for (let i = 0; i < count; i++) raw += (await SecureStore.getItemAsync(`draft_${i}`)) ?? '';
  try {
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

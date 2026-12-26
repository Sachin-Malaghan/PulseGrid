import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { BUSINESS_KINDS, SETUP_GUIDES, fitText } from '@pulsegrid/shared';
import { startTestApp } from './helpers.ts';

describe('grow', () => {
  it('takes customer photos only through a live link and with consent', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    const { url } = await u.put('/api/v1/share-link', { message: 'Show us' });
    const path = `/public/share/${url.split('/').pop()}`;
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } }).png().toBuffer();
    const visitor = app.client();
    const send = async (fields: Record<string, string>, data: Buffer = png) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      form.append('photo', new Blob([new Uint8Array(data)]), 'a.png');
      return (await visitor.request('POST', path, form)).status;
    };
    expect(await send({})).toBe(400);
    expect(await send({ consent: 'yes' }, Buffer.from('not a picture at all'))).toBe(400);
    expect(await send({ consent: 'yes', handle: '@guest.one' })).toBe(200);
    expect((await u.get('/api/v1/customer-photos')).map((p: { handle: string }) => p.handle)).toEqual(['guest.one']);
    await u.put('/api/v1/share-link', { message: '' });
    expect(await send({ consent: 'yes' })).toBe(404);
    expect((await u.get('/api/v1/locations'))[0].channels).toBe(0);
    await u.put('/api/v1/brand-voice', { text: 'Warm and short.' });
    expect((await u.get('/api/v1/brand-voice')).text).toBe('Warm and short.');
  });

  it('saves demo requests, emails sales and limits repeats', async () => {
    const app = await startTestApp({ SALES_EMAIL: 'sales@example.test' });
    const visitor = app.client();
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await visitor.request('POST', '/public/demo', { name: 'A', email: 'a@example.test', plan: 'Team' })).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    expect(app.mails.filter(m => m.to === 'sales@example.test')).toHaveLength(5);
  });

  it('keeps setup details, one step at a time, inside the workspace', async () => {
    const app = await startTestApp();
    const u = await app.signUp();
    expect(await u.get('/api/v1/setup')).toEqual({ logo: null });
    await u.put('/api/v1/setup', { kind: 'food', name: 'Bloom', handle: '@bloom.cafe', website: 'bloom.example' });
    await u.put('/api/v1/setup', { chosen: ['instagram'], made: [] });
    expect(await u.get('/api/v1/setup')).toMatchObject({ handle: 'bloom.cafe', website: 'https://bloom.example', chosen: ['instagram'] });
    for (const bad of [{ website: 'javascript://x' }, { handle: 'two words' }, { kind: 'nope' }, { chosen: ['nope'] }]) {
      expect((await u.request('PUT', '/api/v1/setup', bad)).status).toBe(400);
    }
    const other = await app.signUp();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } }).png().toBuffer())]), 'logo.png');
    const logo = await other.request('POST', '/api/v1/media', form);
    expect((await u.request('PUT', '/api/v1/setup', { logoId: logo.data.id })).status).toBe(404);
    expect((await other.put('/api/v1/setup', { logoId: logo.data.id })).logo.id).toBe(logo.data.id);
    expect((await other.get('/api/v1/setup')).name).toBeUndefined();
  });

  it('guides only to networks we support, with text that fits', () => {
    for (const k of Object.values(BUSINESS_KINDS)) for (const n of k.networks) expect(SETUP_GUIDES[n], n).toBeDefined();
    for (const g of Object.values(SETUP_GUIDES)) expect(g!.url).toMatch(/^https:/);
    const short = fitText('Fresh coffee, warm bread and a quiet seat by the window', 30);
    expect(short).toBe('Fresh coffee, warm bread and…');
    expect(fitText('Short', 30)).toBe('Short');
  });
});

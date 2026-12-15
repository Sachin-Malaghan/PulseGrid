// Ids, hashing and envelope encryption of platform tokens (design §19).
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const id = (prefix: string) => `${prefix}_${randomBytes(12).toString('base64url')}`;
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const hmac = (key: string | Buffer, data: string | Buffer) => createHmac('sha256', key).update(data).digest('hex');
export const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function seal(key: Buffer, plain: Buffer, aad: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
function open(key: Buffer, blob: Buffer, aad: string) {
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

/** Each value gets its own data key, wrapped by the master key held outside the database. */
export class Vault {
  constructor(private master: Buffer) {}
  encrypt(plain: string, context: string): string {
    const dataKey = randomBytes(32);
    return `v1.${seal(this.master, dataKey, context).toString('base64')}.${seal(dataKey, Buffer.from(plain), context).toString('base64')}`;
  }
  decrypt(value: string, context: string): string {
    const [v, wrapped, body] = value.split('.');
    if (v !== 'v1' || !wrapped || !body) throw new Error('Unknown ciphertext format');
    const dataKey = open(this.master, Buffer.from(wrapped, 'base64'), context);
    return open(dataKey, Buffer.from(body, 'base64'), context).toString();
  }
}

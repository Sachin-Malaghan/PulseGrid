// Environment configuration. Production refuses to start without real secrets.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Config {
  env: 'production' | 'development' | 'test';
  port: number;
  baseUrl: string;
  dataDir: string;
  databaseUrl?: string;
  embeddedDbDir?: string;
  masterKey: Buffer;
  cookieSecret: string;
  smtpUrl?: string;
  mailFrom: string;
  enableSandbox: boolean;
  billingEnabled: boolean;
  ffmpegPath?: string;
  clamav?: { host: string; port: number };
  s3?: { bucket: string; region: string; endpoint?: string };
  env_: NodeJS.ProcessEnv;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const dataDir = resolve(env.DATA_DIR ?? '.data');
  mkdirSync(dataDir, { recursive: true });
  const secret = (name: string): string => {
    if (env[name]) return env[name]!;
    if (mode === 'production') throw new Error(`${name} must be set in production`);
    // Development only: generate once and keep on disk so encrypted data survives restarts.
    const file = join(dataDir, `${name.toLowerCase()}.dev`);
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
    return readFileSync(file, 'utf8').trim();
  };
  const masterKey = Buffer.from(secret('MASTER_KEY'), 'base64');
  if (masterKey.length !== 32) throw new Error('MASTER_KEY must be 32 bytes, base64 encoded');
  const port = Number(env.PORT ?? 4000);
  return {
    env: mode,
    port,
    baseUrl: (env.BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
    dataDir,
    databaseUrl: env.DATABASE_URL,
    embeddedDbDir: mode === 'test' ? undefined : join(dataDir, 'pg'),
    masterKey,
    cookieSecret: secret('COOKIE_SECRET'),
    smtpUrl: env.SMTP_URL,
    mailFrom: env.MAIL_FROM ?? 'PulseGrid <no-reply@localhost>',
    enableSandbox: env.ENABLE_SANDBOX ? env.ENABLE_SANDBOX === 'true' : mode !== 'production',
    billingEnabled: env.BILLING_ENABLED === 'true',
    ffmpegPath: env.FFMPEG_PATH,
    clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: Number(env.CLAMAV_PORT ?? 3310) } : undefined,
    s3: env.S3_BUCKET ? { bucket: env.S3_BUCKET, region: env.S3_REGION ?? 'ap-south-1', endpoint: env.S3_ENDPOINT } : undefined,
    env_: env,
  };
}

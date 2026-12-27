// Entry point. ROLE=api | worker | all (default): one process on a single server, split when scaling out.
import { existsSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { buildApp, createServices } from './app.ts';
import { startWorker } from './worker-core.ts';

// Keys for this machine live in .env (never committed). Variables already set take priority.
if (existsSync('.env')) process.loadEnvFile('.env');

const role = process.env.ROLE ?? 'all';
const config = loadConfig();
if (role !== 'all' && !config.databaseUrl) throw new Error('Separate api and worker processes need DATABASE_URL (the embedded database is single-process)');

const services = await createServices(config);
const stopWorker = role !== 'api' ? startWorker(services.ctx, services.storage) : undefined;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
if (role !== 'worker') {
  app = await buildApp(services);
  await app.listen({ port: config.port, host: process.env.HOST ?? (config.env === 'production' ? '0.0.0.0' : '127.0.0.1') });
  console.log(`PulseGrid ${role} listening on ${config.baseUrl}`);
} else {
  console.log('PulseGrid worker started');
  setInterval(() => {}, 60_000);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    stopWorker?.();
    await app?.close();
    await services.ctx.db.close();
    process.exit(0);
  });
}

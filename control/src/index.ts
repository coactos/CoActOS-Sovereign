/** Standalone control-plane entry point. */
import { openDb } from './db.js';
import { buildApp } from './app.js';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8789);
const dbPath = process.env.CONTROL_DB ?? '/data/control.db';

const db = openDb(dbPath);
const app = buildApp(db, { adminToken: process.env.CONTROL_ADMIN_TOKEN ?? undefined });

const shutdown = (signal: string) => {
  console.log(`[control] ${signal}: shutting down`);
  void app.close().finally(() => { db.close(); process.exit(0); });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await app.listen({ host, port });
console.log(`[control] CoActOS control plane listening on ${host}:${port}`);
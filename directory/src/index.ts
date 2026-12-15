/** Standalone directory entry point. */
import { openDb } from './db.js';
import { buildApp } from './app.js';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8788);
const dbPath = process.env.DIRECTORY_DB ?? '/data/directory.db';

const db = openDb(dbPath);
const app = buildApp(db, { buildSha: process.env.COACTOS_GIT_SHA ?? null });

const shutdown = (signal: string) => {
  console.log(`[directory] ${signal}: shutting down`);
  void app.close().finally(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await app.listen({ host, port });
console.log(`[directory] CoActOS directory listening on ${host}:${port}`);
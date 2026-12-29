/**
 * Instance entry point.
 *
 *   start          run the server (default)
 *   init-secrets   create any missing generated secrets, then exit
 *                  (the compose stack's one-shot `init` service)
 *   backup-trust <file>
 *                  write a consistent copy of the instance trust DB (safe while
 *                  the server runs; used by deploy/backup.sh)
 *   backup-app <file>
 *                  write a consistent copy of the app SQLite DB, likewise
 *   check-identities
 *                  check every stored member identity and pending application
 *                  (reads only; exits 1 if any has a problem)
 */
import { loadConfig, trustDbPath } from './config.js';
import { destroySetupCode, initSecrets, readOptionalSecret, readSecret } from './secrets.js';
import { backfillOrgCredentials } from './trust/membership-credentials.js';
import { createDatabase, migrate, waitForDatabase } from './db/index.js';
import { openTrustDb } from './trust/trust-db.js';
import { buildApp } from './app.js';
import { PushServiceSender } from './push/push.js';
import { computeUsageDigest, pushClaimed, pushUsage } from './control/control-plane.js';
import { VERSION } from '@coactos/client-core/version';

async function main(command: string): Promise<void> {
  if (command === 'version') {
    console.log(JSON.stringify({ version: VERSION, gitSha: process.env.COACTOS_GIT_SHA ?? null }));
    return;
  }

  if (command === 'init-secrets') {
    const secretsDir = process.env.COACTOS_SECRETS_DIR ?? '/secrets';
    const created = initSecrets(secretsDir);
    console.log(created.length ? `[init] created secrets: ${created.join(', ')}` : '[init] secrets already present');
    return;
  }

  if (command === 'backup-trust') {
    const dest = process.argv[3];
    if (!dest) throw new Error('usage: backup-trust <file>');
    const { DatabaseSync } = await import('node:sqlite');
    const src = new DatabaseSync(trustDbPath(loadConfig()), { readOnly: true });
    src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    src.close();
    console.log(`[backup] trust DB copied to ${dest}`);
    return;
  }

  if (command === 'backup-app') {
    const dest = process.argv[3];
    if (!dest) throw new Error('usage: backup-app <file>');
    const { DatabaseSync } = await import('node:sqlite');
    const src = new DatabaseSync(loadConfig().databaseFile, { readOnly: true });
    src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    src.close();
    console.log(`[backup] app DB copied to ${dest}`);
    return;
  }

  if (command === 'check-identities') {
    const { checkStoredIdentityFiles, describeReport } = await import('./identity/check-stored.js');
    const config = loadConfig();
    const report = await checkStoredIdentityFiles(config.databaseFile, trustDbPath(config));
    console.log(describeReport(report));
    if (report.problems.length) process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const db = createDatabase(config);
  await waitForDatabase(db);
  const applied = await migrate(db);
  if (applied.length) console.log(`[app-db] applied ${applied.join(', ')}`);
  const schemaCount = (await db.query('SELECT COUNT(*) AS n FROM schema_migrations')).rows[0] as { n: number };
  console.log(`[instance] CoActOS ${VERSION}${process.env.COACTOS_GIT_SHA ? ` (${process.env.COACTOS_GIT_SHA})` : ''} · app schema: ${schemaCount.n} migration(s)`);

  const trust = await openTrustDb(trustDbPath(config));
  const org = (await db.query('SELECT vtn_identity_uuid FROM app.instance WHERE id = 1')).rows[0];
  if (org) {
    const n = await trust.ds.transaction((tx) => backfillOrgCredentials(tx, org.vtn_identity_uuid, readSecret(config.secretsDir, 'community_key_secret')));
    if (n) console.log(`[trust] issued membership credentials to ${n} existing member(s)`);
  }
  const controlCfg = { url: config.controlUrl, token: config.controlToken };
  const app = await buildApp({
    db,
    trust,
    secretsDir: config.secretsDir,
    domain: config.domain,
    publicUrl: config.publicUrl,
    webDir: config.webDir,
    directoryUrl: config.directoryUrl,
    push: config.pushUrl ? new PushServiceSender(config.pushUrl) : undefined,
    agentsToken: config.agentsToken,
    control: controlCfg,
    dataDir: config.dataDir,
    onClaimed: async (info) => {
      await pushClaimed(controlCfg, info.domain, info.vtnDid);
      try { await pushUsage(controlCfg, config.domain, await computeUsageDigest(db)); } catch { /* best effort */ }
    },
    logger: true,
  });

  // Report usage to the hosting control plane periodically (best effort).
  if (controlCfg.url) {
    const reportUsage = async () => {
      try { await pushUsage(controlCfg, config.domain, await computeUsageDigest(db)); } catch { /* best effort */ }
    };
    void reportUsage();
    setInterval(() => void reportUsage(), 6 * 3_600_000).unref();
  }

  const configured = (await db.query('SELECT 1 FROM app.instance WHERE id = 1')).rowCount === 1;
  // A configured instance must not hold a live setup code (e.g. one created before this check existed).
  if (configured) destroySetupCode(config.secretsDir);
  const setupCode = readOptionalSecret(config.secretsDir, 'setup_code');
  if (!configured && setupCode) {
    console.log('');
    console.log('  ┌──────────────────────────────────────────────────────────────┐');
    console.log(`  │  Setup code: ${setupCode.padEnd(48)}│`);
    console.log(`  │  Open ${`${config.publicUrl}/setup`.padEnd(55)}│`);
    console.log('  └──────────────────────────────────────────────────────────────┘');
    console.log('');
  }

  const shutdown = async (signal: string) => {
    console.log(`[instance] ${signal}: shutting down`);
    await app.close();
    await db.end();
    await trust.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
  void (app as unknown as { announceUpdate(): Promise<void> }).announceUpdate();
  const { checkBackups } = app as unknown as { checkBackups(): Promise<void> };
  setInterval(() => void checkBackups(), 3_600_000).unref();
}

main(process.argv[2] ?? 'start').catch((err) => {
  console.error('[instance] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});

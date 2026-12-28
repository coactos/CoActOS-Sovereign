/** Standalone control-plane entry point. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { openDb } from './db.js';
import { buildApp } from './app.js';
import { agentsTokenFor } from './agents.js';
import { makeDestroyer, makeEdgeSyncer, makeProvisioner, makeUpdateHost, makeUpgrader, type ProvisionerIO } from './provision.js';
import { makeCloudflareDns } from './dns.js';
import { fetchReleases } from './releases.js';
import { PushGateway, readPushKeys } from './push-gateway.js';

const execP = promisify(execFile);

const realIo: ProvisionerIO = {
  async writeFile(path, content) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  },
  async readFile(path) {
    try {
      return await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  },
  async run(cmd, cwd) {
    const { stdout } = await execP('sh', ['-c', cmd], { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  },
  async readSetupCode(project) {
    let last = '';
    // `docker compose up -d init app` returns before `init` finishes seeding the
    // one-time code, so poll briefly instead of racing it.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const { stdout } = await execP('docker', ['compose', '-p', project, 'exec', '-T', 'app', 'cat', '/secrets/setup_code']);
        const code = stdout.trim();
        if (code) return code;
        last = code;
      } catch (e) {
        last = (e as Error).message;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(`setup code not ready after retries (last: ${String(last).slice(0, 120)})`);
  },
};

/** Open a fresh enrollment session for a tenant (relays the instance's /setup/start). */
const openSetup = async (project: string, orgName: string, port: number) => {
  const setupCode = await realIo.readSetupCode(project);
  // Reach the instance on its loopback port (same host) — no DNS or edge needed.
  const res = await fetch(`http://127.0.0.1:${port}/setup/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode, orgName }),
  });
  if (!res.ok) throw new Error(`setup/start failed: ${res.status}`);
  return (await res.json()) as { token: string; enrollUrl: string; expiresAt: string; qrSvg?: string };
};

/** Resend-backed mailer. Until RESEND_API_KEY is set, email is written to this log instead. */
const mailer = process.env.RESEND_API_KEY
  ? async (to: string, subject: string, html: string): Promise<void> => {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.RESEND_API_KEY}` },
        body: JSON.stringify({ from: process.env.CONTROL_MAIL_FROM || 'CoActOS <onboarding@coactos.com>', to: [to], subject, html }),
      });
      if (!res.ok) throw new Error(`resend: ${res.status} ${await res.text()}`);
    }
  : async (to: string, subject: string, html: string): Promise<void> => {
      console.log(`[control] email not sent (no RESEND_API_KEY) to ${to}: ${subject}\n${html}`);
    };

const notifyEmail = process.env.CONTROL_NOTIFY_EMAIL?.trim() || undefined;
console.log(`[control] operator notices: ${notifyEmail ? 'on' : 'off (set CONTROL_NOTIFY_EMAIL)'}`);
console.log(`[control] mailer: ${process.env.RESEND_API_KEY ? 'resend' : 'disabled'}`);

const dns = process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ZONE_ID && process.env.CONTROL_ORIGIN_IP
  ? makeCloudflareDns({
      token: process.env.CLOUDFLARE_API_TOKEN,
      zoneId: process.env.CLOUDFLARE_ZONE_ID,
      ip: process.env.CONTROL_ORIGIN_IP,
    })
  : undefined;
console.log(`[control] dns: ${dns ? 'cloudflare' : 'disabled'}`);

// A wrong key must not stop the dashboard and everything else here.
let push: PushGateway | undefined;
if (process.env.CONTROL_PUSH_KEYS) {
  try {
    push = new PushGateway(readPushKeys(process.env.CONTROL_PUSH_KEYS), { teamId: process.env.CONTROL_APNS_TEAM_ID?.trim(), bundleId: process.env.CONTROL_APNS_BUNDLE_ID?.trim() });
  } catch (e) { console.error('[control] push keys not usable:', (e as Error).message); }
}
console.log(`[control] notifications: iPhone ${push?.sends('apns') ? 'on' : 'off'}, Android ${push?.sends('fcm') ? 'on' : 'off'}`);

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8789);
const dbPath = process.env.CONTROL_DB ?? '/data/control.db';

const db = openDb(dbPath);

// Real provisioning is active only when the operator points it at a host layout.
const provisioner = process.env.CONTROL_INSTANCES_DIR
  ? makeProvisioner(realIo, {
      instancesDir: process.env.CONTROL_INSTANCES_DIR,
      composeFile: process.env.CONTROL_COMPOSE_FILE ?? '../deploy/docker-compose.yml',
      workDir: process.env.CONTROL_WORK_DIR ?? '..',
      directoryUrl: process.env.CONTROL_DIRECTORY_URL,
      controlUrl: process.env.CONTROL_PUBLIC_URL,
    })
  : undefined;

// Edge Caddyfile regen + reload (the shared edge that fronts every tenant).
const edgeSync = process.env.CONTROL_EDGE_CADDYFILE
  ? makeEdgeSyncer(realIo, {
      edgeCaddyfile: process.env.CONTROL_EDGE_CADDYFILE,
      edgeCompose: process.env.CONTROL_EDGE_COMPOSE ?? '../deploy/edge/docker-compose.yml',
      workDir: process.env.CONTROL_WORK_DIR ?? '..',
      certBase: process.env.CONTROL_EDGE_CERT,
      staticFile: process.env.CONTROL_EDGE_STATIC,
    })
  : undefined;

const tenantHost = process.env.CONTROL_INSTANCES_DIR
  ? {
      instancesDir: process.env.CONTROL_INSTANCES_DIR,
      composeFile: process.env.CONTROL_COMPOSE_FILE ?? '../deploy/docker-compose.yml',
      workDir: process.env.CONTROL_WORK_DIR ?? '..',
      directoryUrl: process.env.CONTROL_DIRECTORY_URL,
      controlUrl: process.env.CONTROL_PUBLIC_URL,
      agentsTokenFor: (domain: string) => agentsTokenFor(db, domain),
    }
  : undefined;
const upgrader = tenantHost && makeUpgrader(realIo, tenantHost);
/** The version a tenant's server says it runs, or null when it does not answer. */
const health = async (tenantPort: number): Promise<string | null> => {
  try {
    const res = await fetch(`http://127.0.0.1:${tenantPort}/healthz`, { signal: AbortSignal.timeout(5000) });
    return res.ok ? ((await res.json()) as { version?: string }).version ?? null : null;
  } catch { return null; }
};
const updateHost = tenantHost && makeUpdateHost(realIo, tenantHost, health);

const destroyer = process.env.CONTROL_INSTANCES_DIR
  ? makeDestroyer(realIo, {
      instancesDir: process.env.CONTROL_INSTANCES_DIR,
      composeFile: process.env.CONTROL_COMPOSE_FILE ?? '../deploy/docker-compose.yml',
      workDir: process.env.CONTROL_WORK_DIR ?? '..',
    })
  : undefined;

// Without a token everything here is open to anyone, which is only for trying it out on one's own computer.
if (process.env.CONTROL_PUBLIC_URL?.startsWith('https:') && !process.env.CONTROL_ADMIN_TOKEN) throw new Error('CONTROL_ADMIN_TOKEN is not set.');
const app = buildApp(db, { push, provisioner, edgeSync, setupOpener: openSetup, mailer, notifyEmail, upgrader, updateHost, releases: process.env.CONTROL_RELEASES === 'off' ? undefined : () => fetchReleases(), timeZone: process.env.CONTROL_TIME_ZONE?.trim() || undefined, destroyer, dns, currentVersion: process.env.CONTROL_CURRENT_VERSION, publicUrl: process.env.CONTROL_PUBLIC_URL, pushToken: process.env.CONTROL_PUSH_TOKEN, adminToken: process.env.CONTROL_ADMIN_TOKEN ?? undefined, landingUrl: process.env.CONTROL_LANDING_URL?.trim() || undefined });

const shutdown = (signal: string) => {
  console.log(`[control] ${signal}: shutting down`);
  void app.close().finally(() => { db.close(); process.exit(0); });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await app.listen({ host, port });
console.log(`[control] CoActOS control plane listening on ${host}:${port}`);
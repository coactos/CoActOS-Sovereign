/**
 * Provisioning + upgrading: turn a tenant into a running instance, and move it
 * between releases. Pure generation helpers are exported for testing;
 * `makeProvisioner` / `makeUpgrader` compose them with injected I/O so the real
 * orchestration (see index.ts) and the tests share the same logic.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { TenantRow } from './db.js';
import type { EdgeSyncer, Provisioner, Upgrader } from './types.js';

export interface TenantEnvExtras {
  directoryUrl?: string;
  controlUrl?: string;
  controlToken?: string;
}

/** The per-tenant `.env` consumed by `docker compose --env-file`. */
export function tenantEnvContent(t: Pick<TenantRow, 'domain' | 'project' | 'port' | 'version'>, extras: TenantEnvExtras = {}): string {
  const lines = [
    `# CoActOS-Sovereign tenant: ${t.domain}`,
    `COACTOS_DOMAIN=${t.domain}`,
    `COACTOS_PUBLIC_URL=https://${t.domain}`,
    `COACTOS_VERSION=${t.version}`,
    `COMPOSE_PROJECT_NAME=${t.project}`,
    `APP_PORT=${t.port}`,
  ];
  if (extras.directoryUrl) lines.push(`COACTOS_DIRECTORY_URL=${extras.directoryUrl}`);
  if (extras.controlUrl) lines.push(`COACTOS_CONTROL_URL=${extras.controlUrl}`);
  if (extras.controlToken) lines.push(`COACTOS_CONTROL_TOKEN=${extras.controlToken}`);
  lines.push('');
  return lines.join('\n');
}

/** One edge-Caddy `Host` block routing a domain to its instance's loopback port. */
export function caddyHostBlock(t: Pick<TenantRow, 'domain' | 'port'>, certBase?: string): string {
  const cert = certBase ?? t.domain;
  return [
    `${t.domain} {`,
    '\tencode zstd gzip',
    `\ttls /etc/caddy/certs/${cert}.pem /etc/caddy/certs/${cert}.key`,
    `\treverse_proxy 127.0.0.1:${t.port}`,
    '}',
    '',
  ].join('\n');
}

/** The full edge Caddyfile rendered from all tenants (idempotent, no appending). */
export function edgeCaddyfile(tenants: Array<Pick<TenantRow, 'domain' | 'port'>>, header = '', certBase?: string): string {
  return (header ? header + '\n' : '') + tenants.map((t) => caddyHostBlock(t, certBase)).join('');
}

/** The `coactos://setup` link the founding admin scans on their device. */
export function coactosSetupLink(instanceUrl: string, token: string): string {
  return `coactos://setup?instance=${encodeURIComponent(instanceUrl)}&token=${encodeURIComponent(token)}`;
}

export interface ProvisionerIO {
  writeFile(path: string, content: string): Promise<void>;
  run(cmd: string, cwd: string): Promise<string>;
  readSetupCode(project: string): Promise<string>;
}

export interface HostOpts {
  /** Directory where instances/<tenant>/.env are written. */
  instancesDir: string;
  /** Absolute path to deploy/docker-compose.yml. */
  composeFile: string;
  /** Working directory for `docker compose` (the deploy/ dir). */
  workDir: string;
  /** Public instance directory tenants can opt in to. */
  directoryUrl?: string;
  /** Control-plane URL + push token, sent to tenants for claim/usage pushbacks. */
  controlUrl?: string;
  controlToken?: string;
}

/** The real provisioning steps: .env → `docker compose up` → read setup code → claim link. */
export function makeProvisioner(io: ProvisionerIO, opts: HostOpts): Provisioner {
  return async (t) => {
    const envPath = `${opts.instancesDir}/${t.domain}/.env`;
    await io.writeFile(envPath, tenantEnvContent(t, {
      directoryUrl: opts.directoryUrl, controlUrl: opts.controlUrl, controlToken: opts.controlToken,
    }));
    await io.run(`docker compose -p "${t.project}" -f "${opts.composeFile}" --env-file "${envPath}" up -d init app`, opts.workDir);
    const setupCode = await io.readSetupCode(t.project);
    return { domain: t.domain, setupCode };
  };
}

/** Upgrade a tenant to `version`: rewrite `.env`, then `pull` and recreate. */
export function makeUpgrader(io: Pick<ProvisionerIO, 'writeFile' | 'run'>, opts: HostOpts): Upgrader {
  return async (t, version) => {
    const envPath = `${opts.instancesDir}/${t.domain}/.env`;
    const compose = `-p "${t.project}" -f "${opts.composeFile}" --env-file "${envPath}"`;
    await io.writeFile(envPath, tenantEnvContent({ ...t, version }, {
      directoryUrl: opts.directoryUrl, controlUrl: opts.controlUrl, controlToken: opts.controlToken,
    }));
    await io.run(`docker compose ${compose} pull && docker compose ${compose} up -d`, opts.workDir);
  };
}

/** Tear a tenant down: stop/remove its containers + volumes, then delete its dir. */
export function makeDestroyer(io: Pick<ProvisionerIO, 'run'>, opts: HostOpts): (t: Pick<TenantRow, 'domain' | 'project'>) => Promise<void> {
  return async (t) => {
    const dir = `${opts.instancesDir}/${t.domain}`;
    await io.run(`docker compose -p "${t.project}" -f "${opts.composeFile}" --env-file "${dir}/.env" down -v 2>/dev/null || true`, opts.workDir);
    await io.run(`rm -rf "${dir}"`, opts.workDir);
  };
}

export interface EdgeSyncerOpts {
  edgeCaddyfile: string;
  edgeCompose: string;
  workDir: string;
  header?: string;
  /** A shared cert basename (e.g. `wildcard.coactos.com`) instead of per-domain files. */
  certBase?: string;
  /** A file whose contents are prepended verbatim (static routes: directory, control). */
  staticFile?: string;
}

/** (Re)generate the shared edge Caddyfile from all live tenants and reload Caddy. */
export function makeEdgeSyncer(io: Pick<ProvisionerIO, 'writeFile' | 'run'>, opts: EdgeSyncerOpts): EdgeSyncer {
  return async (tenants) => {
    const staticText = (opts.staticFile && existsSync(opts.staticFile))
      ? readFileSync(opts.staticFile, 'utf8').replace(/\n*$/, '') + '\n'
      : '';
    const header = staticText + (opts.header ? opts.header + '\n' : '');
    await io.writeFile(opts.edgeCaddyfile, edgeCaddyfile(tenants, header, opts.certBase));
    await io.run(`docker compose -f "${opts.edgeCompose}" exec -w /etc/caddy edge caddy reload`, opts.workDir);
  };
}
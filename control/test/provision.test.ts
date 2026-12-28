import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caddyHostBlock, coactosSetupLink, edgeCaddyfile, makeDestroyer, makeEdgeSyncer, makeProvisioner, makeUpgrader, tenantEnvContent, type ProvisionerIO } from '../src/provision.ts';
import type { TenantRow } from '../src/db.ts';

const tenant: TenantRow = {
  domain: 'acme.coactos.com', project: 'coactos-acme', port: 3001, org_name: 'Acme Co-op',
  owner_email: 'a@acme.dev', email_verified: 0, status: 'active', vtn_did: null,
  claimed_at: null, version: '1.0.0', pinned: 0, upgraded_at: null,
  created_at: 0, last_usage: null, last_usage_at: null, claim_key: 'k', token: 'own-token',
};

test('tenantEnvContent has every compose-consumed value', () => {
  const env = tenantEnvContent({ ...tenant, version: '1.2.3' });
  assert.match(env, /COACTOS_DOMAIN=acme\.coactos\.com/);
  assert.match(env, /COACTOS_PUBLIC_URL=https:\/\/acme\.coactos\.com/);
  assert.match(env, /COACTOS_VERSION=1\.2\.3/);
  assert.match(env, /COMPOSE_PROJECT_NAME=coactos-acme/);
  assert.match(env, /APP_PORT=3001/);
});

test('tenantEnvContent includes optional hosted wiring', () => {
  const env = tenantEnvContent({ ...tenant, version: '1.2.3' }, {
    directoryUrl: 'https://directory.coactos.com',
    controlUrl: 'https://control.coactos.com',
    controlToken: 'push-tok',
  });
  assert.match(env, /COACTOS_DIRECTORY_URL=https:\/\/directory\.coactos\.com/);
  assert.match(env, /COACTOS_CONTROL_URL=https:\/\/control\.coactos\.com/);
  assert.match(env, /COACTOS_CONTROL_TOKEN=push-tok/);
});

test('caddy block and the full edge file', () => {
  const block = caddyHostBlock(tenant);
  assert.match(block, /acme\.coactos\.com \{/);
  assert.match(block, /reverse_proxy 127\.0\.0\.1:3001/);
  const file = edgeCaddyfile([tenant], '# header');
  assert.ok(file.startsWith('# header\n'));
  assert.match(file, /acme\.coactos\.com \{/);
});

test('coactosSetupLink URL-encodes the instance', () => {
  assert.equal(coactosSetupLink('https://acme.coactos.com', 'tok-1'), 'coactos://setup?instance=https%3A%2F%2Facme.coactos.com&token=tok-1');
});

test('makeEdgeSyncer writes the full file and reloads caddy', async () => {
  const calls: string[] = [];
  let content = '';
  const syncer = makeEdgeSyncer({
    async writeFile(path, c) { calls.push(`write:${path}`); content = c; },
    async run(cmd) { calls.push(`run:${cmd}`); return ''; },
  }, { edgeCaddyfile: '/opt/coactos/deploy/edge/Caddyfile', edgeCompose: '/opt/coactos/deploy/edge/docker-compose.yml', workDir: '/opt/coactos/deploy/edge', header: '# header' });

  await syncer([tenant]);
  assert.match(content, /# header/);
  assert.match(content, /acme\.coactos\.com \{/);
  assert.equal(calls[0], 'write:/opt/coactos/deploy/edge/Caddyfile');
  assert.match(calls[1], /docker compose -f "\/opt\/coactos\/deploy\/edge\/docker-compose\.yml" exec -w \/etc\/caddy edge caddy reload/);
});

test('makeProvisioner runs the steps in order', async () => {
  const calls: string[] = [];
  let writtenPath = '';
  let writtenContent = '';
  const io: ProvisionerIO = {
    async writeFile(path, content) { writtenPath = path; writtenContent = content; calls.push('writeFile'); },
    async run(cmd) { calls.push(`run:${cmd}`); return 'stdout'; },
    async readSetupCode(project) { calls.push(`readSetupCode:${project}`); return 'SECRET-CODE'; },
  };
  const provisioner = makeProvisioner(io, { instancesDir: '/opt/coactos/instances', composeFile: '/opt/coactos/deploy/docker-compose.yml', workDir: '/opt/coactos/deploy' });

  const result = await provisioner(tenant);
  assert.equal(result.domain, 'acme.coactos.com');
  assert.equal(result.setupCode, 'SECRET-CODE');
  assert.equal(writtenPath, '/opt/coactos/instances/acme.coactos.com/.env');
  assert.match(writtenContent, /COACTOS_DOMAIN=acme\.coactos\.com/);
  assert.match(calls[1], /docker compose -p "coactos-acme"/);
  assert.match(calls[1], /--env-file "\/opt\/coactos\/instances\/acme\.coactos\.com\/\.env"/);
  assert.match(calls[2], /readSetupCode:coactos-acme/);
  assert.equal(calls.length, 3);
});

test('makeUpgrader rewrites the env then pulls up', async () => {
  const calls: string[] = [];
  let content = '';
  const upgrader = makeUpgrader({
    async writeFile(path, c) { calls.push(`write:${path}`); content = c; },
    async run(cmd) { calls.push(`run:${cmd}`); return ''; },
  }, { instancesDir: '/opt/coactos/instances', composeFile: '/opt/coactos/deploy/docker-compose.yml', workDir: '/opt/coactos/deploy' });

  await upgrader(tenant, '1.2.3');
  assert.match(content, /COACTOS_VERSION=1\.2\.3/);
  assert.match(content, /COACTOS_DOMAIN=acme\.coactos\.com/);
  assert.equal(calls[0], 'write:/opt/coactos/instances/acme.coactos.com/.env');
  assert.match(calls[1], /pull && docker compose -p "coactos-acme"/);
});

test('makeDestroyer tears down the project and removes its directory', async () => {
  const calls: string[] = [];
  const destroyer = makeDestroyer({
    async run(cmd) { calls.push(cmd); return ''; },
  }, { instancesDir: '/opt/coactos/instances', composeFile: '/opt/coactos/deploy/docker-compose.yml', workDir: '/opt/coactos/deploy' });

  await destroyer({ domain: 'acme.coactos.com', project: 'coactos-acme' });
  assert.match(calls[0], /docker compose -p "coactos-acme"/);
  assert.match(calls[0], /down -v/);
  assert.match(calls[1], /rm -rf "\/opt\/coactos\/instances\/acme\.coactos\.com"/);
});

test('edge blocks can use a shared wildcard cert', () => {
  const block = caddyHostBlock(tenant, '*.coactos.com');
  assert.match(block, /tls \/etc\/caddy\/certs\/\*\.coactos\.com\.pem/);
  assert.match(block, /reverse_proxy 127\.0\.0\.1:3001/);
});

test('an upgrade keeps what was added to the .env by hand, and puts the agents token in', async () => {
  const files = new Map([['/i/acme.coactos.com/.env', '# note\nCOACTOS_VERSION=1.0.0\nCOACTOS_AI_KEY=abc=1\nCOACTOS_AGENTS_TOKEN=old\n']]);
  const up = makeUpgrader({ writeFile: async (p, c) => { files.set(p, c); }, readFile: async (p) => files.get(p) ?? null, run: async () => '' },
    { instancesDir: '/i', composeFile: '/c', workDir: '/w', agentsTokenFor: (d) => (d === 'acme.coactos.com' ? 'new' : undefined) });
  await up({ domain: 'acme.coactos.com', project: 'coactos-acme', port: 3001 } as never, '1.0.7');
  const env = files.get('/i/acme.coactos.com/.env')!;
  assert.match(env, /^COACTOS_VERSION=1\.0\.7$/m);
  assert.match(env, /^COACTOS_AI_KEY=abc=1$/m);
  assert.deepEqual(env.match(/COACTOS_AGENTS_TOKEN=.*/g), ['COACTOS_AGENTS_TOKEN=new']);
});

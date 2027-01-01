/** Build the Fastify app. Separate from index.ts so tests can inject requests. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import QRCode from 'qrcode';
import type { Db } from './db/sqlite.js';
import type { TrustDb } from './trust/trust-db.js';
import { SetupError, SetupService } from './setup/setup-service.js';
import { setupPage, SETUP_SCRIPT_HASH } from './setup/setup-page.js';
import { MemberService, type AuthedMember } from './identity/member-service.js';
import { AdminService } from './identity/admin-service.js';
import { MembershipRegistry } from './trust/membership-registry.js';
import { DepartureService } from './identity/departure-service.js';
import { MemberIconService } from './identity/member-icon-service.js';
import { renderCardPage } from './identity/card-page.js';
import { DeviceService } from './identity/device-service.js';
import { CircleService } from './circles/circle-service.js';
import { SpaceModuleService } from './circles/space-module-service.js';
import { SkillService } from './circles/skill-service.js';
import { AssetService } from './circles/asset-service.js';
import { WorkboardService } from './circles/workboard-service.js';
import { DocumentService } from './documents/document-service.js';
import { SpaceDirectoryService } from './directory/space-directory-service.js';
import { renderLandingPage, renderNotListedPage } from './directory/landing-page.js';
import { OrgLandingService } from './directory/org-landing-service.js';
import { InstanceListingService } from './directory/instance-listing-service.js';
import { renderOrgLandingPage } from './directory/org-landing-page.js';
import { renderJoinPage } from './directory/join-page.js';
import { PolicyService } from './policy/policy-service.js';
import { RoleService } from './roles/role-service.js';
import { RoleApprovalService } from './roles/role-approval-service.js';
import { GovernanceService } from './governance/governance-service.js';
import { SignatureService } from './signatures/signature-service.js';
import { DecisionService } from './decisions/decision-service.js';
import { VoteService } from './decisions/vote-service.js';
import { TensionService } from './decisions/tension-service.js';
import { AgreementService } from './agreements/agreement-service.js';
import { ChatService } from './chat/chat-service.js';
import type { PushSender } from './push/push.js';
import { NotificationContentBox } from './notifications/content-box.js';
import { EventBus } from './events/event-bus.js';
import { LiveService } from './events/live-service.js';
import { NotificationService } from './notifications/notification-service.js';
import { MeetingService } from './meetings/meeting-service.js';
import { PurposeService } from './purpose/purpose-service.js';
import { MetricsService } from './metrics/metrics-service.js';
import { FinanceService } from './finances/finance-service.js';
import { PaymentService } from './payments/payment-service.js';
import { renderPaymentDonePage } from './payments/done-page.js';
import { AiService } from './ai/ai-service.js';
import { DecisionAssistant } from './ai/decision-assistant.js';
import { ConversationService } from './ai/conversations.js';
import { RelationshipService } from './relationships/relationship-service.js';
import { PersonalSpaceService } from './personal/personal-space-service.js';
import { MemberSkillService } from './personal/member-skill-service.js';
import { MemberProfileService } from './personal/member-profile-service.js';
import { AuditLog } from './audit/audit-log.js';
import { IdentityError } from './identity/member-identity.js';
import { RateLimiter } from './rate-limit.js';
import { readSecret } from './secrets.js';
import { ORG_SCOPE } from '@coactos/client-core/workboards';
import { AgentConnections } from './agents/agent-connections.js';
import { AgentService } from './agents/agent-service.js';
import { registerConnectRoutes } from './agents/connect-routes.js';
import { AgentHostingService } from './agents/agent-hosting.js';
import { AgentTools, type CallNote } from './agents/agent-tools.js';
import type { ControlPlaneConfig } from './control/control-plane.js';
import { HATEFUL, isHateful } from '@coactos/client-core/safety';
import { RecognitionService } from './recognition/recognition-service.js';
import { SafetyService } from './safety/safety-service.js';
import { ServerUpdateService } from './control/server-update.js';
import { BackupStatusService } from './control/backups.js';
import { answerMcp, mcpError } from './agents/mcp.js';
import { NEWEST_APP, OLDEST_APP, VERSION } from '@coactos/client-core/version';

declare module 'fastify' {
  interface FastifyRequest {
    member?: AuthedMember;
    /** Set at the agent door: what to log of this call, or null for nothing. */
    auditNote?: CallNote;
  }
  interface FastifyReply {
    /** On the page where an AI tool signs in: where its form may lead, besides this server. */
    sendsOnTo?: string;
  }
}

export const API_VERSION = 1;
/** All JSON API routes live here, so the web app can own every other path. */
export const API = '/api/v1';
/** The git commit the image was built from (set by the Docker build; null in dev). */
const BUILD_SHA = process.env.COACTOS_GIT_SHA?.trim() || null;

export interface AppDeps {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  domain: string;
  publicUrl: string;
  logger?: boolean;
  /** Per-IP limit on unauthenticated auth endpoints (many members may share one office IP). */
  authRequestsPerMinute?: number;
  /** Built web app (expo export --platform web). Served at the instance's own domain. */
  webDir?: string;
  /** Public instance directory to push an opt-in org listing to (COACTOS_DIRECTORY_URL). */
  directoryUrl?: string;
  /** What the agent service that runs agents for this organization signs in with (COACTOS_AGENTS_TOKEN). */
  agentsToken?: string;
  /** The host of this server, through which its admins update it. */
  control?: ControlPlaneConfig;
  /** Where the backups made next to this server leave word (COACTOS_DATA_DIR). */
  dataDir?: string;
  /** Called when the founding admin claims the instance (push to the control plane). */
  onClaimed?: (info: { domain: string; vtnDid: string }) => void | Promise<void>;
  /** Tells phones whose app is closed that there is something new. Absent = they are not told. */
  push?: PushSender;
  /** A stand-in for Stripe, for tests only. There is no setting for it. */
  stripeApi?: string;
  /** Per-IP limit on API requests per minute (default 600), and per-member limit on changes (default 120). */
  requestsPerMinute?: number;
  writesPerMinute?: number;
  /**
   * Which proxies may set X-Forwarded-For (default: loopback and private networks,
   * i.e. the stack's own Caddy). A public address never can, so clients cannot
   * spoof their IP to get around rate limits.
   */
  trustProxy?: string;
}

/** The words someone wrote, wherever they are in a request. Keys, signatures and encrypted messages are not among them, nor are whole documents, which may have to quote. */
const WRITTEN = new Set(['title', 'name', 'displayName', 'description', 'text', 'body', 'note', 'reason', 'purpose', 'about', 'label', 'question', 'comment', 'value', 'tags', 'options']);
function writtenIn(v: unknown, key = '', depth = 0): string[] {
  if (typeof v === 'string') return WRITTEN.has(key) ? [v] : [];
  if (!v || typeof v !== 'object' || depth > 5) return [];
  return Object.entries(v).flatMap(([k, x]) => writtenIn(x, Array.isArray(v) ? key : k, depth + 1));
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // The instance sits behind the stack's Caddy; only it (a private address) may set the client IP.
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: deps.trustProxy ?? 'loopback, linklocal, uniquelocal', bodyLimit: 256 * 1024, maxParamLength: 4096 });
  const registry = new MembershipRegistry({ db: deps.db, trust: deps.trust, communityKeySecret: () => readSecret(deps.secretsDir, 'community_key_secret') });
  await registry.start();
  const setup = new SetupService({ ...deps, registry });
  const devices = new DeviceService({ db: deps.db, publicUrl: deps.publicUrl, trust: deps.trust });
  const governance = new GovernanceService({ db: deps.db, registry });
  const bus = new EventBus();
  const push = deps.push;
  const box = new NotificationContentBox(readSecret(deps.secretsDir, 'notification_secret'));
  const notifications = new NotificationService({ db: deps.db, bus, push, box, domain: deps.domain });
  const members = new MemberService({
    devices,
    governance,
    db: deps.db,
    trust: deps.trust,
    domain: deps.domain,
    publicUrl: deps.publicUrl,
    sessionSecret: readSecret(deps.secretsDir, 'session_secret'),
    registry,
  });
  const icons = new MemberIconService({ db: deps.db, publicUrl: deps.publicUrl });
  const circles = new CircleService({
    db: deps.db, trust: deps.trust, domain: deps.domain,
    communityKeySecret: readSecret(deps.secretsDir, 'community_key_secret'),
    governance, registry,
  });
  const spaceModules = new SpaceModuleService({ db: deps.db, governance });
  const skills = new SkillService({ db: deps.db, governance });
  const assets = new AssetService({ db: deps.db, governance });
  const approvals = new RoleApprovalService({ db: deps.db, governance, notifications });
  const workboards = new WorkboardService({ db: deps.db, governance, approvals, notifications });
  const documents = new DocumentService({ db: deps.db, governance });
  const signatures = new SignatureService({ db: deps.db, trust: deps.trust });
  const roles = new RoleService({ db: deps.db, governance, signatures, approvals, notifications });
  const agreements = new AgreementService({ db: deps.db, governance, signatures, notifications });
  const chat = new ChatService({ db: deps.db, trust: deps.trust, bus, push, domain: deps.domain });
  const live = new LiveService({ bus, chat, notifications });
  circles.onMemberRemoved = async (circleId, who, by) => {
    await roles.endAllInGroup(circleId, who, by);
    await agreements.recheckGroup(circleId);
    await chat.syncGroup(circleId);
  };
  circles.onMemberAdded = async (circleId, who, by) => {
    await chat.syncGroup(circleId);
    const name = (await deps.db.query('SELECT name FROM app.circles WHERE id = $1', [circleId])).rows[0]?.name ?? 'a group';
    await notifications.notify([who], { kind: 'group.added', title: `You were added to ${name}`, link: `group/${circleId}`, actor: by });
    await agreements.notifyNewSigner(who, circleId);
  };
  const connections = new AgentConnections({ db: deps.db, publicUrl: deps.publicUrl, sessionSecret: readSecret(deps.secretsDir, 'session_secret') });
  const agents = new AgentService({
    db: deps.db, trust: deps.trust, domain: deps.domain, publicUrl: deps.publicUrl,
    sessionSecret: readSecret(deps.secretsDir, 'session_secret'),
    members, governance, signatures, roles, circles, notifications, connections, registry,
  });
  const hosting = new AgentHostingService({ db: deps.db, agents, governance, roles, circles, notifications, publicUrl: deps.publicUrl, sessionSecret: readSecret(deps.secretsDir, 'session_secret'), token: deps.agentsToken });
  const agentTimer = setInterval(() => { void agents.tick().catch((err) => app.log.error(err)); }, 3_600_000);
  agentTimer.unref();
  app.decorate('agents', agents); // tests drive reminders with agents.tick(now)
  members.onJoined = (who) => {
    agreements.notifyNewSigner(who, null);
    return circles.autoAdmitMembers(who, who);
  };
  circles.onAdminInherited = async (circleId, who, by) => {
    const name = (await deps.db.query('SELECT name FROM app.circles WHERE id = $1', [circleId])).rows[0]?.name ?? 'a group';
    await notifications.notify([who], { kind: 'group.added', title: `You are now the admin of ${name}`, body: 'Its only admin left the organization.', link: `group/${circleId}`, actor: by });
  };
  members.onApplied = async (who, name) => {
    const admins = (await deps.db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((r) => r.identity_uuid as string);
    await notifications.notify(admins, { kind: 'org.applied', title: `${name} applied to join`, body: 'Review the application and accept, decline, or ask to meet.', link: 'join-requests' });
  };
  devices.events = {
    linked: async (identityUuid) => chat.devicesChanged(identityUuid),
    revoked: async (identityUuid) => chat.devicesChanged(identityUuid),
  };
  const decisions = new DecisionService({ db: deps.db, governance, signatures, notifications, workboards });
  const votes = new VoteService({ db: deps.db, governance, notifications });
  const tensions = new TensionService({ db: deps.db, governance, decisions, notifications });
  const meetings = new MeetingService({ db: deps.db, governance, notifications, decisions, signatures, publicUrl: deps.publicUrl });
  // Meeting reminders: checked every minute while the instance runs.
  const reminderTimer = setInterval(() => { void meetings.tick().catch((err) => app.log.error(err)); }, 60_000);
  reminderTimer.unref();
  app.decorate('meetings', meetings); // tests drive reminders with meetings.tick(now)
  const purpose = new PurposeService({ db: deps.db, governance, notifications });
  const metrics = new MetricsService({ db: deps.db });
  const finances = new FinanceService({ db: deps.db, governance, approvals });
  const payments = new PaymentService({ db: deps.db, governance, notifications, instanceSecret: readSecret(deps.secretsDir, 'session_secret'), publicUrl: deps.publicUrl, stripeApi: deps.stripeApi });
  const ai = new AiService({ db: deps.db, instanceSecret: readSecret(deps.secretsDir, 'session_secret') });
  const assistant = new DecisionAssistant({ db: deps.db, ai, governance, decisions, purpose, notifications });
  // As in CoActOS, finalizing runs the AI check (when set up) and keeps its summary with the record.
  decisions.setFinalizeGuard((m, id) => assistant.finalizeGuard(m, id));
  const conversations = new ConversationService({ db: deps.db, ai, governance, purpose });
  const admins = new AdminService({ db: deps.db, trust: deps.trust, registry, signatures, notifications });
  const recognition = new RecognitionService({ db: deps.db, notifications });
  circles.onCompleted = (circle, by) => recognition.projectFinished(circle, by);
  const safety = new SafetyService({ db: deps.db, box, chat, notifications, readable: (m, id) => documents.get(m, id) });
  // Leaving, or being removed: what ends, in this order. A group's new admin is found before the rest looks for one.
  const departures = new DepartureService({
    db: deps.db, registry, governance, notifications,
    parts: [
      ['changes of admins', (w) => admins.memberLeft(w.identityUuid)],
      ['conversations', (w) => chat.memberLeft(w.identityUuid)],
      ['AI agents', (w) => agents.memberLeft(w)],
      ['payments', (w) => payments.memberLeft(w.identityUuid, w.displayName)],
      ['group admin duties', (w) => circles.handOver(w.identityUuid, w.by)],
      ['decisions', (w) => decisions.memberLeft(w.identityUuid)],
      ['votes', (w) => votes.memberLeft(w.identityUuid)],
      ['meetings', (w) => meetings.memberLeft(w.identityUuid)],
      ['tasks', (w) => workboards.memberLeft(w.identityUuid)],
      ['roles', (w) => roles.memberLeft(w.identityUuid, w.by, w.reason)],
      ['groups', (w) => circles.removeEverywhere(w.identityUuid, w.by, w.reason)],
      ['agreements', () => agreements.recheckAll()],
    ],
    erase: [['messages', (w) => chat.erase(w.identityUuid)], ['reports', (w) => safety.erase(w.identityUuid)], ['recognition', (w) => recognition.erase(w.identityUuid)]],
  });
  members.beforeReturn = (who) => departures.tick(who);
  const departureTimer = setInterval(() => { void Promise.all([departures.tick(), admins.tick()]).catch((err) => app.log.error(err)); }, 3_600_000);
  departureTimer.unref();
  app.decorate('registry', registry); // tests look at the record itself
  app.decorate('departures', departures); // tests finish an interrupted departure with departures.tick()
  const relationships = new RelationshipService({ db: deps.db, trust: deps.trust.ds, notifications, domain: deps.domain, publicUrl: deps.publicUrl });
  const personalAssets = new PersonalSpaceService({ db: deps.db });
  const memberSkills = new MemberSkillService({ db: deps.db });
  const memberProfiles = new MemberProfileService({ db: deps.db, notifications });
  const audit = new AuditLog({ db: deps.db });
  const agentTools = new AgentTools({
    db: deps.db, governance, notifications, roles, approvals, workboards, documents, spaceModules, decisions, tensions, agreements, finances, purpose, meetings, metrics,
    onUnexpected: (err) => app.log.error(err),
  });
  // A community's rules live on the stack (catalog + bindings); this reads and sets them.
  const policy = new PolicyService({ db: deps.db, trust: deps.trust, governance });
  const spaceDirectory = new SpaceDirectoryService({
    db: deps.db, trust: deps.trust, policy, gov: governance, registry,
    domain: deps.domain, instanceUrl: deps.publicUrl,
    keySecret: readSecret(deps.secretsDir, 'community_key_secret'),
  });
  const orgLanding = new OrgLandingService({ db: deps.db });
  const instanceListing = new InstanceListingService({
    db: deps.db, trust: deps.trust, publicUrl: deps.publicUrl,
    keySecret: readSecret(deps.secretsDir, 'community_key_secret'),
    directoryUrl: deps.directoryUrl,
  });
  // An accepted petition admits the person exactly as an admin adding them would.
  spaceDirectory.onMemberAdded = circles.onMemberAdded;
  const pruneTimer = setInterval(() => { void Promise.all([audit.prune(), agentTools.prune()]).catch((err) => app.log.error(err)); }, 6 * 3_600_000);
  pruneTimer.unref();
  app.addHook('onClose', async () => { clearInterval(reminderTimer); clearInterval(pruneTimer); clearInterval(agentTimer); clearInterval(departureTimer); });
  // Audit: changes and sign-in attempts, after the response (bodies are never stored).
  app.addHook('onResponse', async (req, reply) => {
    const member = (req as { member?: AuthedMember }).member;
    const route = req.routeOptions?.url;
    if (!audit.wants(req.method, route, Boolean(member)) || req.auditNote === null) return;
    const params = { ...(req.params ?? {}), ...req.auditNote?.params } as Record<string, unknown>;
    let identityUuid = member?.identityUuid ?? null;
    const did = (req as { auditDid?: unknown }).auditDid;
    if (!identityUuid && typeof did === 'string') {
      if (reply.statusCode < 400) {
        identityUuid = (await deps.db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [did]).catch(() => null))?.rows[0]?.identity_uuid ?? null;
      } else {
        params.claimedDid = did.slice(0, 120);
      }
    }
    await audit.record({
      identityUuid, deviceId: member?.deviceId ?? null, ip: req.ip, method: req.method, route, params, status: req.auditNote?.status ?? reply.statusCode,
    }).catch((err) => app.log.error(err));
  });
  // Per-IP limits on unauthenticated endpoints that do crypto or DB work.
  const authLimiter = new RateLimiter(deps.authRequestsPerMinute ?? 120, 60_000);
  const lookupLimiter = new RateLimiter(20, 60_000);
  const setupLimiter = new RateLimiter(10, 60_000);
  const apiLimiter = new RateLimiter(deps.requestsPerMinute ?? 600, 60_000);
  const writeLimiter = new RateLimiter(deps.writesPerMinute ?? 120, 60_000);
  const limit = (limiter: RateLimiter) => async (req: { ip: string }) => {
    if (!limiter.take(req.ip)) throw new IdentityError('Too many requests. Wait a minute and try again.', 429);
  };
  const requireMember = async (req: { method: string; url: string; body?: unknown; headers: { authorization?: string }; member?: AuthedMember }) => {
    req.member = await members.authenticate(req.headers.authorization);
    if (req.method !== 'GET' && !writeLimiter.take(req.member.identityUuid)) {
      throw new IdentityError('You are making changes very quickly. Wait a minute and try again.', 429);
    }
    // What others will read. Reports have to be able to quote.
    if (req.method !== 'GET' && !req.url.startsWith(`${API}/safety/`) && writtenIn(req.body).some(isHateful)) throw new IdentityError(HATEFUL, 422);
  };
  /** The agent door: only an AI agent's own token, and only while it may act. */
  const requireAgent = async (req: { method: string; headers: { authorization?: string }; member?: AuthedMember }) => {
    req.member = await agents.authenticate(req.headers.authorization);
    if (req.method !== 'GET' && !writeLimiter.take(req.member.identityUuid)) {
      throw new IdentityError('Too many changes. Wait a minute and try again.', 429);
    }
  };
  // Every API call counts toward a per-IP limit (long polls included: one per 25 s).
  app.addHook('onRequest', async (req) => {
    if (/^\/(api|oauth|mcp)\b/.test(req.url) && !apiLimiter.take(req.ip)) throw new IdentityError('Too many requests. Wait a minute and try again.', 429);
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof SetupError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof IdentityError) return reply.status(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Internal error' });
  });

  const https = deps.publicUrl.startsWith('https://');
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    // An AI tool may open the sign-in page in a window of its own and wait for it to come back.
    reply.header('cross-origin-opener-policy', reply.sendsOnTo ? 'unsafe-none' : 'same-origin');
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
    if (https) reply.header('strict-transport-security', 'max-age=31536000');
    // Pages: only this instance's own scripts (the setup page's one inline script by hash);
    // styles inline (react-native-web); data from this instance only; never framed.
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      reply.header('content-security-policy', [
        "default-src 'self'", `script-src 'self' ${SETUP_SCRIPT_HASH}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:",
        "connect-src 'self'", "font-src 'self' data:", "object-src 'none'", "base-uri 'none'", `form-action 'self'${reply.sendsOnTo ? ` ${reply.sendsOnTo}` : ''}`, "frame-ancestors 'none'",
      ].join('; '));
    }
  });

  app.get('/healthz', { logLevel: 'warn' }, async () => {
    await deps.db.query('SELECT 1');
    await deps.trust.ds.get('SELECT 1');
    return { ok: true, version: VERSION, gitSha: BUILD_SHA };
  });

  // Discovery document the app reads first when given an instance URL.
  app.get('/.well-known/coactos', async () => {
    const info = await setup.instance();
    return {
      service: 'coactos-instance',
      apiVersion: API_VERSION,
      version: VERSION,
      oldestApp: OLDEST_APP,
      newestApp: NEWEST_APP,
      gitSha: BUILD_SHA,
      domain: deps.domain,
      publicUrl: deps.publicUrl,
      configured: Boolean(info),
      orgName: info?.orgName ?? null,
      vtnDid: info?.vtnDid ?? null,
      // What it signs its directory listing with. Never a reason for this page to fail: the app depends on it.
      issuerDid: info ? await instanceListing.issuerDid().catch(() => null) : null,
    };
  });

  // ── CORS ─────────────────────────────────────────────────────────────────
  // The device shell serves the app at capacitor://localhost and fetches this
  // instance cross-origin; the plain web app is same-origin. Reflect the request
  // origin (API auth is by bearer token, so this widens no access) and answer the
  // browser's OPTIONS preflight.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
      // Reflect the client's requested headers (as we do the origin): the shell's
      // WKWebView sends a non-simple request (a dev tunnel's opt-out header), which
      // triggers a preflight; bearer-token auth means allowing these widens no access.
      reply.header('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? 'Content-Type, Authorization');
      reply.header('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return reply.code(204).send();
  });

  // ── web app ─────────────────────────────────────────────────────────────
  const webDir = deps.webDir && existsSync(join(deps.webDir, 'index.html')) ? deps.webDir : null;
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      wildcard: false, // one route per built file; unknown paths fall through to the app shell below
      index: false,
      setHeaders: (res, path) => {
        // Hashed bundles never change; everything else is revalidated.
        res.header('cache-control', path.includes('/_expo/static/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  // index.html gets `no-cache` from setHeaders above: always revalidated, so new releases load at once.
  const sendWebApp = (reply: { sendFile: (f: string) => unknown }) => reply.sendFile('index.html');

  // The organization's landing page: who they are, how to join, and a "Log in" link
  // into the QR sign-in page. Server-rendered so the domain works for anyone.
  app.get('/', async (_req, reply) => {
    const cfg = await orgLanding.get();
    if (!cfg) return reply.redirect('/setup');
    return reply.type('text/html').header('cache-control', 'no-cache').send(renderOrgLandingPage(cfg));
  });

  // A tiny same-origin helper for the landing page's "Copy" button (CSP allows 'self' only).
  app.get('/landing.js', async (_req, reply) => {
    return reply.type('application/javascript; charset=utf-8').send(`
document.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-copy]');
  if (!btn) return;
  var el = document.getElementById(btn.getAttribute('data-copy'));
  if (!el) return;
  var text = (el.textContent || '').trim();
  var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1500); };
  var select = function () { var r = document.createRange(); r.selectNodeContents(el); var s = window.getSelection(); if (s) { s.removeAllRanges(); s.addRange(r); } done(); };
  if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, select); } else { select(); }
});
`);
  });

  // The uploaded landing-page logo, served from the instance (no external dependency).
  app.get('/org-logo', async (_req, reply) => {
    const logo = await orgLanding.logoBytes();
    if (!logo) return reply.status(404).send();
    return reply.type(logo.mime).header('cache-control', 'public, max-age=3600').send(logo.data);
  });

  // A member's uploaded picture: its name is random, and only members are told it.
  app.get<{ Params: { id: string } }>('/member-picture/:id', async (req, reply) => {
    const picture = await icons.pictureBytes(req.params.id);
    if (!picture) return reply.status(404).send();
    return reply.type(picture.mime).header('cache-control', 'private, max-age=31536000, immutable').send(picture.data);
  });
  // The membership card someone is showing right now.
  app.get<{ Params: { id: string } }>('/card/:id', { preHandler: limit(authLimiter) }, async (req, reply) => {
    const card = await icons.card(req.params.id);
    return reply.status(card ? 200 : 404).type('text/html; charset=utf-8').header('cache-control', 'no-store')
      .send(renderCardPage(card, new URL(deps.publicUrl).host));
  });

  // Where Stripe's page sends people back to. It proves nothing, so it promises nothing.
  app.get<{ Querystring: { ok?: string } }>('/payments/done', async (req, reply) =>
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(renderPaymentDonePage(req.query.ok === '1')));

  // ── open join and apply ──────────────────────────────────────────────────
  app.get('/join', { preHandler: limit(authLimiter) }, async (_req, reply) => {
    const cfg = await orgLanding.get();
    if (!cfg || cfg.joinButton !== 'join') return reply.redirect('/');
    const ticket = await members.startJoinTicket('join').catch(() => null);
    if (!ticket) return reply.redirect('/');
    const qrSvg = await QRCode.toString(ticket.joinUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    return reply.type('text/html').header('cache-control', 'no-store').send(renderJoinPage({ orgName: cfg.orgName, mode: 'join', qrSvg, joinUrl: ticket.joinUrl }));
  });

  app.get('/apply', { preHandler: limit(authLimiter) }, async (_req, reply) => {
    const cfg = await orgLanding.get();
    if (!cfg || cfg.joinButton !== 'apply') return reply.redirect('/');
    const ticket = await members.startJoinTicket('apply').catch(() => null);
    if (!ticket) return reply.redirect('/');
    const qrSvg = await QRCode.toString(ticket.joinUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    return reply.type('text/html').header('cache-control', 'no-store').send(renderJoinPage({ orgName: cfg.orgName, mode: 'apply', qrSvg, joinUrl: ticket.joinUrl }));
  });

  // A listed Space's landing page: server-rendered, so the link works for anyone —
  // someone who has never opened the app, a search engine, another directory (P10).
  // `:space` is the Space's DID (what a directory elsewhere would know) or, on the
  // instance that hosts it, its shorter id.
  app.get<{ Params: { space: string } }>('/s/:space', async (req, reply) => {
    const view = await spaceDirectory.landing(req.params.space).catch(() => null);
    if (!view) return reply.status(404).type('text/html').header('cache-control', 'no-store').send(renderNotListedPage(deps.domain));
    return reply.type('text/html').header('cache-control', 'public, max-age=60').send(renderLandingPage(view));
  });

  

  // Client-side routes of the web app (e.g. /org/…, /link) get the app shell.
  app.setNotFoundHandler(async (req, reply) => {
    const wantsHtml = req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html');
    if (wantsHtml && webDir && (await setup.instance())) return sendWebApp(reply);
    return reply.status(404).send({ error: 'Not found' });
  });

  app.get('/setup', async (_req, reply) => {
    if (await setup.instance()) return reply.redirect('/');
    return reply.type('text/html').header('cache-control', 'no-store').send(setupPage(deps.domain));
  });

  app.post<{ Body: { setupCode?: string; orgName?: string } }>('/setup/start', { preHandler: limit(setupLimiter) }, async (req) => {
    const { token, enrollUrl, expiresAt } = await setup.start(req.body?.setupCode, req.body?.orgName);
    const qrSvg = await QRCode.toString(enrollUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    return { token, enrollUrl, expiresAt, qrSvg };
  });

  app.get<{ Querystring: { token?: string } }>('/setup/status', { preHandler: limit(authLimiter) }, async (req) => setup.status(req.query.token));

  // Device-facing endpoints.
  app.get<{ Querystring: { token?: string } }>(`${API}/setup/challenge`, { preHandler: limit(authLimiter) }, async (req) => setup.challenge(req.query.token));
  app.post<{ Body: Record<string, unknown> }>(`${API}/setup/enroll`, { preHandler: limit(authLimiter) }, async (req) => setup.enroll(req.body ?? {}));

  // ── joining & sign-in ───────────────────────────────────────────────────
  app.post<{ Body: { did?: string } }>(`${API}/auth/challenge`, { preHandler: limit(authLimiter) }, async (req) =>
    members.challenge(req.body?.did));
  app.post<{ Body: Record<string, unknown> }>(`${API}/auth/login`, { preHandler: limit(authLimiter) }, async (req) => {
    // For the audit log: who signed in (verified on success), or who the attempt claimed to be.
    (req as { auditDid?: unknown }).auditDid = req.body?.did;
    return members.login(req.body ?? {});
  });
  app.get<{ Querystring: { token?: string } }>(`${API}/invites/info`, { preHandler: limit(authLimiter) }, async (req) =>
    members.inviteInfo(req.query.token));
  app.post<{ Body: Record<string, unknown> }>(`${API}/join`, { preHandler: limit(authLimiter) }, async (req) => {
    const joined = await members.join(req.body ?? {});
    (req as { auditDid?: unknown }).auditDid = joined.did;
    return joined;
  });
  app.get<{ Querystring: { token?: string } }>(`${API}/join/info`, { preHandler: limit(authLimiter) }, async (req) =>
    members.joinInfo(String(req.query.token ?? '')));
  app.post<{ Body: Record<string, unknown> }>(`${API}/apply`, { preHandler: limit(authLimiter) }, async (req) => members.apply(req.body ?? {}));
  app.get(`${API}/org/join-requests`, { preHandler: requireMember }, async (req) => members.joinRequests(req.member!));
  app.post<{ Params: { id: string } }>(`${API}/org/join-requests/:id/accept`, { preHandler: requireMember }, async (req) => {
    const out = await members.acceptJoinRequest(req.member!, req.params.id);
    if (out.requesterUuid) await notifications.notify([out.requesterUuid], { kind: 'org.accepted', title: 'Your application was accepted', body: 'You are now a member of this organization. Sign in to see it.', link: 'my-profile' });
    return { accepted: true };
  });
  app.post<{ Params: { id: string } }>(`${API}/org/join-requests/:id/decline`, { preHandler: requireMember }, async (req) => members.declineJoinRequest(req.member!, req.params.id));
  app.post<{ Params: { id: string } }>(`${API}/org/join-requests/:id/meeting`, { preHandler: requireMember }, async (req) => members.requestMeeting(req.member!, req.params.id));

  // ── members (signed in) ─────────────────────────────────────────────────
  app.get(`${API}/me`, { preHandler: requireMember }, async (req) => ({ ...await members.me(req.member!), recognition: { waiting: await recognition.count(req.member!) } }));
  app.get(`${API}/org/members`, { preHandler: requireMember }, async () => members.members());
  app.post<{ Body: { maxUses?: number; expiresInDays?: number } }>(`${API}/invites`, { preHandler: requireMember }, async (req) =>
    members.createInvite(req.member!, req.body ?? {}));
  app.patch<{ Body: { displayName?: string } }>(`${API}/me`, { preHandler: requireMember }, async (req) =>
    members.updateProfile(req.member!, req.body ?? {}));
  app.get(`${API}/org/people`, { preHandler: requireMember }, async () => members.people());
  app.put<{ Body: Record<string, unknown> }>(`${API}/me/icon`, { preHandler: requireMember, bodyLimit: 3 * 1024 * 1024 }, async (req) =>
    icons.set(req.member!, req.body ?? {}));
  app.post(`${API}/me/card`, { preHandler: requireMember }, async (req) => icons.present(req.member!));
  app.get(`${API}/me/credentials`, { preHandler: requireMember }, async (req) => members.myCredentials(req.member!));
  app.get<{ Params: { did: string } }>(`${API}/org/members/:did`, { preHandler: requireMember }, async (req) =>
    members.member(req.params.did));
  // Leaving: what would happen, removing someone, and leaving yourself.
  app.get<{ Params: { did: string } }>(`${API}/org/members/:did/departure`, { preHandler: requireMember }, async (req) =>
    departures.preview(req.member!, req.params.did));
  app.post<{ Params: { did: string } }>(`${API}/org/members/:did/remove`, { preHandler: requireMember }, async (req) =>
    departures.remove(req.member!, req.params.did));
  app.get(`${API}/org/former-members`, { preHandler: requireMember }, async (req) => departures.former(req.member!));
  app.post<{ Params: { did: string } }>(`${API}/org/former-members/:did/erase`, { preHandler: requireMember }, async (req) =>
    departures.erase(req.member!, req.params.did));
  app.post<{ Body: { erase?: unknown } | null }>(`${API}/me/leave`, { preHandler: requireMember }, async (req) => departures.leave(req.member!, req.body?.erase === true));
  // Recognizing what someone did for finished work.
  app.get(`${API}/recognition`, { preHandler: requireMember }, async (req) => recognition.desk(req.member!));
  app.post<{ Body: Record<string, unknown> }>(`${API}/recognition`, { preHandler: requireMember }, async (req) => recognition.recognize(req.member!, req.body ?? {}));
  app.post<{ Params: { id: string } }>(`${API}/recognition/:id/agree`, { preHandler: requireMember }, async (req) => { await recognition.agree(req.member!, req.params.id); return { ok: true }; });
  app.put<{ Params: { id: string }; Body: { hidden?: unknown } | null }>(`${API}/recognition/:id/hidden`, { preHandler: requireMember }, async (req) => { await recognition.setHidden(req.member!, req.params.id, req.body?.hidden === true); return { ok: true }; });
  app.delete<{ Params: { id: string } }>(`${API}/recognition/:id`, { preHandler: requireMember }, async (req) => { await recognition.remove(req.member!, req.params.id); return { ok: true }; });
  app.get<{ Params: { did: string } }>(`${API}/org/members/:did/recognition`, { preHandler: requireMember }, async (req) => recognition.of(req.member!, req.params.did));
  // Blocking someone, and reports to the admins.
  app.get(`${API}/safety`, { preHandler: requireMember }, async (req) => safety.view(req.member!));
  app.put<{ Params: { did: string } }>(`${API}/safety/blocked/:did`, { preHandler: requireMember }, async (req) => { req.auditNote = null; return safety.setBlocked(req.member!, req.params.did, true); });
  app.delete<{ Params: { did: string } }>(`${API}/safety/blocked/:did`, { preHandler: requireMember }, async (req) => { req.auditNote = null; return safety.setBlocked(req.member!, req.params.did, false); });
  app.post<{ Body: Record<string, unknown> }>(`${API}/safety/reports`, { preHandler: requireMember }, async (req) => {
    // The admin it is about can read the log too.
    req.auditNote = null;
    return safety.report(req.member!, req.body ?? {});
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(`${API}/safety/reports/:id/close`, { preHandler: requireMember }, async (req) => safety.close(req.member!, req.params.id, req.body ?? {}));
  // Who the admins are, proposed changes to that, and the record of memberships.
  app.get(`${API}/org/admins`, { preHandler: requireMember }, async (req) => admins.list(req.member!));
  app.post<{ Body: Record<string, unknown> }>(`${API}/org/admins/changes`, { preHandler: requireMember }, async (req) => admins.start(req.member!, req.body ?? {}));
  app.get<{ Params: { id: string } }>(`${API}/org/admins/changes/:id`, { preHandler: requireMember }, async (req) => admins.get(req.member!, req.params.id));
  app.post<{ Params: { id: string } }>(`${API}/org/admins/changes/:id/approve`, { preHandler: requireMember }, async (req) => admins.approve(req.member!, req.params.id));
  app.post<{ Params: { id: string }; Body: { vrc?: unknown } }>(`${API}/org/admins/changes/:id/accept`, { preHandler: requireMember }, async (req) => admins.accept(req.member!, req.params.id, req.body ?? {}));
  app.post<{ Params: { id: string } }>(`${API}/org/admins/changes/:id/decline`, { preHandler: requireMember }, async (req) => admins.decline(req.member!, req.params.id));
  app.post<{ Params: { id: string } }>(`${API}/org/admins/changes/:id/withdraw`, { preHandler: requireMember }, async (req) => admins.withdraw(req.member!, req.params.id));
  app.get<{ Querystring: { circleId?: string; before?: string } }>(`${API}/org/membership-log`, { preHandler: requireMember }, async (req) => admins.record(req.member!, req.query));
  app.get(`${API}/org/landing`, { preHandler: requireMember }, async () => orgLanding.get());
  app.put<{ Body: Record<string, unknown> }>(`${API}/org/landing`, { preHandler: requireMember }, async (req) =>
    orgLanding.update(req.member!, req.body ?? {}));
  app.put<{ Body: { data?: string; mime?: string } }>(`${API}/org/logo`, { preHandler: requireMember, bodyLimit: 8 * 1024 * 1024 }, async (req) =>
    orgLanding.setLogoUpload(req.member!, { data: req.body?.data, mime: req.body?.mime }));
  app.put<{ Body: { url?: string } }>(`${API}/org/logo/url`, { preHandler: requireMember }, async (req) =>
    orgLanding.setLogoUrl(req.member!, { url: req.body?.url }));
  app.delete(`${API}/org/logo`, { preHandler: requireMember }, async (req) => orgLanding.removeLogo(req.member!));
  // ── the public instance directory (opt-in org listing) ────────────────────
  app.get(`${API}/org/directory-listing`, { preHandler: requireMember }, async () => instanceListing.view());
  app.post(`${API}/org/directory-listing`, { preHandler: requireMember }, async (req) => instanceListing.publish(req.member!));
  app.delete(`${API}/org/directory-listing`, { preHandler: requireMember }, async (req) => instanceListing.unlist(req.member!));

  // ── teams & projects ────────────────────────────────────────────────────
  type Id = { Params: { id: string } };
  app.get<{ Querystring: { archived?: string } }>(`${API}/circles`, { preHandler: requireMember }, async (req) =>
    circles.list(req.member!, { includeArchived: req.query.archived === '1' }));
  app.post<{ Body: Record<string, unknown> }>(`${API}/circles`, { preHandler: requireMember }, async (req) =>
    circles.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/circles/:id`, { preHandler: requireMember }, async (req) => circles.get(req.member!, req.params.id));
  app.patch<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id`, { preHandler: requireMember }, async (req) =>
    circles.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/circles/:id/archive`, { preHandler: requireMember }, async (req) => circles.archive(req.member!, req.params.id));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/members`, { preHandler: requireMember }, async (req) =>
    circles.addMember(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { did?: string } }>(`${API}/circles/:id/members/remove`, { preHandler: requireMember }, async (req) =>
    circles.removeMember(req.member!, req.params.id, String(req.body?.did ?? '')));
  app.post<Id & { Body: { did?: string; isAdmin?: boolean } }>(`${API}/circles/:id/admins`, { preHandler: requireMember }, async (req) =>
    circles.setAdmin(req.member!, req.params.id, String(req.body?.did ?? ''), req.body?.isAdmin === true));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/formalize`, { preHandler: requireMember }, async (req) =>
    circles.formalize(req.member!, req.params.id, req.body ?? {}));
  app.get<Id>(`${API}/circles/:id/modules`, { preHandler: requireMember }, async (req) =>
    spaceModules.view(req.member!, req.params.id));
  // A Space's skills and assets (D-34), gated by the `skills` / `assets` modules.
  app.get<Id>(`${API}/circles/:id/skills`, { preHandler: requireMember }, async (req) =>
    skills.list(req.member!, req.params.id));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/skills`, { preHandler: requireMember }, async (req) =>
    skills.create(req.member!, req.params.id, req.body ?? {}));
  // Older apps set a level inside a Space here; it is now the person's own (PUT /me/skills).
  app.put(`${API}/circles/:id/skills/:skillId/members/:memberUuid`, { preHandler: requireMember }, async () => {
    throw new IdentityError('Skills are now yours: record them in your Personal Space on your phone. Update the app if you do not see them there.', 410);
  });
  app.get<Id>(`${API}/circles/:id/assets`, { preHandler: requireMember }, async (req) =>
    assets.list(req.member!, req.params.id));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/assets`, { preHandler: requireMember }, async (req) =>
    assets.create(req.member!, req.params.id, req.body ?? {}));
  app.patch<{ Params: { id: string; assetId: string } } & { Body: Record<string, unknown> }>(`${API}/circles/:id/assets/:assetId`, { preHandler: requireMember }, async (req) =>
    assets.update(req.member!, req.params.id, req.params.assetId, req.body ?? {}));
  app.delete<{ Params: { id: string; assetId: string } }>(`${API}/circles/:id/assets/:assetId`, { preHandler: requireMember }, async (req) =>
    assets.remove(req.member!, req.params.id, req.params.assetId));
  app.post<{ Params: { id: string; assetId: string } } & { Body: Record<string, unknown> }>(`${API}/circles/:id/assets/:assetId/versions`, { preHandler: requireMember }, async (req) =>
    assets.addVersion(req.member!, req.params.id, req.params.assetId, req.body ?? {}));
  // A group's workboards and tasks (D-34) — multiple boards per team/project, member-writable.
  type Board = { Params: { id: string; boardId: string } };
  /** Boards and tasks belong to a circle, or to the organization itself under the id `org`. */
  const boardScope = (id: string) => (id === ORG_SCOPE ? null : id);
  type TaskId = { Params: { id: string; taskId: string } };
  app.get<Id>(`${API}/circles/:id/workboards`, { preHandler: requireMember }, async (req) =>
    workboards.list(req.member!, boardScope(req.params.id)));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/workboards`, { preHandler: requireMember }, async (req) =>
    workboards.create(req.member!, boardScope(req.params.id), req.body ?? {}));
  app.get<Board>(`${API}/circles/:id/workboards/:boardId`, { preHandler: requireMember }, async (req) =>
    workboards.get(req.member!, boardScope(req.params.id), req.params.boardId));
  app.patch<Board & { Body: Record<string, unknown> }>(`${API}/circles/:id/workboards/:boardId`, { preHandler: requireMember }, async (req) =>
    workboards.update(req.member!, boardScope(req.params.id), req.params.boardId, req.body ?? {}));
  app.delete<Board>(`${API}/circles/:id/workboards/:boardId`, { preHandler: requireMember }, async (req) =>
    workboards.remove(req.member!, boardScope(req.params.id), req.params.boardId));
  app.post<Board & { Body: Record<string, unknown> }>(`${API}/circles/:id/workboards/:boardId/tasks`, { preHandler: requireMember }, async (req) =>
    workboards.addToBoard(req.member!, boardScope(req.params.id), req.params.boardId, req.body ?? {}));
  app.put<Board & TaskId & { Body: Record<string, unknown> }>(`${API}/circles/:id/workboards/:boardId/tasks/:taskId/move`, { preHandler: requireMember }, async (req) =>
    workboards.moveOnBoard(req.member!, boardScope(req.params.id), req.params.boardId, req.params.taskId, req.body ?? {}));
  app.delete<Board & TaskId>(`${API}/circles/:id/workboards/:boardId/tasks/:taskId`, { preHandler: requireMember }, async (req) =>
    workboards.removeFromBoard(req.member!, boardScope(req.params.id), req.params.boardId, req.params.taskId));
  app.get<Id>(`${API}/circles/:id/tasks`, { preHandler: requireMember }, async (req) =>
    workboards.listTasks(req.member!, boardScope(req.params.id)));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/tasks`, { preHandler: requireMember }, async (req) =>
    workboards.createTask(req.member!, boardScope(req.params.id), req.body ?? {}));
  app.get<TaskId>(`${API}/circles/:id/tasks/:taskId`, { preHandler: requireMember }, async (req) =>
    workboards.task(req.member!, boardScope(req.params.id), req.params.taskId));
  app.patch<TaskId & { Body: Record<string, unknown> }>(`${API}/circles/:id/tasks/:taskId`, { preHandler: requireMember }, async (req) =>
    workboards.updateTask(req.member!, boardScope(req.params.id), req.params.taskId, req.body ?? {}));
  app.post<TaskId>(`${API}/circles/:id/tasks/:taskId/archive`, { preHandler: requireMember }, async (req) =>
    workboards.archiveTask(req.member!, boardScope(req.params.id), req.params.taskId, true));
  app.post<TaskId>(`${API}/circles/:id/tasks/:taskId/unarchive`, { preHandler: requireMember }, async (req) =>
    workboards.archiveTask(req.member!, boardScope(req.params.id), req.params.taskId, false));
  app.delete<TaskId>(`${API}/circles/:id/tasks/:taskId`, { preHandler: requireMember }, async (req) =>
    workboards.removeTask(req.member!, boardScope(req.params.id), req.params.taskId));
  app.get<TaskId>(`${API}/circles/:id/tasks/:taskId/comments`, { preHandler: requireMember }, async (req) =>
    workboards.comments(req.member!, boardScope(req.params.id), req.params.taskId));
  app.post<TaskId & { Body: { content?: unknown } }>(`${API}/circles/:id/tasks/:taskId/comments`, { preHandler: requireMember }, async (req) =>
    workboards.comment(req.member!, boardScope(req.params.id), req.params.taskId, req.body ?? {}));
  app.delete<{ Params: { id: string; taskId: string; commentId: string } }>(`${API}/circles/:id/tasks/:taskId/comments/:commentId`, { preHandler: requireMember }, async (req) =>
    workboards.removeComment(req.member!, boardScope(req.params.id), req.params.taskId, req.params.commentId));
  app.get<Id>(`${API}/circles/:id/decision-log`, { preHandler: requireMember }, async (req) =>
    workboards.decisionLog(req.member!, boardScope(req.params.id)));
  app.post<TaskId & { Body: Record<string, unknown> }>(`${API}/circles/:id/tasks/:taskId/board`, { preHandler: requireMember }, async (req) =>
    workboards.moveToBoard(req.member!, boardScope(req.params.id), req.params.taskId, req.body ?? {}));
  app.get(`${API}/me/workboards`, { preHandler: requireMember }, async (req) => workboards.boardsFor(req.member!));
  // A group's documents (D-34) — co-edited by its members, gated by the `documents` module.
  type Doc = { Params: { id: string; docId: string } };
  app.get<Id>(`${API}/circles/:id/documents`, { preHandler: requireMember }, async (req) =>
    documents.listGroup(req.member!, req.params.id));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/documents`, { preHandler: requireMember }, async (req) =>
    documents.create(req.member!, req.params.id, req.body ?? {}));
  app.get<Doc>(`${API}/circles/:id/documents/:docId`, { preHandler: requireMember }, async (req) =>
    documents.get(req.member!, req.params.docId));
  app.patch<Doc & { Body: Record<string, unknown> }>(`${API}/circles/:id/documents/:docId`, { preHandler: requireMember }, async (req) =>
    documents.update(req.member!, req.params.docId, req.body ?? {}));
  app.delete<Doc>(`${API}/circles/:id/documents/:docId`, { preHandler: requireMember }, async (req) =>
    documents.remove(req.member!, req.params.docId));
  app.get<Doc>(`${API}/circles/:id/documents/:docId/events`, { preHandler: requireMember }, async (req) =>
    documents.events(req.member!, req.params.docId));
  // Personal documents live on the phone. Ones an earlier app wrote here stay readable by their owner (and removable), so that the phone can copy them.
  type OwnDoc = { Params: { docId: string } };
  app.get(`${API}/me/documents`, { preHandler: requireMember }, async (req) => documents.listPersonal(req.member!));
  app.post(`${API}/me/documents`, { preHandler: requireMember }, async () => {
    throw new IdentityError('Your personal documents now stay on your phone. Update the app.', 410);
  });
  app.get<OwnDoc>(`${API}/me/documents/:docId`, { preHandler: requireMember }, async (req) =>
    documents.get(req.member!, req.params.docId));
  app.patch(`${API}/me/documents/:docId`, { preHandler: requireMember }, async () => {
    throw new IdentityError('Your personal documents now stay on your phone. Update the app.', 410);
  });
  app.delete<OwnDoc>(`${API}/me/documents/:docId`, { preHandler: requireMember }, async (req) =>
    documents.remove(req.member!, req.params.docId));
  app.get<OwnDoc>(`${API}/me/documents/:docId/events`, { preHandler: requireMember }, async (req) =>
    documents.events(req.member!, req.params.docId));
  app.put<Id & { Body: { modules?: Array<{ module: string; enabled: boolean }> } }>(`${API}/circles/:id/modules`, { preHandler: requireMember }, async (req) =>
    spaceModules.set(req.member!, req.params.id, req.body?.modules ?? []));

  // ── the directory and join petitions (P10) ───────────────────────────────
  // A listing is signed BY the Space (its VTC key), so the directory is an index that
  // anyone can check — never an authority (D-17). Petitions are filed on the Space's
  // own server, because devices cannot relay one to each other (D-16); whether a Space
  // takes them at all, and its bar, comes from its stack governance.
  app.put<Id & { Body: Record<string, unknown> }>(`${API}/spaces/:id/listing`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.publish(req.member!, req.params.id, req.body ?? {}));
  app.delete<Id>(`${API}/spaces/:id/listing`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.unlist(req.member!, req.params.id));
  app.get(`${API}/directory`, { preHandler: limit(apiLimiter) }, async () => spaceDirectory.list());
  // A `did:peer:4` is far too long for a URL path, so one listing is fetched by query.
  app.get<{ Querystring: { did?: string } }>(`${API}/space`, { preHandler: limit(apiLimiter) }, async (req) =>
    spaceDirectory.landing(String(req.query.did ?? '')));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/spaces/:id/petitions`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.petition(req.member!, req.params.id, req.body ?? {}));
  app.get<Id>(`${API}/spaces/:id/petitions`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.petitions(req.member!, req.params.id));
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(`${API}/petitions/:id/endorse`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.endorse(req.member!, req.params.id, req.body ?? {}));
  app.post<{ Params: { id: string } }>(`${API}/petitions/:id/decline`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.decline(req.member!, req.params.id));
  app.post<{ Params: { id: string } }>(`${API}/petitions/:id/withdraw`, { preHandler: requireMember }, async (req) =>
    spaceDirectory.withdraw(req.member!, req.params.id));

  // ── a community's policy: its rules (the stack's), read and set ──────────
  // The rule DEFINITIONS come from the stack's catalog; a binding here applies one
  // to this community, with its params. Read is through the stack's own resolver.
  app.get<{ Querystring: { did?: string } }>(`${API}/community-policy`, { preHandler: requireMember }, async (req) =>
    policy.viewFor(req.member!, String(req.query.did ?? '')));
  app.post<{ Body: Record<string, unknown> }>(`${API}/community-policy/bindings`, { preHandler: requireMember }, async (req) =>
    policy.setBinding(req.member!, String(req.body?.did ?? ''), {
      ruleType: String(req.body?.ruleType ?? ''),
      enabled: req.body?.enabled !== false,
      params: (req.body?.params ?? null) as Record<string, unknown> | null,
    }));

  // ── roles ───────────────────────────────────────────────────────────────
  app.get<{ Querystring: { circleId?: string; archived?: string } }>(`${API}/roles`, { preHandler: requireMember }, async (req) =>
    roles.list(req.member!, { circleId: req.query.circleId === 'org' ? null : req.query.circleId, includeArchived: req.query.archived === '1' }));
  app.post<{ Body: Record<string, unknown> }>(`${API}/roles`, { preHandler: requireMember }, async (req) => roles.create(req.member!, req.body ?? {}));
  app.get(`${API}/me/roles`, { preHandler: requireMember }, async (req) => roles.mine(req.member!));
  app.get<Id>(`${API}/roles/:id`, { preHandler: requireMember }, async (req) => roles.get(req.member!, req.params.id));
  app.patch<Id & { Body: Record<string, unknown> }>(`${API}/roles/:id`, { preHandler: requireMember }, async (req) =>
    roles.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/roles/:id/archive`, { preHandler: requireMember }, async (req) => roles.archive(req.member!, req.params.id));
  app.post<Id & { Body: { did?: string; note?: string } }>(`${API}/roles/:id/offers`, { preHandler: requireMember }, async (req) =>
    roles.offer(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { message?: string } }>(`${API}/roles/:id/interest`, { preHandler: requireMember }, async (req) =>
    roles.expressInterest(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/role-assignments/:id/accept`, { preHandler: requireMember }, async (req) => roles.respond(req.member!, req.params.id, true));
  app.post<Id>(`${API}/role-assignments/:id/decline`, { preHandler: requireMember }, async (req) => roles.respond(req.member!, req.params.id, false));
  app.post<Id>(`${API}/role-assignments/:id/end`, { preHandler: requireMember }, async (req) => roles.end(req.member!, req.params.id));
  app.post<Id>(`${API}/role-interests/:id/withdraw`, { preHandler: requireMember }, async (req) => roles.closeInterest(req.member!, req.params.id, 'withdraw'));
  app.post<Id & { Body: { response?: string } }>(`${API}/role-interests/:id/decline`, { preHandler: requireMember }, async (req) =>
    roles.closeInterest(req.member!, req.params.id, 'decline', req.body?.response ?? ''));

  // Acts under a role that wait for approval.
  type Answer = { Body: { answer?: string } };
  app.get(`${API}/me/role-requests`, { preHandler: requireMember }, async (req) => approvals.waiting(req.member!));
  app.post<Id & Answer>(`${API}/role-requests/:id/approve`, { preHandler: requireMember }, async (req) => approvals.decide(req.member!, req.params.id, true, req.body?.answer));
  app.post<Id & Answer>(`${API}/role-requests/:id/refuse`, { preHandler: requireMember }, async (req) => approvals.decide(req.member!, req.params.id, false, req.body?.answer));
  app.post<Id>(`${API}/role-requests/:id/withdraw`, { preHandler: requireMember }, async (req) => approvals.withdraw(req.member!, req.params.id));

  // ── decisions, votes, tensions ─────────────────────────────────────────
  type Scope = { Querystring: { circleId?: string; org?: string; status?: string; closed?: string } };
  const scopeOf = (q: Scope['Querystring']) => (q.org ? null : q.circleId || undefined);
  type Body = { Body: Record<string, unknown> };
  const auth = { preHandler: requireMember };
  app.get<Scope>(`${API}/decisions`, auth, async (req) => decisions.list(req.member!, { circleId: scopeOf(req.query), status: req.query.status }));
  app.post<Body>(`${API}/decisions`, auth, async (req) => decisions.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/decisions/:id`, auth, async (req) => decisions.get(req.member!, req.params.id));
  app.post<Id>(`${API}/decisions/:id/withdraw-record`, auth, async (req) => decisions.withdrawRecord(req.member!, req.params.id));
  app.get<Id>(`${API}/decisions/:id/records`, auth, async (req) => decisions.records(req.member!, req.params.id));
  app.post<Id>(`${API}/decisions/:id/take-on`, auth, async (req) => decisions.takeOn(req.member!, req.params.id));
  app.post<Id>(`${API}/decisions/:id/start`, auth, async (req) => decisions.start(req.member!, req.params.id, { askNow: (req.body as { askNow?: unknown } | null)?.askNow === true }));
  app.post<Id>(`${API}/decisions/:id/pause`, auth, async (req) => decisions.setPaused(req.member!, req.params.id, true));
  app.post<Id>(`${API}/decisions/:id/resume`, auth, async (req) => decisions.setPaused(req.member!, req.params.id, false));
  app.post<Id>(`${API}/decisions/:id/cancel`, auth, async (req) => decisions.cancel(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/decisions/:id/advance`, auth, async (req) => decisions.advance(req.member!, req.params.id, { skip: req.body?.skip === true }));
  app.post<{ Params: { id: string; stepId: string } } & Body>(`${API}/decisions/:id/steps/:stepId/reopen`, auth, async (req) =>
    decisions.reopen(req.member!, req.params.id, req.params.stepId, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/proposal`, auth, async (req) => decisions.amend(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/participants`, auth, async (req) => decisions.setParticipant(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/position`, auth, async (req) => decisions.setPosition(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/objections`, auth, async (req) => decisions.object(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decision-objections/:id`, auth, async (req) => decisions.updateObjection(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/comments`, auth, async (req) => decisions.comment(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decision-comments/:id/suggestion`, auth, async (req) => decisions.setSuggestionStatus(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/decisions/:id/finalize`, auth, async (req) => decisions.finalize(req.member!, req.params.id, req.body ?? {}));

  app.get<Scope>(`${API}/votes`, auth, async (req) => votes.list(req.member!, { circleId: scopeOf(req.query) }));
  app.post<Body>(`${API}/votes`, auth, async (req) => votes.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/votes/:id`, auth, async (req) => votes.get(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/votes/:id/respond`, auth, async (req) => votes.respond(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/votes/:id/close`, auth, async (req) => votes.close(req.member!, req.params.id));
  app.post<Id>(`${API}/votes/:id/cancel`, auth, async (req) => votes.close(req.member!, req.params.id, true));

  app.get<Scope>(`${API}/tensions`, auth, async (req) => tensions.list(req.member!, { circleId: scopeOf(req.query), includeClosed: req.query.closed === '1' }));
  app.post<Body>(`${API}/tensions`, auth, async (req) => tensions.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/tensions/:id`, auth, async (req) => tensions.get(req.member!, req.params.id));
  app.patch<Id & Body>(`${API}/tensions/:id`, auth, async (req) => tensions.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/tensions/:id/proposal`, auth, async (req) => tensions.toProposal(req.member!, req.params.id, req.body ?? {}));

  app.get<Scope>(`${API}/agreements`, auth, async (req) => agreements.list(req.member!, { circleId: scopeOf(req.query) }));
  app.get(`${API}/me/agreements-to-sign`, auth, async (req) => agreements.toSign(req.member!));
  app.post<Body>(`${API}/agreements`, auth, async (req) => agreements.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/agreements/:id`, auth, async (req) => agreements.get(req.member!, req.params.id));
  app.patch<Id & Body>(`${API}/agreements/:id/draft`, auth, async (req) => agreements.editDraft(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/agreements/:id/publish`, auth, async (req) => agreements.publish(req.member!, req.params.id));
  app.post<Id>(`${API}/agreements/:id/new-version`, auth, async (req) => agreements.newVersion(req.member!, req.params.id));
  app.post<Id>(`${API}/agreements/:id/retire`, auth, async (req) => agreements.retire(req.member!, req.params.id));
  app.post<Id>(`${API}/agreements/:id/sign`, auth, async (req) => agreements.requestSignature(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/agreements/:id/withdraw-signature`, auth, async (req) => agreements.withdrawSignature(req.member!, req.params.id, req.body ?? {}));

  // ── chat (end-to-end encrypted; the instance relays ciphertext) ───────────
  app.get(`${API}/chat/me`, auth, async (req) => chat.me(req.member!));
  app.post<Body>(`${API}/chat/push-token`, auth, async (req) => chat.registerPush(req.member!, req.body ?? {}));
  app.get<{ Querystring: { dids?: string } }>(`${API}/chat/directory`, auth, async (req) =>
    chat.directory((req.query.dids ?? '').split(',').filter(Boolean)));
  app.get(`${API}/chat/conversations`, auth, async (req) => chat.list(req.member!));
  app.post<Body>(`${API}/chat/conversations`, auth, async (req) => chat.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/chat/conversations/:id`, auth, async (req) => chat.detail(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/chat/conversations/:id/members`, auth, async (req) => chat.changeMembers(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/chat/conversations/:id/sender-keys`, auth, async (req) => chat.publishSenderKey(req.member!, req.params.id, req.body ?? {}));
  app.get<{ Querystring: { after?: string } }>(`${API}/chat/keys`, auth, async (req) => chat.keyEnvelopes(req.member!, Number(req.query.after ?? 0) || 0));
  app.post<Id & Body>(`${API}/chat/conversations/:id/messages`, auth, async (req) => chat.send(req.member!, req.params.id, req.body ?? {}));
  app.get<Id & { Querystring: { after?: string } }>(`${API}/chat/conversations/:id/messages`, auth, async (req) =>
    chat.messages(req.member!, req.params.id, Number(req.query.after ?? 0) || 0));
  app.post<Id & Body>(`${API}/chat/conversations/:id/read`, auth, async (req) => chat.markRead(req.member!, req.params.id, req.body ?? {}));
  // Live updates (chat messages and notifications) by long polling.
  type LiveQ = { Querystring: { since?: string; nsince?: string; wait?: string } };
  const liveEvents = async (req: { member?: AuthedMember; query: LiveQ['Querystring'] }, reply: { raw: NodeJS.EventEmitter }) => {
    // A phone that hangs up (its app went to the background) is away at once, so it gets pushes again.
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    return live.events(req.member!, {
      since: Number(req.query.since ?? 0) || 0,
      ...(req.query.nsince !== undefined ? { notificationsSince: Number(req.query.nsince) || 0 } : {}),
    }, Number(req.query.wait ?? 25) || 0, gone.signal);
  };
  app.get<LiveQ>(`${API}/events`, auth, liveEvents);
  app.get<LiveQ>(`${API}/chat/events`, auth, liveEvents);

  // Notifications.
  app.get<{ Querystring: { before?: string; unread?: string } }>(`${API}/notifications`, auth, async (req) =>
    notifications.list(req.member!, { before: req.query.before ? Number(req.query.before) : undefined, unread: req.query.unread === '1' }));
  app.post<Body>(`${API}/notifications/read`, auth, async (req) => notifications.markRead(req.member!, req.body ?? {}));

  // ── purpose, metrics, AI assistant ──────────────────────────────────────
  app.get(`${API}/purpose`, auth, async (req) => purpose.get(req.member!));
  app.put<Body>(`${API}/purpose`, auth, async (req) => purpose.update(req.member!, req.body ?? {}));
  app.get<{ Querystring: { circleId?: string; period?: string } }>(`${API}/metrics`, auth, async (req) =>
    metrics.dashboard(req.member!, { circleId: req.query.circleId || null, period: req.query.period }));

  // ── payments ────────────────────────────────────────────────────────────
  app.get(`${API}/payments`, auth, async (req) => payments.overview(req.member!));
  app.post<Body>(`${API}/payments/start`, auth, async (req) => payments.start(req.member!, req.body ?? {}));
  app.post<Id>(`${API}/payments/:id/check`, auth, async (req) => payments.check(req.member!, req.params.id));
  app.post<Id>(`${API}/payments/:id/stop-renewal`, auth, async (req) => payments.stopRenewal(req.member!, req.params.id));
  app.post<Id>(`${API}/payments/:id/dismiss`, auth, async (req) => payments.dismiss(req.member!, req.params.id));
  app.post<Body>(`${API}/payments/requests`, auth, async (req) => payments.request(req.member!, req.body ?? {}));
  app.post<Id & Body>(`${API}/payments/requests/:id`, auth, async (req) => payments.answer(req.member!, req.params.id, req.body ?? {}));
  app.get(`${API}/payments/settings`, auth, async (req) => payments.settings(req.member!));
  app.put<Body>(`${API}/payments/settings/members`, auth, async (req) => payments.setMembers(req.member!, req.body ?? {}));
  app.put<Body>(`${API}/payments/settings/stripe`, auth, async (req) => payments.setStripe(req.member!, req.body ?? {}));
  app.delete(`${API}/payments/settings/stripe`, auth, async (req) => payments.removeStripe(req.member!));
  app.put<Body>(`${API}/payments/settings/link`, auth, async (req) => payments.setLink(req.member!, req.body ?? {}));
  app.post<Body>(`${API}/payments/items`, auth, async (req) => payments.createItem(req.member!, req.body ?? {}));
  app.patch<Id & Body>(`${API}/payments/items/:id`, auth, async (req) => payments.archiveItem(req.member!, req.params.id, req.body ?? {}));
  app.get<Id>(`${API}/payments/items/:id/standing`, auth, async (req) => payments.standing(req.member!, req.params.id));
  app.get<{ Querystring: { before?: string } }>(`${API}/payments/all`, auth, async (req) => payments.all(req.member!, req.query.before));
  app.post<Body>(`${API}/payments/record`, auth, async (req) => payments.record(req.member!, req.body ?? {}));
  // Stripe's messages are signed over the exact bytes, so this one route keeps them as they came.
  await app.register(async (hook) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    hook.post(`${API}/payments/stripe/events`, async (req) => payments.stripeEvent(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.headers['stripe-signature']));
  });

  // ── finances ────────────────────────────────────────────────────────────
  type FinQ = { Querystring: { circleId?: string; kind?: string } };
  app.get<FinQ>(`${API}/finances`, auth, async (req) => finances.dashboard(req.member!, { circleId: req.query.circleId || null }));
  app.get<FinQ>(`${API}/finances/transactions`, auth, async (req) =>
    finances.transactions(req.member!, { circleId: req.query.circleId || null, kind: req.query.kind }));
  app.post<Body>(`${API}/finances/transactions`, auth, async (req) => finances.createTransaction(req.member!, req.body ?? {}));
  app.patch<Id & Body>(`${API}/finances/transactions/:id`, auth, async (req) => finances.updateTransaction(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/finances/transactions/:id/void`, auth, async (req) => finances.voidTransaction(req.member!, req.params.id));
  app.get<FinQ>(`${API}/finances/budgets`, auth, async (req) => finances.budgets(req.member!, { circleId: req.query.circleId || null }));
  app.post<Body>(`${API}/finances/budgets`, auth, async (req) => finances.createBudget(req.member!, req.body ?? {}));
  app.patch<Id & Body>(`${API}/finances/budgets/:id`, auth, async (req) => finances.updateBudget(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/finances/budgets/:id/close`, auth, async (req) => finances.closeBudget(req.member!, req.params.id));
  app.get(`${API}/finances/balances`, auth, async (req) => finances.balances(req.member!));
  app.post<Body>(`${API}/finances/balances`, auth, async (req) => finances.createBalance(req.member!, req.body ?? {}));
  app.patch<Id & Body>(`${API}/finances/balances/:id`, auth, async (req) => finances.updateBalance(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/finances/balances/:id/void`, auth, async (req) => finances.voidBalance(req.member!, req.params.id));

  app.get(`${API}/ai/status`, auth, async () => ({ enabled: await ai.enabled() }));
  app.get(`${API}/ai/providers`, auth, async (req) => ai.providers(req.member!));
  app.post<Body>(`${API}/ai/providers`, auth, async (req) => ai.addProvider(req.member!, req.body ?? {}));
  app.patch<Id & Body>(`${API}/ai/providers/:id`, auth, async (req) => ai.updateProvider(req.member!, req.params.id, req.body ?? {}));
  app.delete<Id>(`${API}/ai/providers/:id`, auth, async (req) => ai.removeProvider(req.member!, req.params.id));
  app.post<Id>(`${API}/ai/providers/:id/test`, auth, async (req) => ai.testProvider(req.member!, req.params.id));
  app.get(`${API}/ai/usage`, auth, async (req) => ai.usage(req.member!));
  app.post<Body>(`${API}/ai/conversations`, auth, async (req) => conversations.start(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/ai/conversations/:id`, auth, async (req) => conversations.get(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/ai/conversations/:id/messages`, auth, async (req) => conversations.say(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/ai/conversations/:id/finish`, auth, async (req) => conversations.finish(req.member!, req.params.id));
  app.delete<Id>(`${API}/ai/conversations/:id`, auth, async (req) => conversations.remove(req.member!, req.params.id));
  app.get<Id>(`${API}/decisions/:id/assistant`, auth, async (req) => assistant.latest(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/decisions/:id/assistant`, auth, async (req) => assistant.analyze(req.member!, req.params.id, req.body?.kind));
  app.post<Id>(`${API}/decisions/:id/finalize-check`, auth, async (req) => assistant.check(req.member!, req.params.id));
  app.post<Id>(`${API}/decisions/:id/final-review`, auth, async (req) => assistant.requestFinalReview(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/decisions/:id/final-review/respond`, auth, async (req) => assistant.respondFinalReview(req.member!, req.params.id, req.body ?? {}));

  const serverUpdate = new ServerUpdateService(deps.control ?? { url: undefined, token: undefined }, deps.domain);
  app.get(`${API}/org/server-update`, auth, async (req) => serverUpdate.view(req.member!));
  app.post<Body>(`${API}/org/server-update`, auth, async (req) => {
    const started = await serverUpdate.start(req.member!, req.body?.version);
    req.auditNote = { params: { version: String(req.body?.version) }, status: 200 };
    return started;
  });
  app.put<Body>(`${API}/org/server-update`, auth, async (req) => {
    const set = await serverUpdate.set(req.member!, req.body as { nightly?: unknown; timeZone?: unknown } | null);
    if (typeof req.body?.nightly === 'boolean') req.auditNote = { params: { nightly: req.body.nightly ? 'on' : 'off' }, status: 200 };
    return set;
  });
  app.decorate('announceUpdate', () => serverUpdate.announce(deps.db, notifications));

  const backups = new BackupStatusService(deps.dataDir, Boolean(deps.control?.url && deps.control.token));
  backups.status(); // from now on it would hear of one
  app.get(`${API}/org/backups`, auth, async (req) => backups.view(req.member!));
  app.decorate('checkBackups', (now?: number) => backups.check(deps.db, notifications, now));

  app.get<{ Querystring: { before?: string; did?: string; failures?: string } }>(`${API}/audit`, auth, async (req) =>
    audit.list(req.member!, { before: req.query.before, did: req.query.did, failures: req.query.failures === '1' }));

  // ── peer relationships (relayed ceremony; the credentials live on phones) ─
  app.post<Body>(`${API}/relationships`, auth, async (req) => relationships.create(req.member!, req.body ?? {}));
  app.post<Body>(`${API}/relationships/join`, auth, async (req) => relationships.join(req.member!, req.body ?? {}));
  app.get(`${API}/relationships/pending`, auth, async (req) => relationships.pending(req.member!));
  app.get<Id>(`${API}/relationships/:id`, auth, async (req) => relationships.get(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/relationships/:id/request`, auth, async (req) => relationships.request(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/relationships/:id/accept`, auth, async (req) => relationships.accept(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/relationships/:id/vrc`, auth, async (req) => relationships.uploadVrc(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/relationships/:id/received`, auth, async (req) => relationships.received(req.member!, req.params.id));
  app.post<Id>(`${API}/relationships/:id/decline`, auth, async (req) => relationships.decline(req.member!, req.params.id));
  // Connections an earlier app copied here, readable by their owner. They now stay on the phone.
  app.get(`${API}/me/relationships`, { preHandler: requireMember }, async (req) => relationships.listMine(req.member!));
  app.put(`${API}/me/relationships`, { preHandler: requireMember }, async () => {
    throw new IdentityError('Your connections now stay on your phone. Update the app.', 410);
  });
  app.get(`${API}/me/assets`, { preHandler: requireMember }, async (req) => personalAssets.list(req.member!));
  // Personal Space assets stay on the phone. Copies already here can be read by their owner, but no new ones are taken.
  for (const method of ['PUT', 'POST'] as const) {
    app.route({ method, url: `${API}/me/assets`, preHandler: requireMember, handler: async () => {
      throw new IdentityError('Personal Space assets now stay on your phone. Update the app.', 410);
    } });
  }
  // Your own skills: the phone sends the set this organization may see. Every member sees it, in the directory.
  app.get(`${API}/me/skills`, { preHandler: requireMember }, async (req) => memberSkills.mine(req.member!));
  app.put<{ Body: { revision?: unknown; skills?: unknown } }>(`${API}/me/skills`, { preHandler: requireMember }, async (req) => memberSkills.replace(req.member!, req.body ?? {}));
  // Your profile here: the one your phone chose for this organization, with only the details you share.
  app.get(`${API}/me/org-profile`, { preHandler: requireMember }, async (req) => memberProfiles.mine(req.member!));
  app.put<{ Body: { revision?: unknown; profile?: unknown; held?: unknown } }>(`${API}/me/org-profile`, { preHandler: requireMember }, async (req) =>
    memberProfiles.replace(req.member!, req.body ?? {}));
  // Earlier apps sent every profile, private details included. Those are no longer taken.
  app.put(`${API}/me/profile`, { preHandler: requireMember }, async () => {
    throw new IdentityError('You now choose one profile for each organization. Update the app.', 410);
  });

  // ── meetings ────────────────────────────────────────────────────────────
  type Range = { Querystring: { circleId?: string; org?: string; from?: string; to?: string } };
  app.get<Range>(`${API}/meetings`, auth, async (req) => meetings.occurrences(req.member!, {
    circleId: req.query.org ? null : req.query.circleId || undefined,
    from: req.query.from ? new Date(req.query.from) : undefined, to: req.query.to ? new Date(req.query.to) : undefined,
  }));
  app.post<Body>(`${API}/meetings`, auth, async (req) => meetings.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/meetings/:id`, auth, async (req) => meetings.get(req.member!, req.params.id));
  app.patch<Id & Body>(`${API}/meetings/:id`, auth, async (req) => meetings.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/meetings/:id/cancel`, auth, async (req) => meetings.cancel(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/meetings/:id/rsvp`, auth, async (req) => meetings.rsvp(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/meetings/:id/participants`, auth, async (req) => meetings.setParticipants(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/meetings/:id/sessions`, auth, async (req) => meetings.openSession(req.member!, req.params.id, req.body ?? {}));
  app.get<Id>(`${API}/meeting-sessions/:id`, auth, async (req) => meetings.session(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/meeting-sessions/:id/change`, auth, async (req) => meetings.changeSession(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/meeting-sessions/:id/agenda`, auth, async (req) => meetings.addAgendaItem(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/meeting-sessions/:id/agenda/from-tensions`, auth, async (req) => meetings.agendaFromTensions(req.member!, req.params.id));
  app.post<Id & Body>(`${API}/meeting-sessions/:id/notes`, auth, async (req) => meetings.saveNotes(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/meeting-sessions/:id/start`, auth, async (req) => meetings.start(req.member!, req.params.id));
  app.post<Id>(`${API}/meeting-sessions/:id/end`, auth, async (req) => meetings.end(req.member!, req.params.id));
  app.post<Id>(`${API}/meeting-sessions/:id/sign-minutes`, auth, async (req) => meetings.signMinutes(req.member!, req.params.id));
  app.patch<Id & Body>(`${API}/meeting-agenda-items/:id`, auth, async (req) => meetings.updateAgendaItem(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & Body>(`${API}/meeting-agenda-items/:id/decide`, auth, async (req) => meetings.decideNow(req.member!, req.params.id, req.body ?? {}));
  app.post<Body>(`${API}/calendar/feed`, auth, async (req) => meetings.feed(req.member!, req.body?.rotate === true));
  app.delete(`${API}/calendar/feed`, auth, async (req) => meetings.removeFeed(req.member!));
  // The private calendar feed itself (the secret token in the address is the credential).
  app.get<{ Params: { token: string } }>('/calendar/:token', { preHandler: limit(lookupLimiter) }, async (req, reply) => {
    const token = req.params.token.replace(/\.ics$/, '');
    const body = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? await meetings.ics(token) : null;
    if (!body) return reply.code(404).send({ error: 'Unknown calendar' });
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('cache-control', 'no-store').send(body);
  });

  // Signing ceremonies: what waits for the member's signature, and signing it (on their phone).
  // ── AI agents ───────────────────────────────────────────────────────────
  app.get(`${API}/org/agents`, { preHandler: requireMember }, async (req) => {
    const all = await agents.list(req.member!);
    return { ...all, hosting: all.canHire ? await hosting.info(req.member!) : null };
  });
  app.post<{ Body: Record<string, unknown> }>(`${API}/org/agents/hosting`, { preHandler: requireMember }, async (req) => hosting.order(req.member!, req.body ?? {}));
  app.post<Id>(`${API}/org/agents/hosting/:id/retry`, { preHandler: requireMember }, async (req) => hosting.retry(req.member!, req.params.id));
  app.post<Id>(`${API}/org/agents/:id/hire`, { preHandler: requireMember }, async (req) => {
    await hosting.retryRole(req.member!, req.params.id);
    return agents.get(req.member!, req.params.id);
  });
  app.delete<Id>(`${API}/org/agents/hosting/:id`, { preHandler: requireMember }, async (req) => hosting.cancel(req.member!, req.params.id));
  app.put<Id & { Body: Record<string, unknown> }>(`${API}/org/agents/:id/hosting`, { preHandler: requireMember }, async (req) => {
    await hosting.change(req.member!, req.params.id, req.body ?? {});
    return agents.get(req.member!, req.params.id);
  });
  app.post(`${API}/org/agents/links`, { preHandler: requireMember }, async (req) => agents.createLink(req.member!));
  app.get<Id>(`${API}/org/agents/:id`, { preHandler: requireMember }, async (req) => agents.get(req.member!, req.params.id));
  app.post<Id>(`${API}/org/agents/:id/sponsor`, { preHandler: requireMember }, async (req) => agents.sponsor(req.member!, req.params.id));
  app.post<Id>(`${API}/org/agents/:id/tools/code`, { preHandler: requireMember }, async (req) => agents.connectCode(req.member!, req.params.id));
  app.delete<{ Params: { id: string; tool: string } }>(`${API}/org/agents/:id/tools/:tool`, { preHandler: requireMember }, async (req) => agents.disconnectTool(req.member!, req.params.id, req.params.tool));
  app.post<Id>(`${API}/org/agents/:id/step-back`, { preHandler: requireMember }, async (req) => agents.stepBack(req.member!, req.params.id));
  app.post<Id & { Body: { reason?: string } }>(`${API}/org/agents/:id/pause`, { preHandler: requireMember }, async (req) => agents.pause(req.member!, req.params.id, req.body?.reason));
  app.post<Id>(`${API}/org/agents/:id/resume`, { preHandler: requireMember }, async (req) => agents.resume(req.member!, req.params.id));
  app.post<Id>(`${API}/org/agents/:id/end`, { preHandler: requireMember }, async (req) => agents.end(req.member!, req.params.id));

  app.get<Id & { Querystring: { before?: string } }>(`${API}/org/agents/:id/activity`, { preHandler: requireMember }, async (req) => {
    await agents.requireMayManage(req.member!, req.params.id);
    return agentTools.activity(req.member!, req.params.id, /^\d+$/.test(req.query.before ?? '') ? Number(req.query.before) : undefined);
  });

  // The service that runs agents for this organization asks here what is wanted of it.
  app.post(`${API}/agent-host/sync`, { logLevel: 'warn', preHandler: async (req) => { req.auditNote = null; hosting.requireHost(req.headers.authorization); } }, async (req) => hosting.sync(req.body));

  // The agent door. An agent's sign-in works here and nowhere else.
  app.get<{ Querystring: { token?: string } }>(`${API}/agent/link`, { preHandler: limit(authLimiter) }, async (req) => agents.linkInfo(req.query.token));
  app.post<{ Body: Record<string, unknown> }>(`${API}/agent/connect`, { preHandler: limit(authLimiter) }, async (req) => agents.connect(req.body ?? {}));
  app.post<{ Body: Record<string, unknown> }>(`${API}/agent/login`, { preHandler: limit(authLimiter) }, async (req) => {
    (req as { auditDid?: unknown }).auditDid = req.body?.did;
    return agents.login(req.body ?? {});
  });
  app.get(`${API}/agent/me`, { preHandler: requireAgent }, async (req) => agents.self(req.member!));
  app.post<{ Body: Record<string, unknown> }>(`${API}/agent/use`, { preHandler: requireAgent }, async (req) => { req.auditNote = null; return agents.reportUse(req.member!, req.body ?? {}); });
  const mcpAnswer = async (req: FastifyRequest, reply: FastifyReply) => {
    const answer = await answerMcp(req.body, req.headers, agentTools.for({ ...req.member!, displayName: `${req.member!.displayName} (AI agent)` }, (n) => { req.auditNote = n; }));
    return reply.status(answer.status).send(answer.body);
  };
  // Where an agent does its work: tools over the Model Context Protocol. Failures are answered in its own format.
  app.post(`${API}/agent/mcp`, async (req, reply) => {
    req.auditNote = null;
    const id = (req.body as { id?: unknown } | null)?.id;
    const origin = req.headers.origin; // a web page elsewhere has no business here
    if (origin && origin !== new URL(deps.publicUrl).origin) return reply.status(403).send(mcpError(id, -32600, 'Requests from other websites are not accepted here.'));
    try {
      await requireAgent(req);
    } catch (err) {
      if (!(err instanceof IdentityError)) throw err;
      if (err.status === 401) reply.header('www-authenticate', 'Bearer');
      return reply.status(err.status).send(mcpError(id, -32600, err.message));
    }
    return mcpAnswer(req, reply);
  });
  // The same door for an AI tool that signs in by itself, at an address short enough to type.
  app.post('/mcp', async (req, reply) => {
    req.auditNote = null;
    const id = (req.body as { id?: unknown } | null)?.id;
    try {
      const { agent, redirectUri } = await agents.authenticateTool(req.headers.authorization);
      req.member = agent;
      const origin = req.headers.origin; // besides this server, only the website the tool signed in from
      const own = [deps.publicUrl, redirectUri].map((u) => new URL(u).origin).filter((o) => o !== 'null');
      if (origin && !own.includes(origin)) return reply.status(403).send(mcpError(id, -32600, 'Requests from other websites are not accepted here.'));
      if (!writeLimiter.take(agent.identityUuid)) throw new IdentityError('Too many requests. Wait a minute and try again.', 429);
    } catch (err) {
      if (!(err instanceof IdentityError)) throw err;
      if (err.status === 401) reply.header('www-authenticate', connections.challenge(Boolean(req.headers.authorization)));
      return reply.status(err.status).send(mcpError(id, -32600, err.message));
    }
    return mcpAnswer(req, reply);
  });
  await registerConnectRoutes(app, { connections, orgName: async () => (await setup.instance())?.orgName ?? 'CoActOS', limit: limit(authLimiter), typing: limit(new RateLimiter(Math.ceil((deps.requestsPerMinute ?? 600) / 30), 60_000)) });
  for (const [method, url] of [['GET', `${API}/agent/mcp`], ['DELETE', `${API}/agent/mcp`], ['GET', '/mcp'], ['DELETE', '/mcp']] as const) {
    app.route({ method, url, handler: async (_req, reply) => reply.status(405).header('allow', 'POST').send({ error: 'Send requests with POST.' }) });
  }
  app.get(`${API}/agent/credentials`, { preHandler: requireAgent }, async (req) => members.myCredentials(req.member!));
  app.post<Id>(`${API}/agent/signatures/:id/request`, { preHandler: requireAgent }, async (req) =>
    signatures.request(req.member!, await agents.signable(req.member!, req.params.id)));
  app.post<Id & { Body: { vc?: unknown } }>(`${API}/agent/signatures/:id/sign`, { preHandler: requireAgent }, async (req) => {
    await signatures.sign(req.member!, await agents.signable(req.member!, req.params.id), req.body?.vc);
    return agents.self(req.member!);
  });
  app.post<Id>(`${API}/agent/roles/:id/decline`, { preHandler: requireAgent }, async (req) => {
    await roles.respond(req.member!, req.params.id, false);
    return agents.self(req.member!);
  });

  app.get(`${API}/me/signature-requests`, { preHandler: requireMember }, async (req) => signatures.pendingFor(req.member!));
  app.get<Id>(`${API}/signature-ceremonies/:id`, { preHandler: requireMember }, async (req) => signatures.viewFor(req.member!, req.params.id));
  app.post<Id>(`${API}/signature-ceremonies/:id/request`, { preHandler: requireMember }, async (req) => signatures.request(req.member!, req.params.id));
  app.post<Id & { Body: { vc?: unknown } }>(`${API}/signature-ceremonies/:id/sign`, { preHandler: requireMember }, async (req) =>
    signatures.sign(req.member!, req.params.id, req.body?.vc));

  // Governance rules: the organization's, and each group's overrides.
  type RuleBody = { Body: { condition?: unknown } };
  app.get(`${API}/governance`, { preHandler: requireMember }, async (req) => governance.view(req.member!, null));
  app.put<{ Params: { action: string } } & RuleBody>(`${API}/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, null, req.params.action, req.body?.condition ?? null));
  app.delete<{ Params: { action: string } }>(`${API}/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, null, req.params.action, null));
  app.get<Id>(`${API}/circles/:id/governance`, { preHandler: requireMember }, async (req) => governance.view(req.member!, req.params.id));
  app.put<{ Params: { id: string; action: string } } & RuleBody>(`${API}/circles/:id/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, req.params.id, req.params.action, req.body?.condition ?? null));
  app.delete<{ Params: { id: string; action: string } }>(`${API}/circles/:id/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, req.params.id, req.params.action, null));

  // ── linked browsers ─────────────────────────────────────────────────────
  app.post<{ Body: { publicKey?: string; label?: string; chatAgreementKey?: string } }>(`${API}/link/sessions`, { preHandler: limit(authLimiter) }, async (req) =>
    devices.createSession(req.body?.publicKey, req.body?.label, req.body?.chatAgreementKey));
  app.get<{ Params: { id: string } }>(`${API}/link/sessions/:id`, { preHandler: limit(authLimiter) }, async (req) =>
    devices.sessionStatus(req.params.id));
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(`${API}/link/sessions/:id/approve`, { preHandler: requireMember }, async (req) =>
    devices.approve(req.member!, req.params.id, req.body ?? {}));
  app.get(`${API}/devices`, { preHandler: requireMember }, async (req) => devices.list(req.member!));
  app.post<{ Params: { id: string } }>(`${API}/devices/:id/revoke`, { preHandler: requireMember }, async (req) =>
    devices.revoke(req.member!, req.params.id));

  // ── identity resolution: this instance is a did:scid:vh anchor for its members ──
  app.get<{ Params: { did: string } }>(`${API}/did/:did/log`, { preHandler: requireMember }, async (req, reply) => {
    const rotationLog = await members.rotationLog(req.params.did);
    if (!rotationLog.length) return reply.status(404).send({ error: 'Unknown DID' });
    return { did: req.params.did, rotationLog };
  });

  /** Restoring from the 24 words: the phone proves it holds an identity's key, and gets that identity back. */
  app.post(`${API}/restore/challenge`, { preHandler: limit(lookupLimiter) }, async () => members.restoreChallenge());
  app.post<{ Body: Record<string, unknown> }>(`${API}/restore/identity`, { preHandler: limit(lookupLimiter) }, async (req) =>
    members.restoreIdentity(req.body ?? {}));

  return app;
}

export { SetupService };

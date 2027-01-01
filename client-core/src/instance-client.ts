/** Typed HTTP client for one CoActOS instance. Pure fetch; runs on devices and in Node. */
import type { ServerUpdate } from './server-update.js';
import type { BackupStatus } from './backups.js';
import type { MemberRecognition, NewRecognition, RecognitionDesk } from './recognition.js';
import type { NewReport, ReportOutcome, Safety } from './safety.js';
import type { AdminChangeView, AdminRule, AdminsView, MembershipLogPage } from './admins.js';
import type { GovernedAction, GroupNoun, RuleCondition, RuleSource } from './governance.js';
import type { AgreementKind, RatifyThreshold, SignerScope } from './agreements.js';
import type { AgendaItemKind, MeetingKind, Recurrence, Rsvp } from './meetings.js';
import type { DecisionType, Position, PositionKind, ProcessMode, VoteOption, VoteResults, VoteType } from './decisions.js';
import type { SpaceModuleState } from './space-modules.js';
import type { DecisionLog, DecisionTask, DecisionTaskInput, Task, TaskComment, TaskInput, Workboard, WorkboardColumn } from './workboards.js';
import type { DocumentDetail, DocumentEvent, DocumentSummary } from './documents.js';
import type { FeeStanding, NewPaymentItem, Payment, PaymentItem, PaymentSettings, PaymentsOverview } from './payments.js';
import type { FinanceTransactions, FinanceBalance, FinanceBudget, FinanceDashboard, FinancePeriod, FinanceTransaction, NewBalance, NewBudget, NewTransaction, TransactionKind } from './finances.js';
import type { HireRole, HostPlan, HostReport, HostingInfo, HostingSettings } from './agent-hosting.js';
import type { AgentAction, AgentCard, AgentConnectCode, AgentSelf, AgentUse, AgentView } from './agents.js';
import type { RequiredSkill, RoleAction, RoleRequest, RoleSpending } from './roles.js';
import type { SharedSkill, SkillLevel, SkillSnapshot } from './skills.js';
import type { MemberIcon, MyOrgProfile, ProfileSend, SharedProfile } from './profiles.js';

/** What the governance rules let the signed-in member do in a scope. */
export type Permissions = Record<GovernedAction, boolean>;

export interface GovernanceView {
  group: { id: string; name: string } | null;
  /** What to call the group. Older servers leave it out. */
  noun?: GroupNoun;
  canEdit: boolean;
  rules: Array<{
    action: GovernedAction; label: string; description: string; orgOnly: boolean; inGroup: boolean;
    condition: RuleCondition; summary: string; source: RuleSource; setHere: boolean; allowedForYou: boolean;
    /** Whether you may set this rule here, or go back to the inherited one. Older servers leave them out. */
    canSet?: boolean; canReset?: boolean;
  }>;
  roles: Array<{ id: string; name: string; groupName: string | null }>;
  history: Array<{ at: string; action: GovernedAction; label: string; actor: string; from: string | null; to: string | null }>;
}

export class InstanceError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface InstanceInfo {
  service: 'coactos-instance';
  apiVersion: number;
  domain: string;
  publicUrl: string;
  configured: boolean;
  orgName: string | null;
  vtnDid: string | null;
  /** What it signs its directory listing with. Absent on servers from before 1.0.19. */
  issuerDid?: string | null;
  /** Build version (the repo-wide SemVer). */
  version?: string;
  /** The oldest app it works with. Absent on servers from before 1.0.11. */
  oldestApp?: string;
  /** The last release that changed the app. Absent on servers from before 1.0.20. */
  newestApp?: string;
  /** Git commit the image was built from, when known. */
  gitSha?: string | null;
}

/** How the landing page's optional join button (if any) is labelled. */
export type OrgLandingButton = 'none' | 'join' | 'apply';

/** The organization's public landing page, as its admin edits it. */
export interface OrgLandingConfig {
  orgName: string;
  description: string;
  hideName: boolean;
  hideDescription: boolean;
  joinText: string;
  joinButton: OrgLandingButton;
  showMembers: boolean;
  memberCount: number;
  /** A same-origin path (`/org-logo`) for an upload, or an http(s) URL for a link. Null when there is no logo. */
  logoUrl: string | null;
  domain: string;
  vtnDid: string | null;
}

/** An org's opt-in state in the public instance directory. */
export interface OrgDirectoryListing {
  listed: boolean;
  listedAt: string | null;
  directoryUrl: string | null;
}

export interface Me {
  did: string;
  identityUuid: string;
  displayName: string;
  isOrgAdmin: boolean;
  joinedAt: string;
  /** Absent on servers from before icons. */
  icon?: MemberIcon;
  org: { name: string; vtnDid: string; domain: string };
  signedInWith: 'coactos-key' | 'linked-browser';
  can: Permissions;
  /** Which payments are switched on. Absent on servers from before payments. */
  payments?: { members: boolean; org: boolean; /** You have payments of your own here, whatever is on now. */ mine: boolean };
  /** What it takes to change the organization's admins. Absent on servers from before that was possible. */
  adminRule?: AdminRule;
  /** `reports`: how many wait for this admin. Absent on servers from before 1.0.13. */
  safety?: { reports: number };
  /** `waiting`: recognitions of others this member can agree with. Absent on servers from before 1.0.14. */
  recognition?: { waiting: number };
  /** For admins: how many left or were removed and still have their name here. Absent on servers from before 1.0.15. */
  former?: number;
}

export interface CircleSummary {
  id: string;
  name: string;
  description: string;
  kind: 'team' | 'project';
  teamType: 'functional' | 'project' | null;
  status: 'planning' | 'active' | 'on_hold' | 'completed' | 'cancelled';
  startDate: string | null;
  endDate: string | null;
  parentId: string | null;
  formality: 'informal' | 'formal';
  vtcDid: string | null;
  formalizedAt: string | null;
  memberCount: number;
  autoAdmitMembers: boolean;
  youAreMember: boolean;
  youAreAdmin: boolean;
  /** You may open it (a member, or an organization admin). Otherwise only its basic summary is filled in. */
  canAccess: boolean;
  archived: boolean;
}

/** Someone who may not open the group (`circle.canAccess` false) gets no members, children or history. */
export interface CircleDetail {
  circle: CircleSummary;
  members: Array<{ did: string; displayName: string; isAdmin: boolean; joinedAt: string; agent?: boolean }>;
  children: Array<{ id: string; name: string; kind: 'team' | 'project'; formality: 'informal' | 'formal' }>;
  history: Array<{ at: string; kind: string; actor: string | null; detail: Record<string, unknown> }>;
  can: Permissions;
}

/** One rule a community applies: a catalog rule type, its params, and its change scope. */
export interface PolicyBinding {
  ruleType: string;
  enabled: boolean;
  params: Record<string, unknown> | null;
  changeApproval: string | null;
}

/**
 * A community's rules, resolved on the instance through the stack's own policy
 * engine: the rules that apply, the params they resolve against, what this node has
 * recorded, and which rule types this node's catalog defines.
 */
export interface CommunityPolicy {
  did: string;
  communityUuid: string;
  name: string;
  rules: Array<{ id: string; when?: unknown; require?: unknown; decision: unknown }>;
  facts: Record<string, unknown>;
  bindings: PolicyBinding[];
  /** Claim types the community may issue (from its claim-type bindings). */
  claimTypes: string[];
  /** Rule types this node's catalog defines — the only ones a binding may name. */
  catalog: string[];
}

export interface RestoreProof { publicKey: string; signature: string }

export interface NewCircle {
  name: string;
  description?: string;
  kind: 'team' | 'project';
  teamType?: 'functional' | 'project';
  parentId?: string;
  status?: CircleSummary['status'];
  startDate?: string;
  endDate?: string;
}

export interface RoleSummary {
  id: string;
  circleId: string | null;
  circleName: string | null;
  name: string;
  purpose: string;
  responsibilities: string[];
  accountabilities: string[];
  decisionRights: string;
  spendingAuthority: boolean;
  spendingCapMinor: number | null;
  spendingCapCurrency: string;
  spendingCapPeriod: FinancePeriod;
  requiredSkills: RequiredSkill[];
  /** Acts under this role that always wait for approval. */
  approvals: RoleAction[];
  /** `agent`: an AI agent holds it. */
  holders: Array<{ did: string; displayName: string; since: string; agent?: boolean }>;
  archived: boolean;
}

export type SignatureIntent = 'assent' | 'attest-outcome' | 'assign' | 'accept';

export interface SignatureRequestSummary {
  ceremonyId: string;
  artifactType: string;
  intent: SignatureIntent;
  artifact: Record<string, any>;
  createdAt: string;
}

/** Exactly what the member is to sign now (from the instance; the phone recomputes the digest). */
export interface SigningRequest {
  ceremonyId: string;
  artifactId: string;
  artifactType: string;
  artifact: Record<string, any>;
  signedDigest: string;
  intent: SignatureIntent;
  community: string;
  credentialStatus: { statusPurpose: 'revocation'; statusList: string; statusListIndex: number };
  taskContext: string;
}

export interface CeremonyView {
  id: string;
  artifactType: string;
  artifactId: string;
  artifact: Record<string, any>;
  artifactDigest: string;
  status: 'open' | 'complete' | 'cancelled';
  ordered: boolean;
  createdAt: string;
  signers: Array<{
    position: number; did: string; displayName: string; intent: SignatureIntent; community: string;
    signedAt: string | null; revokedAt: string | null; revokeReason: string | null; vc: Record<string, any> | null;
  }>;
  waitingFor: { did: string; displayName: string; intent: SignatureIntent } | null;
}

// ── decisions, votes, tensions ─────────────────────────────────────────────

export type DecisionStatus = 'draft' | 'active' | 'paused' | 'finalizing' | 'completed' | 'cancelled';
/** `agent`: an AI agent. */
type Person = { did: string; displayName: string; agent?: boolean };

export interface DecisionSummary {
  id: string; title: string; decisionType: DecisionType; mode: ProcessMode; status: DecisionStatus;
  circleId: string | null; circleName: string | null; proposedBy: string; currentStep: string | null; createdAt: string; completedAt: string | null;
  /** It is at the step where people answer and this person has not (absent from older servers). */
  answerWanted?: boolean;
}

export interface DecisionDetail {
  decision: {
    id: string; title: string; decisionType: DecisionType; mode: ProcessMode; status: DecisionStatus;
    circleId: string | null; circleName: string | null; proposal: string; currentProposal: string;
    proposedBy: Person; facilitator: Person | null; tensionId: string | null; createdAt: string; startedAt: string | null; completedAt: string | null;
    /** The chat it was proposed in (only for people in that chat) and the quick vote it settles. */
    conversationId?: string | null; voteId?: string | null; voteTitle?: string | null;
  };
  steps: Array<{
    id: string; position: number; type: string; title: string; description: string; guidance: string; participation: 'all' | 'proposer';
    positions: PositionKind | null; status: 'pending' | 'in_progress' | 'complete' | 'skipped'; startedAt: string | null; completedAt: string | null; reopenReason: string | null;
  }>;
  currentStepId: string | null;
  participants: Array<Person & { role: 'proposer' | 'facilitator' | 'participant'; position: Position | null; positionAt: string | null }>;
  objections: Array<{ id: string; stepId: string; raisedBy: Person; text: string; status: 'raised' | 'resolving' | 'resolved' | 'withdrawn'; resolution: string | null; resolvedBy: string | null; resolvedAt: string | null; createdAt: string }>;
  comments: Array<{ id: string; stepId: string | null; parentId: string | null; author: Person; kind: string; content: string; suggestionStatus: 'pending' | 'integrated' | 'declined' | null; createdAt: string; editedAt: string | null }>;
  proposalVersions: Array<{ version: number; text: string; note: string; editedBy: string; editedAt: string }>;
  record: {
    outcome: string; rationale: string; recordsDigest: string; record: Record<string, any>; ceremony: CeremonyView; createdAt: string;
    /** The AI summary kept when it was finalized (not part of the signed record). */
    aiSummary: DecisionAiSummary | null;
    /** Created in the Decision Log once the record is signed. */
    plannedTasks?: DecisionTaskInput[];
  } | null;
  /** The tasks that follow from it, wherever they are now. */
  tasks?: DecisionTask[];
  /** `canTakeOn`: an AI agent drafted it and it waits for a member to run it. */
  you: { isRunner: boolean; isProposer: boolean; canTakeOn?: boolean; isParticipant: boolean; position: Position | null; canFinalize: boolean; finalizeBlockers: string[] };
}

export interface NewDecision {
  circleId?: string | null; title: string; proposal: string; decisionType: DecisionType; mode?: ProcessMode;
  participants?: string[]; facilitator?: string; tensionId?: string;
  /** Propose it in the chat of a group; its members take part. */
  conversationId?: string;
  /** The finished quick vote it settles. */
  voteId?: string;
}

export interface VoteSummary {
  id: string; title: string; voteType: VoteType; status: 'open' | 'passed' | 'failed' | 'completed' | 'cancelled';
  circleId: string | null; circleName: string | null; deadline: string | null; createdAt: string; closedAt: string | null;
  voters: number; responses: number; youCanVote: boolean; youVoted: boolean;
}

export interface VoteDetail {
  vote: {
    id: string; circleId: string | null; title: string; description: string; voteType: VoteType; options: VoteOption[];
    allowAbstain: boolean; anonymous: boolean; deadline: string | null; status: VoteSummary['status']; createdBy: Person; createdAt: string; closedAt: string | null;
  };
  decision?: { id: string; title: string } | null;
  canBecomeDecision?: boolean;
  voters: Array<Person & { voted: boolean }>;
  results: VoteResults | null;
  ballots: Array<{ displayName: string; response: unknown }> | null;
  you: { canVote: boolean; response: unknown; isCreator: boolean };
}

export interface NewVote {
  circleId?: string | null;
  /** Start it from a conversation: its members vote. */
  conversationId?: string; title: string; description?: string; voteType: VoteType; options?: string[];
  allowAbstain?: boolean; anonymous?: boolean; deadline?: string;
}

export interface TensionSummary {
  id: string; circleId: string | null; circleName: string | null; title: string; description: string; kind: string;
  visibility: 'private' | 'group'; status: 'open' | 'processing' | 'resolved' | 'archived'; raisedBy: string; about: string | null;
  decisionId: string | null; createdAt: string; resolvedAt: string | null;
}

export interface NewTension {
  circleId?: string | null; title: string; description?: string; kind?: string; visibility?: 'private' | 'group'; aboutDid?: string;
}

// ── agreements ─────────────────────────────────────────────────────────────

export interface AgreementSummary {
  id: string; circleId: string | null; circleName: string | null; kind: AgreementKind; title: string; retired: boolean;
  activeVersion: number | null; pendingVersion: number | null; hasDraft: boolean; youNeedToSign: boolean;
}

export interface AgreementDetail {
  agreement: {
    id: string; circleId: string | null; circleName: string | null; kind: AgreementKind; signerScope: SignerScope; threshold: RatifyThreshold;
    namedSigners: Person[]; retired: boolean; createdAt: string;
  };
  versions: Array<{
    version: number; title: string; content: string; changeNote: string; status: 'draft' | 'pending' | 'active' | 'superseded' | 'retired';
    publishedAt: string | null; ratifiedAt: string | null; artifactId: string | null; artifact: Record<string, any> | null;
    signers: Array<Person & { status: 'signed' | 'withdrawn' | 'outstanding'; signedAt: string | null; ceremonyId: string | null; currentMember: boolean; ratifier: boolean }>;
    ratification: { required: number; signed: number; needed: number; ratified: boolean } | null;
  }>;
  focusVersion: number | null;
  you: { canManage: boolean; isSigner: boolean; needToSign: boolean; signature: { signedAt: string | null; ceremonyId: string } | null };
}

export interface NewAgreement {
  circleId?: string | null; kind: AgreementKind; title: string; content: string; signerScope?: SignerScope; people?: string[]; threshold?: RatifyThreshold;
}

// ── chat ───────────────────────────────────────────────────────────────────

export interface ConversationSummary {
  id: string; kind: 'group' | 'direct' | 'adhoc'; circleId: string | null; title: string; epoch: number;
  unread: number; lastSeq: number; lastMessageAt: string | null;
}

export interface ConversationDetail {
  id: string; kind: 'group' | 'direct' | 'adhoc'; circleId: string | null; title: string; epoch: number;
  members: Person[];
  /** Every device that should receive this epoch's sender keys. */
  recipients: Array<{ deviceId: string; did: string }>;
  mySenderKeyId: string | null;
}

// ── meetings ───────────────────────────────────────────────────────────────

export interface MeetingOccurrence {
  meetingId: string; title: string; kind: MeetingKind; circleId: string | null; circleName: string | null;
  occurrenceStart: string; startsAt: string; endsAt: string | null; cancelled: boolean;
  sessionId: string | null; sessionStatus: string | null; myRsvp: Rsvp | null; location: string; videoLink: string;
}

export interface MeetingDetail {
  meeting: {
    id: string; kind: MeetingKind; title: string; description: string; audience: 'group' | 'org' | 'people';
    circleId: string | null; circleName: string | null; tensionId: string | null; decisionId: string | null;
    startsAt: string; durationMinutes: number | null; timezone: string; recurrence: Recurrence | null;
    location: string; videoLink: string; reminderMinutes: number; status: 'scheduled' | 'cancelled';
    organizer: Person; facilitator: Person | null;
  };
  participants: Array<Person & { rsvp: Rsvp }>;
  upcoming: Array<{ occurrenceStart: string; startsAt: string; endsAt: string | null; cancelled: boolean; sessionId: string | null; sessionStatus: string | null; myRsvp: Rsvp | null }>;
  past: Array<{ sessionId: string; occurrenceStart: string; endedAt: string }>;
  you: { canRun: boolean; rsvp: Rsvp | null };
}

export interface NewMeeting {
  circleId?: string | null; audience?: 'org' | 'people'; people?: string[]; tensionId?: string; decisionId?: string;
  kind: MeetingKind; title: string; description?: string; startsAt: string; durationMinutes?: number | null; timezone: string;
  recurrence?: Recurrence | null; location?: string; videoLink?: string; facilitator?: string; reminderMinutes?: number;
}

export interface MeetingSessionDetail {
  session: {
    id: string; meetingId: string; title: string; kind: MeetingKind; circleId: string | null;
    occurrenceStart: string; startsAt: string; endsAt: string | null; status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled';
    notes: string; actionItems: Array<{ text: string; owner: string | null; done: boolean }>;
    startedAt: string | null; endedAt: string | null; minutes: Record<string, any> | null; location: string; videoLink: string;
  };
  agenda: Array<{
    id: string; position: number; kind: AgendaItemKind; title: string; description: string; minutes: number | null;
    status: 'pending' | 'in_progress' | 'done' | 'deferred'; outcome: string; proposedBy: string;
    tension: { id: string; title: string } | null; decision: { id: string; title: string; status: string } | null;
  }>;
  people: Array<Person & { rsvp: Rsvp; attended: boolean }>;
  ceremony: CeremonyView | null;
  you: { canRun: boolean };
}

// ── a Space's skills and assets (D-34) ───────────────────────────────────

/** One skill on a Space's Skills page: needed by the Space, held by some of its current members, or both. */
export interface SpaceSkill {
  key: string; name: string; description: string; category: string; needed: boolean;
  members: Array<{ identityUuid: string; displayName: string; mastery: SkillLevel; description: string }>;
}
export interface SpaceSkills { skills: SpaceSkill[]; canEdit: boolean }
/** Your skills as this organization has them, and levels recorded for you in its Spaces before skills were yours. */
export interface MySkills {
  revision: number; syncedAt: string | null; skills: SharedSkill[];
  earlier: Array<Omit<SharedSkill, 'uuid'> & { spaceName: string }>;
}
export interface SpaceAsset {
  id: string; circleId: string; kind: 'file' | 'external' | 'native'; name: string;
  contentRef: string; contentDigest: string | null; mime: string | null;
  binding: 'reference' | 'pinned'; status: 'active' | 'archived' | 'deleted'; version: number;
  attested: boolean; createdAt: string; updatedAt: string;
  // The rest is missing from servers before 1.0.24.
  addedBy?: { did: string | null; displayName: string | null };
  /** A copy of a link in someone's Personal Space. Only their phone changes it. */
  shared?: boolean;
  mine?: boolean;
  /** Only for the person's own: what their phone calls this act of sharing. */
  shareId?: string;
  canChange?: boolean;
  canRemove?: boolean;
}

/** A copy of a Personal Space asset that an earlier app sent, or a browser added. Assets now stay on the device. */
export interface PersonalAsset {
  id: string; kind: 'file' | 'external' | 'native'; name: string;
  contentRef: string; contentDigest: string | null; mime: string | null;
  binding: 'reference' | 'pinned'; status: 'active' | 'archived' | 'deleted'; version: number;
  createdAt: string; updatedAt: string;
}

// ── purpose, metrics, AI ───────────────────────────────────────────────────

export interface PurposeValue { name: string; description: string }
export interface PurposeVersion {
  version: number; mission: string; vision: string; values: PurposeValue[]; keywords: string[];
  changedBy: string; changeReason: string; decision: { id: string; title: string } | null; createdAt: string;
}
export interface PurposeView { purpose: PurposeVersion | null; history: PurposeVersion[]; you: { canEdit: boolean } }

export type MetricsPeriod = 'month' | 'quarter' | 'year';
export interface PeriodMetrics {
  decisionsStarted: number; decisionsCompleted: number; avgDecisionHours: number | null;
  objectionsRaised: number; objectionsResolved: number; votesHeld: number; voteTurnout: number | null;
  tensionsRaised: number; tensionsResolved: number; meetingsHeld: number; meetingAttendance: number | null;
  agreementsRatified: number; activePeople: number;
}
export interface MetricsDashboard {
  scope: { circleId: string; name: string } | null;
  period: MetricsPeriod;
  periods: Array<{ start: string; end: string; current: boolean; metrics: PeriodMetrics }>;
  now: { members: number; rolesDefined: number; rolesFilled: number; openTensions: number; decisionsInProgress: number; agreementsInForce: number };
}

export type AiProviderKind = 'anthropic' | 'openai' | 'openai-compatible';
export interface AiProvider { id: string; kind: AiProviderKind; label: string; model: string; baseUrl: string | null; enabled: boolean; hasKey: boolean; keyHint: string | null }
export interface AiUsage {
  byMonth: Array<{ month: string; providerKind: string; model: string; calls: number; failed: number; inputTokens: number; outputTokens: number }>;
  last30Days: Array<{ feature: string; calls: number; tokens: number }>;
}
export type AnalysisKind = 'proposal' | 'suggestions' | 'finalize';
export interface DecisionAiSummary {
  summary: string; keyDiscussionPoints: string[]; integratedSuggestions: string[];
  participantCount: number; commentCount: number; providerKind: string; model: string; createdAt: string;
}
export interface FinalReview {
  round: number; proposalVersion: number; flaggedSections: string[]; requestedBy: string; createdAt: string; stale: boolean;
  responses: Array<{ did: string; displayName: string; approved: boolean | null; feedback: string; respondedAt: string | null }>;
  you: { mustRespond: boolean };
}
export interface FinalizeCheck {
  aiAvailable: boolean; aiError: string | null;
  analysis: { result: Record<string, any>; providerKind: string; model: string; createdAt: string } | null;
  canFinalize: boolean; needsFinalReview: boolean; reason: string | null; warnings: string[]; finalReview: FinalReview | null;
}
export type AiConversationKind = 'purpose' | 'role' | 'agreement' | 'project' | 'general';
export interface AiConversation {
  id: string; kind: AiConversationKind; status: 'active' | 'completed';
  messages: Array<{ role: 'user' | 'assistant'; content: string }>; output: Record<string, any> | null; createdAt: string;
}

export interface AssistantView {
  enabled: boolean;
  canUse: boolean;
  analyses: Partial<Record<AnalysisKind, { kind: AnalysisKind; result: Record<string, any>; providerKind: string; model: string; askedBy: string; createdAt: string }>>;
  finalReview: FinalReview | null;
}

// ── peer relationships ─────────────────────────────────────────────────────

export interface ConnectionSession {
  id: string; method: 'in_person' | 'relayed';
  status: 'open' | 'paired' | 'requested' | 'accepted' | 'completed' | 'declined' | 'cancelled' | 'expired';
  instance: string; nonce: string; you: 'initiator' | 'responder';
  me: Person; peer: Person | null;
  /** The other person's rotation log (wire form) — lets each phone finish the ceremony. */
  peerRotationLog?: string[];
  request: { message: Record<string, any>; signature: string } | null;
  accept: { message: Record<string, any>; signature: string } | null;
  peerVrc: Record<string, any> | null;
  youUploaded: boolean; youReceived: boolean;
  expiresAt: string; createdAt: string;
}

export interface AuditEntry {
  id: number; at: string; who: Person | null; viaBrowser: boolean; ip: string;
  method: string; route: string; params: Record<string, string>; status: number;
  /** Set when an AI agent did it: who answered for the agent at the time. */
  sponsor?: string | null;
}

export interface LiveUpdate {
  latestSeq: number;
  latestNotification: number;
  unreadNotifications: number;
  /** Chat messages this device has not shown yet. Servers before 1.0.10 do not say. */
  unreadMessages?: number;
  events: Array<{ type: string; conversationId?: string; seq?: number; epoch?: number; kind?: string }>;
}

export interface Notification {
  id: number;
  kind: string;
  title: string;
  body: string;
  /** App path within the organization, e.g. `decision/<id>`. */
  link: string | null;
  actor: string | null;
  createdAt: string;
  read: boolean;
}

export interface RoleDetail {
  role: RoleSummary;
  assignments: Array<{
    id: string; status: 'draft' | 'offered' | 'accepted' | 'declined' | 'ended' | 'withdrawn'; did: string; displayName: string;
    offeredBy: string; offeredAt: string; respondedAt: string | null; endedAt: string | null; note: string;
    ceremonyId: string | null;
    signatures: Array<{ displayName: string; intent: SignatureIntent; signedAt: string | null; revokedAt: string | null }>;
    waitingFor: { did: string; displayName: string; intent: SignatureIntent } | null;
  }>;
  interests: Array<{ id: string; status: 'open' | 'offered' | 'declined' | 'withdrawn'; did: string; displayName: string; message: string; response: string; createdAt: string }>;
  /** This period's spending, for those who may see it; null without spending authority. */
  spending: RoleSpending | null;
  /** Unfinished tasks given to the role, for people in its group. */
  tasks: Array<{ id: string; name: string; status: string; dueDate: string | null; circleId: string | null }>;
  /** What is waiting for approval, for the holders, whoever asked and those who may answer. */
  requests: RoleRequest[];
  /** People here who show a skill the role needs. */
  skillHolders: Array<{ did: string; displayName: string; skill: string; level: SkillLevel; enough: boolean }>;
  can: { define: boolean; assign: boolean; spend: boolean };
}

export interface NewRole {
  circleId?: string;
  name: string;
  purpose?: string;
  responsibilities?: string[];
  accountabilities?: string[];
  decisionRights?: string;
  spendingAuthority?: boolean;
  spendingCapMinor?: number | null;
  spendingCapCurrency?: string;
  spendingCapPeriod?: FinancePeriod;
  requiredSkills?: RequiredSkill[];
  approvals?: RoleAction[];
}

export interface LinkSessionStatus {
  status: 'pending' | 'approved' | 'expired';
  label: string;
  /** The browser's sign-in and chat keys (base64); the phone computes the code and nonce from these. */
  publicKey: string;
  chatAgreementKey: string | null;
  fingerprint: string;
  orgName: string;
  expiresAt: string;
  deviceId?: string;
  did?: string;
}

export interface SpaceListing {
  circleId: string;
  did: string;
  title: string;
  kind: string;
  purpose: string;
  memberCount: number;
  instance: string;
  join: { mode: 'petition' | 'invitation'; minApprovals: number | null; rule: string | null };
  listedAt: string;
  updatedAt: string;
  /** The descriptor the Space signed, exactly as stored. */
  listing: Record<string, unknown>;
  signature: string;
  signerDid: string;
  signerKey: string;
}

export interface Petition {
  id: string;
  circleId: string;
  requesterDid: string;
  requesterName: string;
  message: string;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  threshold: number;
  endorsements: string[];
  createdAt: string;
  decidedAt: string | null;
}

export interface LinkedDevice {
  id: string;
  label: string;
  fingerprint: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  active: boolean;
  current: boolean;
}

export interface MemberSummary {
  did: string;
  displayName: string;
  isOrgAdmin: boolean;
  joinedAt: string;
  icon?: MemberIcon;
  /** The profile they chose for this organization; absent on servers that do not share profiles yet. */
  profile?: SharedProfile | null;
  /** The skills they do not hide from this organization. */
  skills?: SharedSkill[];
  /** Set when this member is an AI agent. */
  agent?: AgentCard | null;
}

/** What ends when someone leaves the organization. */
/** Someone who left or was removed, and whose name is still on what they did. */
export interface FormerMember { did: string; displayName: string; leftAt: string; /** Null when they left themselves. */ removedBy: string | null }

export interface DeparturePreview {
  did: string;
  displayName: string;
  /** Their own AI agents, which leave with them. */
  endsAgents: string[];
  /** Hired agents they answer for, which are paused until someone else does. */
  orphansAgents: string[];
  /** Groups nobody else is in, which are archived. */
  closes: string[];
  /** How many more of those there are that the viewer may not see. */
  closesHidden: number;
  roles: number;
  /** Repeating fees that stop. */
  renewals: number;
  /** For oneself: own documents still on the server, to copy first. */
  kept: number;
}

export interface InviteCreated {
  token: string;
  joinUrl: string;
  expiresAt: string;
  maxUses: number;
}

/** An application to join the organization, awaiting an admin's answer. */
export interface JoinRequest {
  id: string;
  requesterDid: string;
  requesterName: string;
  message: string;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  meetingRequested: boolean;
  createdAt: string;
}

/** A VTA's identity as sent to instances: DID, encoded rotation log, context delegation. */
export interface IdentityPresentation {
  did: string;
  rotationLog: string[];
  delegation: unknown;
}

type Fetch = typeof globalThis.fetch;

export class InstanceClient {
  readonly baseUrl: string;
  readonly #fetch: Fetch;

  constructor(baseUrl: string, fetchImpl: Fetch = globalThis.fetch.bind(globalThis)) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.#fetch = fetchImpl;
  }

  async #call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, opts: { body?: unknown; token?: string; signal?: AbortSignal } = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.#fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (err) {
      throw new InstanceError(`Could not reach ${this.baseUrl}: ${(err as Error).message}`, 0);
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const msg = (json as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
      throw new InstanceError(msg, res.status);
    }
    return json as T;
  }

  info() {
    return this.#call<InstanceInfo>('GET', '/.well-known/coactos');
  }

  // ── setup (founding admin) ────────────────────────────────────────────
  setupChallenge(token: string) {
    return this.#call<{ domain: string; orgName: string; nonce: string; expiresAt: string }>(
      'GET', `/api/v1/setup/challenge?token=${encodeURIComponent(token)}`,
    );
  }

  setupEnroll(body: Omit<IdentityPresentation, 'delegation'> & { token: string; name: string; signature: string; delegation?: unknown; signingKey?: 'vta' }) {
    return this.#call<{ orgName: string; vtnDid: string; adminDid: string; instance: string }>('POST', '/api/v1/setup/enroll', { body });
  }

  // ── invites & joining ─────────────────────────────────────────────────
  inviteInfo(token: string) {
    return this.#call<{ orgName: string; domain: string; expiresAt: string }>(
      'GET', `/api/v1/invites/info?token=${encodeURIComponent(token)}`,
    );
  }

  join(body: Omit<IdentityPresentation, 'delegation'> & { token: string; name: string; nonce: string; signature: string; delegation?: unknown; signingKey?: 'vta' }) {
    return this.#call<{ orgName: string; did: string }>('POST', '/api/v1/join', { body });
  }

  // ── sign-in ───────────────────────────────────────────────────────────
  challenge(did: string) {
    return this.#call<{ nonce: string; domain: string; expiresAt: string }>('POST', '/api/v1/auth/challenge', { body: { did } });
  }

  login(body: { did: string; nonce: string; signature: string; delegation?: unknown; deviceId?: string; signingKey?: 'vta' }) {
    return this.#call<{ accessToken: string; expiresAt: string }>('POST', '/api/v1/auth/login', { body });
  }

  // ── authenticated ─────────────────────────────────────────────────────
  me(token: string) {
    return this.#call<Me>('GET', '/api/v1/me', { token });
  }

  members(token: string) {
    return this.#call<{ members: MemberSummary[] }>('GET', '/api/v1/org/members', { token });
  }

  member(token: string, did: string) {
    return this.#call<MemberSummary>('GET', `/api/v1/org/members/${encodeURIComponent(did)}`, { token });
  }

  /** Everyone's name and icon. */
  people(token: string) {
    return this.#call<{ people: Array<{ did: string; displayName: string; icon: MemberIcon; agent?: boolean }> }>('GET', '/api/v1/org/people', { token });
  }
  /** What happens if this person leaves or is removed. For yourself, or with the rule for removing members. */
  departure(token: string, did: string) {
    return this.#call<DeparturePreview>('GET', `/api/v1/org/members/${encodeURIComponent(did)}/departure`, { token });
  }
  removeMember(token: string, did: string) {
    return this.#call<{ left: true; complete: boolean }>('POST', `/api/v1/org/members/${encodeURIComponent(did)}/remove`, { token, body: {} });
  }
  /** For admins: those who left or were removed. */
  formerMembers(token: string) {
    return this.#call<{ former: FormerMember[] }>('GET', '/api/v1/org/former-members', { token });
  }
  /** For admins: delete the name, chat messages and own documents of someone who is out already. */
  eraseFormerMember(token: string, did: string) {
    return this.#call<{ erased: true; complete: boolean }>('POST', `/api/v1/org/former-members/${encodeURIComponent(did)}/erase`, { token, body: {} });
  }
  // ── admins and the membership record ────────────────────────────────────
  orgAdmins(token: string) {
    return this.#call<AdminsView>('GET', '/api/v1/org/admins', { token });
  }
  adminChange(token: string, id: string) {
    return this.#call<{ change: AdminChangeView }>('GET', `/api/v1/org/admins/changes/${encodeURIComponent(id)}`, { token });
  }
  /** Propose a change; the ceremony returned is the proposer's own agreement, to sign on the phone. */
  startAdminChange(token: string, body: { change: 'add' | 'remove'; did: string } | { change: 'step_down' } | { change: 'rule'; rule: AdminRule }) {
    return this.#call<{ id: string; ceremonyId: string }>('POST', '/api/v1/org/admins/changes', { token, body });
  }
  approveAdminChange(token: string, id: string) {
    return this.#call<{ ceremonyId: string }>('POST', `/api/v1/org/admins/changes/${encodeURIComponent(id)}/approve`, { token, body: {} });
  }
  /** `vrc`: what a current admin signed about knowing this person, when the rule asks for it. */
  acceptAdminChange(token: string, id: string, vrc?: unknown) {
    return this.#call<{ ceremonyId: string }>('POST', `/api/v1/org/admins/changes/${encodeURIComponent(id)}/accept`, { token, body: vrc ? { vrc } : {} });
  }
  closeAdminChange(token: string, id: string, how: 'decline' | 'withdraw') {
    return this.#call<{ change: AdminChangeView }>('POST', `/api/v1/org/admins/changes/${encodeURIComponent(id)}/${how}`, { token, body: {} });
  }
  membershipLog(token: string, opts: { circleId?: string; before?: number } = {}) {
    const q = new URLSearchParams({ ...(opts.circleId ? { circleId: opts.circleId } : {}), ...(opts.before ? { before: String(opts.before) } : {}) }).toString();
    return this.#call<MembershipLogPage>('GET', `/api/v1/org/membership-log${q ? `?${q}` : ''}`, { token });
  }
  /** `erase`: they are deleting their identity, so their name and what they wrote in chats go too. Ignored by servers from before 1.0.13. */
  leaveOrganization(token: string, erase = false) {
    return this.#call<{ left: true; complete: boolean }>('POST', '/api/v1/me/leave', { token, body: erase ? { erase } : {} });
  }
  /** Whom you blocked and, for admins, what was reported. 404 on servers from before 1.0.13. */
  /** What waits for you to agree, and finished work you can recognize people for. */
  recognition(token: string) {
    return this.#call<RecognitionDesk>('GET', '/api/v1/recognition', { token });
  }
  recognize(token: string, body: NewRecognition) {
    return this.#call<RecognitionDesk>('POST', '/api/v1/recognition', { token, body });
  }
  agreeWithRecognition(token: string, id: string) {
    return this.#call<{ ok: true }>('POST', `/api/v1/recognition/${encodeURIComponent(id)}/agree`, { token, body: {} });
  }
  removeRecognition(token: string, id: string) {
    return this.#call<{ ok: true }>('DELETE', `/api/v1/recognition/${encodeURIComponent(id)}`, { token });
  }
  hideRecognition(token: string, id: string, hidden: boolean) {
    return this.#call<{ ok: true }>('PUT', `/api/v1/recognition/${encodeURIComponent(id)}/hidden`, { token, body: { hidden } });
  }
  memberRecognition(token: string, did: string) {
    return this.#call<MemberRecognition>('GET', `/api/v1/org/members/${encodeURIComponent(did)}/recognition`, { token });
  }
  safety(token: string) {
    return this.#call<Safety>('GET', '/api/v1/safety', { token });
  }
  setBlocked(token: string, did: string, on: boolean) {
    return this.#call<Safety>(on ? 'PUT' : 'DELETE', `/api/v1/safety/blocked/${encodeURIComponent(did)}`, { token, ...(on ? { body: {} } : {}) });
  }
  /** `seenBy`: how many admins can see it. */
  report(token: string, report: NewReport) {
    return this.#call<{ seenBy: number }>('POST', '/api/v1/safety/reports', { token, body: report });
  }
  closeReport(token: string, id: string, body: { outcome: ReportOutcome; answer?: string }) {
    return this.#call<Safety>('POST', `/api/v1/safety/reports/${encodeURIComponent(id)}/close`, { token, body });
  }
  /** Your icon here: `data` is a base64 PNG or JPEG, `url` a link to a picture. */
  setIcon(token: string, body: { color?: string; data?: string; url?: string; removePicture?: boolean }) {
    return this.#call<{ icon: MemberIcon }>('PUT', '/api/v1/me/icon', { token, body });
  }
  /** Show your membership card: a link that confirms it for a few minutes. */
  presentCard(token: string) {
    return this.#call<{ url: string; expiresAt: string }>('POST', '/api/v1/me/card', { token, body: {} });
  }

  updateProfile(token: string, body: { displayName: string }) {
    return this.#call<Me>('PATCH', '/api/v1/me', { token, body });
  }

  /** The org landing page's content (admin-editable). */
  orgLanding(token: string) {
    return this.#call<OrgLandingConfig>('GET', '/api/v1/org/landing', { token });
  }

  /** Change what the landing page says. Organization admins only. */
  setOrgLanding(token: string, body: Partial<Pick<OrgLandingConfig, 'description' | 'hideName' | 'hideDescription' | 'joinText' | 'joinButton' | 'showMembers'>>) {
    return this.#call<OrgLandingConfig>('PUT', '/api/v1/org/landing', { token, body });
  }

  /** Upload a logo (base64-encoded image + MIME); the server downscales it to ≤512×512. */
  setOrgLogo(token: string, body: { data: string; mime: string }) {
    return this.#call<OrgLandingConfig>('PUT', '/api/v1/org/logo', { token, body });
  }

  /** Point the logo at an image already online (http(s) only). */
  setOrgLogoUrl(token: string, body: { url: string }) {
    return this.#call<OrgLandingConfig>('PUT', '/api/v1/org/logo/url', { token, body });
  }

  /** Remove the logo. */
  removeOrgLogo(token: string) {
    return this.#call<OrgLandingConfig>('DELETE', '/api/v1/org/logo', { token });
  }

  // ── the public instance directory (opt-in org listing) ────────────────────

  /** The org's opt-in state in the public directory. */
  orgDirectoryListing(token: string) {
    return this.#call<OrgDirectoryListing>('GET', '/api/v1/org/directory-listing', { token });
  }

  /** Opt in: publish the org's listing to the public directory. Admins only. */
  setOrgDirectoryListing(token: string) {
    return this.#call<OrgDirectoryListing>('POST', '/api/v1/org/directory-listing', { token, body: {} });
  }

  /** Opt out: withdraw the org's listing. Admins only. */
  unlistOrgDirectoryListing(token: string) {
    return this.#call<OrgDirectoryListing>('DELETE', '/api/v1/org/directory-listing', { token });
  }

  // ── teams & projects ──────────────────────────────────────────────────
  circles(token: string, opts: { archived?: boolean } = {}) {
    return this.#call<{ circles: CircleSummary[] }>('GET', `/api/v1/circles${opts.archived ? '?archived=1' : ''}`, { token });
  }

  circle(token: string, id: string) {
    return this.#call<CircleDetail>('GET', `/api/v1/circles/${encodeURIComponent(id)}`, { token });
  }

  createCircle(token: string, body: NewCircle) {
    return this.#call<CircleDetail>('POST', '/api/v1/circles', { token, body });
  }

  updateCircle(token: string, id: string, body: Partial<Pick<NewCircle, 'name' | 'description' | 'status' | 'startDate' | 'endDate'>>) {
    return this.#call<CircleDetail>('PATCH', `/api/v1/circles/${encodeURIComponent(id)}`, { token, body });
  }

  archiveCircle(token: string, id: string) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/archive`, { token, body: {} });
  }

  addCircleMember(token: string, id: string, did: string, isAdmin = false) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/members`, { token, body: { did, isAdmin } });
  }

  removeCircleMember(token: string, id: string, did: string) {
    return this.#call<{ removed: true }>('POST', `/api/v1/circles/${encodeURIComponent(id)}/members/remove`, { token, body: { did } });
  }

  setCircleAdmin(token: string, id: string, did: string, isAdmin: boolean) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/admins`, { token, body: { did, isAdmin } });
  }

  formalizeCircle(token: string, id: string, body: { nonce: string; signature: string }) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/formalize`, { token, body });
  }

  // ── the directory and join petitions (P10) ─────────────────────────────

  /** This instance's listed Spaces. Public — it is a directory. */
  directory() {
    return this.#call<{ spaces: SpaceListing[] }>('GET', '/api/v1/directory');
  }

  /** One listed Space, as its landing page shows it. Public. By DID or by Space id. */
  spaceListing(idOrDid: string) {
    return this.#call<SpaceListing>('GET', `/api/v1/space?did=${encodeURIComponent(idOrDid)}`);
  }

  /** Publish (or re-publish) a Space's listing: an admin act, signed on the phone. */
  setSpaceListing(token: string, circleId: string, body: { title?: string; purpose?: string; nonce: string; signature: string }) {
    return this.#call<SpaceListing>('PUT', `/api/v1/spaces/${encodeURIComponent(circleId)}/listing`, { token, body });
  }

  /** Withdraw a listing: the Space stops being discoverable. */
  unlistSpace(token: string, circleId: string) {
    return this.#call<{ listed: boolean; did: string }>('DELETE', `/api/v1/spaces/${encodeURIComponent(circleId)}/listing`, { token });
  }

  /** A Space's petitions: its members see the open ones; a petitioner sees their own. */
  spacePetitions(token: string, circleId: string) {
    return this.#call<{ circleId: string; youAreAMember: boolean; youAreAnAdmin: boolean; petitions: Petition[] }>(
      'GET', `/api/v1/spaces/${encodeURIComponent(circleId)}/petitions`, { token });
  }

  /** Ask to join a Space by petition. */
  filePetition(token: string, circleId: string, body: { message?: string; nonce: string; signature: string }) {
    return this.#call<Petition>('POST', `/api/v1/spaces/${encodeURIComponent(circleId)}/petitions`, { token, body });
  }

  /** Endorse a petition (members of that Space only). */
  endorsePetition(token: string, petitionId: string, body: { nonce: string; signature: string }) {
    return this.#call<Petition & { admitted: boolean }>('POST', `/api/v1/petitions/${encodeURIComponent(petitionId)}/endorse`, { token, body });
  }

  declinePetition(token: string, petitionId: string) {
    return this.#call<Petition>('POST', `/api/v1/petitions/${encodeURIComponent(petitionId)}/decline`, { token });
  }

  withdrawPetition(token: string, petitionId: string) {
    return this.#call<Petition>('POST', `/api/v1/petitions/${encodeURIComponent(petitionId)}/withdraw`, { token });
  }

  // ── a community's policy (the stack's rules, applied to it) ─────────────

  /** A community's rules: the stack's catalog resolved for it, params included. */
  communityPolicy(token: string, did: string) {
    return this.#call<CommunityPolicy>('GET', `/api/v1/community-policy?did=${encodeURIComponent(did)}`, { token });
  }

  // ── a Space's modules (app-level enable-set) ─────────────────────────

  /** A Space's enabled modules, defaults filled in. Member-only. */
  spaceModules(token: string, circleId: string) {
    return this.#call<{ modules: SpaceModuleState[] }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/modules`, { token });
  }

  /** Turn a Space's modules on or off — an admin act (`group.edit`). */
  setSpaceModules(token: string, circleId: string, modules: Array<{ module: string; enabled: boolean }>) {
    return this.#call<{ modules: SpaceModuleState[] }>('PUT', `/api/v1/circles/${encodeURIComponent(circleId)}/modules`, { token, body: { modules } });
  }

  /**
   * Apply (or disable) one rule for a community. `enabled: false` turns a rule off
   * without erasing it. The rule type must exist in the instance's catalog — a
   * binding for a rule the stack cannot find is refused rather than written.
   */
  setPolicyBinding(token: string, body: {
    did: string; ruleType: string; enabled?: boolean;
    params?: Record<string, unknown> | null; circleId?: string | null;
  }) {
    return this.#call<CommunityPolicy>('POST', '/api/v1/community-policy/bindings', { token, body });
  }

  // ── roles ─────────────────────────────────────────────────────────────
  /** `circleId`: a group's roles; 'org' for organization-wide roles; omitted for all. */
  roles(token: string, opts: { circleId?: string; archived?: boolean } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    if (opts.archived) q.set('archived', '1');
    return this.#call<{ roles: RoleSummary[] }>('GET', `/api/v1/roles${q.size ? `?${q}` : ''}`, { token });
  }

  role(token: string, id: string) {
    return this.#call<RoleDetail>('GET', `/api/v1/roles/${encodeURIComponent(id)}`, { token });
  }

  createRole(token: string, body: NewRole) {
    return this.#call<RoleDetail>('POST', '/api/v1/roles', { token, body });
  }

  updateRole(token: string, id: string, body: Partial<Omit<NewRole, 'circleId'>>) {
    return this.#call<RoleDetail>('PATCH', `/api/v1/roles/${encodeURIComponent(id)}`, { token, body });
  }

  archiveRole(token: string, id: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/roles/${encodeURIComponent(id)}/archive`, { token, body: {} });
  }

  /** Prepare an offer; it is sent once the person offering signs it (see signatureRequest/sign). */
  offerRole(token: string, id: string, did: string, note = '') {
    return this.#call<RoleDetail & { offer: { assignmentId: string; ceremonyId: string } }>('POST', `/api/v1/roles/${encodeURIComponent(id)}/offers`, { token, body: { did, note } });
  }

  expressRoleInterest(token: string, id: string, message = '') {
    return this.#call<RoleDetail>('POST', `/api/v1/roles/${encodeURIComponent(id)}/interest`, { token, body: { message } });
  }

  respondToRoleOffer(token: string, assignmentId: string, accept: boolean) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-assignments/${encodeURIComponent(assignmentId)}/${accept ? 'accept' : 'decline'}`, { token, body: {} });
  }

  endRoleAssignment(token: string, assignmentId: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-assignments/${encodeURIComponent(assignmentId)}/end`, { token, body: {} });
  }

  withdrawRoleInterest(token: string, interestId: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-interests/${encodeURIComponent(interestId)}/withdraw`, { token, body: {} });
  }

  declineRoleInterest(token: string, interestId: string, response = '') {
    return this.#call<RoleDetail>('POST', `/api/v1/role-interests/${encodeURIComponent(interestId)}/decline`, { token, body: { response } });
  }

  /** Requests under roles that this member may answer, and their own that are still open. */
  roleRequests(token: string) {
    return this.#call<{ requests: RoleRequest[] }>('GET', '/api/v1/me/role-requests', { token });
  }

  answerRoleRequest(token: string, id: string, approve: boolean, answer = '') {
    return this.#call<{ request: RoleRequest }>('POST', `/api/v1/role-requests/${encodeURIComponent(id)}/${approve ? 'approve' : 'refuse'}`, { token, body: { answer } });
  }

  withdrawRoleRequest(token: string, id: string) {
    return this.#call<{ request: RoleRequest }>('POST', `/api/v1/role-requests/${encodeURIComponent(id)}/withdraw`, { token, body: {} });
  }

  myRoles(token: string) {
    return this.#call<{ roles: Array<{ assignmentId: string; status: 'offered' | 'accepted'; roleId: string; name: string; circleId: string | null; circleName: string | null; offeredAt: string; respondedAt: string | null }> }>(
      'GET', '/api/v1/me/roles', { token });
  }

  myCredentials(token: string) {
    return this.#call<{ credentials: Array<{ uuid: string; communityIdentityUuid: string; revoked: boolean; vc: Record<string, any> }> }>(
      'GET', '/api/v1/me/credentials', { token });
  }

  // ── linked browsers ───────────────────────────────────────────────────
  createLinkSession(body: { publicKey: string; label: string; chatAgreementKey?: string }) {
    return this.#call<{ sessionId: string; linkUrl: string; fingerprint: string; expiresAt: string }>('POST', '/api/v1/link/sessions', { body });
  }

  linkSession(sessionId: string) {
    return this.#call<LinkSessionStatus>('GET', `/api/v1/link/sessions/${encodeURIComponent(sessionId)}`);
  }

  approveLink(token: string, sessionId: string, body: { delegation: unknown }) {
    return this.#call<{ deviceId: string; label: string; expiresAt: string }>(
      'POST', `/api/v1/link/sessions/${encodeURIComponent(sessionId)}/approve`, { token, body });
  }

  devices(token: string) {
    return this.#call<{ devices: LinkedDevice[] }>('GET', '/api/v1/devices', { token });
  }

  revokeDevice(token: string, deviceId: string) {
    return this.#call<{ revoked: true }>('POST', `/api/v1/devices/${encodeURIComponent(deviceId)}/revoke`, { token, body: {} });
  }

  createInvite(token: string, opts: { maxUses?: number; expiresInDays?: number } = {}) {
    return this.#call<InviteCreated>('POST', '/api/v1/invites', { token, body: opts });
  }

  // ── open joining and applications ────────────────────────────────────────
  /** What a scanned join/apply link refers to, before the person commits. */
  joinInfo(joinToken: string) {
    return this.#call<{ orgName: string; mode: 'invite' | 'join' | 'apply'; domain: string }>(
      'GET', `/api/v1/join/info?token=${encodeURIComponent(joinToken)}`,
    );
  }
  /** Submit an application to join (the /apply ceremony). */
  applyToJoin(body: Omit<IdentityPresentation, 'delegation'> & { token: string; name: string; nonce: string; signature: string; delegation?: unknown; signingKey?: 'vta' }) {
    return this.#call<{ applied: boolean; orgName: string }>('POST', '/api/v1/apply', { body });
  }
  /** Pending applications to join (organization admins). */
  orgJoinRequests(token: string) {
    return this.#call<{ requests: JoinRequest[] }>('GET', '/api/v1/org/join-requests', { token });
  }
  acceptJoinRequest(token: string, id: string) {
    return this.#call<{ accepted: true }>('POST', `/api/v1/org/join-requests/${encodeURIComponent(id)}/accept`, { token, body: {} });
  }
  declineJoinRequest(token: string, id: string) {
    return this.#call<{ declined: true }>('POST', `/api/v1/org/join-requests/${encodeURIComponent(id)}/decline`, { token, body: {} });
  }
  requestJoinMeeting(token: string, id: string) {
    return this.#call<{ meetingRequested: true }>('POST', `/api/v1/org/join-requests/${encodeURIComponent(id)}/meeting`, { token, body: {} });
  }

  // ── signatures ──────────────────────────────────────────────────────────

  signatureRequests(token: string) {
    return this.#call<{ requests: SignatureRequestSummary[] }>('GET', '/api/v1/me/signature-requests', { token });
  }

  ceremony(token: string, id: string) {
    return this.#call<CeremonyView>('GET', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}`, { token });
  }

  signingRequest(token: string, id: string) {
    return this.#call<SigningRequest>('POST', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}/request`, { token, body: {} });
  }

  submitSignature(token: string, id: string, vc: unknown) {
    return this.#call<CeremonyView>('POST', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}/sign`, { token, body: { vc } });
  }

  // ── AI agents ───────────────────────────────────────────────────────────

  agents(token: string) {
    return this.#call<{ agents: AgentView[]; canAdd: boolean; /** Absent on servers where `canAdd` covers both. */ canHire?: boolean; perSponsor: number; hosting?: HostingInfo | null }>('GET', '/api/v1/org/agents', { token });
  }

  agent(token: string, id: string) {
    return this.#call<{ agent: AgentView }>('GET', `/api/v1/org/agents/${encodeURIComponent(id)}`, { token });
  }

  /** A one-time link for the program that runs the agent. You are asked to be its sponsor. */
  createAgentLink(token: string) {
    return this.#call<{ link: string; expiresAt: string }>('POST', '/api/v1/org/agents/links', { token, body: {} });
  }

  /** Ask the organization's agent service for an agent. You are asked to sign for it once it is there. */
  orderAgent(token: string, body: { name: string; about: string; settings: HostingSettings; role?: HireRole }) {
    return this.#call<{ id: string }>('POST', '/api/v1/org/agents/hosting', { token, body });
  }

  /** Offer an agent the role it was hired into, after that did not work the first time. */
  retryAgentHire(token: string, id: string) {
    return this.#call<{ agent: AgentView }>('POST', `/api/v1/org/agents/${encodeURIComponent(id)}/hire`, { token, body: {} });
  }

  retryAgentOrder(token: string, id: string) {
    return this.#call<{ ok: true }>('POST', `/api/v1/org/agents/hosting/${encodeURIComponent(id)}/retry`, { token, body: {} });
  }

  cancelAgentOrder(token: string, id: string) {
    return this.#call<{ ok: true }>('DELETE', `/api/v1/org/agents/hosting/${encodeURIComponent(id)}`, { token });
  }

  changeAgentHosting(token: string, id: string, settings: HostingSettings) {
    return this.#call<{ agent: AgentView }>('PUT', `/api/v1/org/agents/${encodeURIComponent(id)}/hosting`, { token, body: { settings } });
  }

  /** For the agent service, with the token it shares with this organization's server. */
  agentHostSync(hostToken: string, report: HostReport) {
    return this.#call<HostPlan>('POST', '/api/v1/agent-host/sync', { token: hostToken, body: report });
  }

  /** Answer for an agent (or for longer for yours): returns what to sign on the phone. */
  sponsorAgent(token: string, id: string) {
    return this.#call<{ ceremonyId: string }>('POST', `/api/v1/org/agents/${encodeURIComponent(id)}/sponsor`, { token, body: {} });
  }

  /** A code for one AI tool to sign in as an agent you answer for. An earlier unused one stops working. */
  agentConnectCode(token: string, id: string) {
    return this.#call<AgentConnectCode>('POST', `/api/v1/org/agents/${encodeURIComponent(id)}/tools/code`, { token, body: {} });
  }

  disconnectAgentTool(token: string, id: string, toolId: string) {
    return this.#call<{ agent: AgentView }>('DELETE', `/api/v1/org/agents/${encodeURIComponent(id)}/tools/${encodeURIComponent(toolId)}`, { token });
  }

  changeAgent(token: string, id: string, change: 'pause' | 'resume' | 'end' | 'step-back', reason = '') {
    return this.#call<{ agent: AgentView }>('POST', `/api/v1/org/agents/${encodeURIComponent(id)}/${change}`, { token, body: { reason } });
  }

  /** What it did, latest first, for its sponsor and organization admins. `before`: the id of the last one shown. */
  agentActivity(token: string, id: string, before?: number) {
    return this.#call<{ actions: AgentAction[] }>('GET', `/api/v1/org/agents/${encodeURIComponent(id)}/activity${before ? `?before=${before}` : ''}`, { token });
  }

  // The agent door, for the program that runs an agent (see AgentClient).

  agentLink(linkToken: string) {
    return this.#call<{ orgName: string; domain: string; sponsor: string; expiresAt: string }>('GET', `/api/v1/agent/link?token=${encodeURIComponent(linkToken)}`);
  }

  agentConnect(body: { token: string; name: string; about: string; nonce: string; signature: string; keyLabel?: string } & IdentityPresentation) {
    return this.#call<{ orgName: string; did: string; sponsor: string }>('POST', '/api/v1/agent/connect', { body });
  }

  agentLogin(body: { did: string; nonce: string; signature: string; delegation: unknown }) {
    return this.#call<{ accessToken: string; expiresAt: string }>('POST', '/api/v1/agent/login', { body });
  }

  agentMe(token: string) {
    return this.#call<AgentSelf>('GET', '/api/v1/agent/me', { token });
  }

  agentReportUse(token: string, use: AgentUse) {
    return this.#call<{ ok: true }>('POST', '/api/v1/agent/use', { token, body: use });
  }

  agentCredentials(token: string) {
    return this.#call<{ credentials: Array<{ uuid: string; revoked: boolean; vc: Record<string, any> }> }>('GET', '/api/v1/agent/credentials', { token });
  }

  agentSigningRequest(token: string, id: string) {
    return this.#call<SigningRequest>('POST', `/api/v1/agent/signatures/${encodeURIComponent(id)}/request`, { token, body: {} });
  }

  agentSubmitSignature(token: string, id: string, vc: unknown) {
    return this.#call<AgentSelf>('POST', `/api/v1/agent/signatures/${encodeURIComponent(id)}/sign`, { token, body: { vc } });
  }

  agentDeclineRole(token: string, assignmentId: string) {
    return this.#call<AgentSelf>('POST', `/api/v1/agent/roles/${encodeURIComponent(assignmentId)}/decline`, { token, body: {} });
  }

  // ── decisions ───────────────────────────────────────────────────────────

  decisions(token: string, opts: { circleId?: string | null; status?: DecisionStatus } = {}) {
    return this.#call<{ decisions: DecisionSummary[] }>('GET', `/api/v1/decisions${scopeQuery(opts)}`, { token });
  }
  decision(token: string, id: string) {
    return this.#call<DecisionDetail>('GET', `/api/v1/decisions/${encodeURIComponent(id)}`, { token });
  }
  createDecision(token: string, body: NewDecision) {
    return this.#call<DecisionDetail>('POST', '/api/v1/decisions', { token, body });
  }
  /** start | pause | resume | cancel | advance (skip: true to skip the current step). */
  decisionAction(token: string, id: string, action: 'take-on' | 'start' | 'pause' | 'resume' | 'cancel' | 'advance', body: Record<string, unknown> = {}) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/${action}`, { token, body });
  }
  reopenDecisionStep(token: string, id: string, stepId: string, reason: string) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/steps/${encodeURIComponent(stepId)}/reopen`, { token, body: { reason } });
  }
  amendProposal(token: string, id: string, text: string, note = '') {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/proposal`, { token, body: { text, note } });
  }
  setDecisionParticipant(token: string, id: string, did: string, remove = false) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/participants`, { token, body: { did, remove } });
  }
  setPosition(token: string, id: string, position: Position) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/position`, { token, body: { position } });
  }
  raiseObjection(token: string, id: string, text: string) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/objections`, { token, body: { text } });
  }
  updateObjection(token: string, objectionId: string, action: 'withdraw' | 'resolving' | 'resolve', resolution?: string) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decision-objections/${encodeURIComponent(objectionId)}`, { token, body: { action, resolution } });
  }
  addDecisionComment(token: string, id: string, content: string, opts: { kind?: string; parentId?: string } = {}) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/comments`, { token, body: { content, ...opts } });
  }
  setSuggestionStatus(token: string, commentId: string, status: 'integrated' | 'declined' | 'pending') {
    return this.#call<DecisionDetail>('POST', `/api/v1/decision-comments/${encodeURIComponent(commentId)}/suggestion`, { token, body: { status } });
  }
  finalizeDecision(token: string, id: string, outcome: string, rationale = '', tasks: DecisionTaskInput[] = []) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/finalize`, { token, body: { outcome, rationale, ...(tasks.length ? { tasks } : {}) } });
  }
  /** Take back an unsigned decision record so it can be corrected. */
  withdrawDecisionRecord(token: string, id: string) {
    return this.#call<DecisionDetail>('POST', `/api/v1/decisions/${encodeURIComponent(id)}/withdraw-record`, { token, body: {} });
  }
  decisionRecords(token: string, id: string) {
    return this.#call<{ recordsDigest: string; currentDigest: string; unchanged: boolean; records: Record<string, any>; record: Record<string, any> }>('GET', `/api/v1/decisions/${encodeURIComponent(id)}/records`, { token });
  }

  // ── chat (ciphertext only; see chat/chat-engine.ts) ─────────────────────

  chatMe(token: string) {
    return this.#call<{ deviceId: string }>('GET', '/api/v1/chat/me', { token });
  }
  /** Where to send word when this phone's app is closed: the handle `registerPhone` gave for this organization. */
  registerPushToken(token: string, handle: string | null) {
    return this.#call<{ deviceId: string; push: boolean }>('POST', '/api/v1/chat/push-token', { token, body: { token: handle } });
  }
  chatDirectory(token: string, dids: string[]) {
    return this.#call<{ members: import('./chat/directory.js').DirectoryEntry[] }>('GET', `/api/v1/chat/directory?dids=${encodeURIComponent(dids.join(','))}`, { token });
  }
  conversations(token: string) {
    return this.#call<{ conversations: ConversationSummary[] }>('GET', '/api/v1/chat/conversations', { token });
  }
  startConversation(token: string, body: { kind: 'direct'; did: string } | { kind: 'adhoc'; title?: string; dids: string[] }) {
    return this.#call<{ id: string }>('POST', '/api/v1/chat/conversations', { token, body });
  }
  chatConversation(token: string, id: string) {
    return this.#call<ConversationDetail>('GET', `/api/v1/chat/conversations/${encodeURIComponent(id)}`, { token });
  }
  changeConversationMembers(token: string, id: string, body: { add?: string[]; leave?: boolean }) {
    return this.#call<ConversationDetail | { left: true }>('POST', `/api/v1/chat/conversations/${encodeURIComponent(id)}/members`, { token, body });
  }
  publishSenderKey(token: string, id: string, body: { epoch: number; senderKeyId: string; envelopes: Array<{ recipientDeviceId: string; envelope: string }> }) {
    return this.#call<{ senderKeyId: string }>('POST', `/api/v1/chat/conversations/${encodeURIComponent(id)}/sender-keys`, { token, body });
  }
  chatKeyEnvelopes(token: string, after: number) {
    return this.#call<{
      envelopes: Array<{ senderKeyId: string; conversationId: string; epoch: number; senderDid: string; senderDeviceId: string; envelope: string }>;
      cursor: number;
    }>('GET', `/api/v1/chat/keys?after=${after}`, { token });
  }
  sendChatMessage(token: string, id: string, body: { epoch: number; senderKeyId: string; encoding: string; payload: string }) {
    return this.#call<{ seq: number }>('POST', `/api/v1/chat/conversations/${encodeURIComponent(id)}/messages`, { token, body });
  }
  chatMessages(token: string, id: string, after = 0) {
    return this.#call<{ messages: Array<{ seq: number; epoch: number; senderKeyId: string; encoding: string; payload: string; removed?: boolean; createdAt: string; senderDid: string; senderName: string }> }>(
      'GET', `/api/v1/chat/conversations/${encodeURIComponent(id)}/messages?after=${after}`, { token });
  }
  markChatRead(token: string, id: string, seq: number) {
    return this.#call<{ read: number }>('POST', `/api/v1/chat/conversations/${encodeURIComponent(id)}/read`, { token, body: { seq } });
  }
  /** Long poll: resolves when there is something after `since`, or after `wait` seconds. */
  chatEvents(token: string, since: number, wait = 25, signal?: AbortSignal) {
    return this.events(token, { since }, wait, signal);
  }

  /**
   * Live updates: resolves at once if there are chat messages after `since` or
   * notifications after `notificationsSince`, else when something happens or
   * after `wait` seconds.
   */
  events(token: string, cursors: { since: number; notificationsSince?: number }, wait = 25, signal?: AbortSignal) {
    const n = cursors.notificationsSince !== undefined ? `&nsince=${cursors.notificationsSince}` : '';
    return this.#call<LiveUpdate>('GET', `/api/v1/events?since=${cursors.since}${n}&wait=${wait}`, { token, signal });
  }

  // ── purpose, metrics, AI ────────────────────────────────────────────────

  purpose(token: string) {
    return this.#call<PurposeView>('GET', '/api/v1/purpose', { token });
  }
  updatePurpose(token: string, body: { mission?: string; vision?: string; values?: PurposeValue[]; keywords?: string[]; changeReason?: string; decisionId?: string }) {
    return this.#call<PurposeView>('PUT', '/api/v1/purpose', { token, body });
  }
  metrics(token: string, opts: { circleId?: string; period?: MetricsPeriod } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    if (opts.period) q.set('period', opts.period);
    return this.#call<MetricsDashboard>('GET', `/api/v1/metrics${q.size ? `?${q}` : ''}`, { token });
  }

  // ── payments ───────────────────────────────────────────────────────────
  payments(token: string) {
    return this.#call<PaymentsOverview>('GET', '/api/v1/payments', { token });
  }
  /** Ask for the payment page of something the organization collects for. */
  startPayment(token: string, body: { itemId: string; amountMinor?: number }) {
    return this.#call<{ payment: Payment; url: string }>('POST', '/api/v1/payments/start', { token, body });
  }
  /** Ask Stripe now, in case its message has not arrived. */
  checkPayment(token: string, id: string) {
    return this.#call<{ payment: Payment }>('POST', `/api/v1/payments/${encodeURIComponent(id)}/check`, { token, body: {} });
  }
  stopRenewal(token: string, id: string) {
    return this.#call<{ payment: Payment }>('POST', `/api/v1/payments/${encodeURIComponent(id)}/stop-renewal`, { token, body: {} });
  }
  requestReimbursement(token: string, body: { payerDid: string; amountMinor: number; reason: string }) {
    return this.#call<{ payment: Payment }>('POST', '/api/v1/payments/requests', { token, body });
  }
  answerReimbursement(token: string, id: string, answer: 'sent' | 'received' | 'declined' | 'cancelled') {
    return this.#call<{ payment: Payment }>('POST', `/api/v1/payments/requests/${encodeURIComponent(id)}`, { token, body: { answer } });
  }
  paymentSettings(token: string) {
    return this.#call<PaymentSettings>('GET', '/api/v1/payments/settings', { token });
  }
  setMemberPayments(token: string, enabled: boolean) {
    return this.#call<PaymentSettings>('PUT', '/api/v1/payments/settings/members', { token, body: { enabled } });
  }
  setStripe(token: string, body: { apiKey?: string; enabled?: boolean; confirmed?: boolean }) {
    return this.#call<PaymentSettings>('PUT', '/api/v1/payments/settings/stripe', { token, body });
  }
  removeStripe(token: string) {
    return this.#call<PaymentSettings>('DELETE', '/api/v1/payments/settings/stripe', { token });
  }
  setPaymentLink(token: string, body: { url?: string; enabled?: boolean; confirmed?: boolean }) {
    return this.#call<PaymentSettings>('PUT', '/api/v1/payments/settings/link', { token, body });
  }
  createPaymentItem(token: string, body: NewPaymentItem) {
    return this.#call<{ item: PaymentItem }>('POST', '/api/v1/payments/items', { token, body });
  }
  archivePaymentItem(token: string, id: string, archived: boolean) {
    return this.#call<{ item: PaymentItem }>('PATCH', `/api/v1/payments/items/${encodeURIComponent(id)}`, { token, body: { archived } });
  }
  /** Who has paid a fee, and who is behind. For those who manage payments. */
  feeStanding(token: string, id: string) {
    return this.#call<{ item: PaymentItem; members: FeeStanding[] }>('GET', `/api/v1/payments/items/${encodeURIComponent(id)}/standing`, { token });
  }
  /** Everyone's payments, newest first. For those who manage payments. */
  allPayments(token: string, before?: string) {
    return this.#call<{ payments: Payment[]; more: boolean }>('GET', `/api/v1/payments/all${before ? `?before=${encodeURIComponent(before)}` : ''}`, { token });
  }
  /** Money that arrived outside Stripe. */
  recordPayment(token: string, body: { paymentId: string } | { itemId: string; did: string; amountMinor?: number }) {
    return this.#call<{ payment: Payment }>('POST', '/api/v1/payments/record', { token, body });
  }
  /** Money from the organization's own link that never arrived. */
  dismissPayment(token: string, id: string) {
    return this.#call<{ payment: Payment }>('POST', `/api/v1/payments/${encodeURIComponent(id)}/dismiss`, { token, body: {} });
  }

  // ── finances ───────────────────────────────────────────────────────────
  finances(token: string, opts: { circleId?: string } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    return this.#call<FinanceDashboard>('GET', `/api/v1/finances${q.size ? `?${q}` : ''}`, { token });
  }
  financeTransactions(token: string, opts: { circleId?: string; kind?: TransactionKind } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    if (opts.kind) q.set('kind', opts.kind);
    return this.#call<FinanceTransactions>('GET', `/api/v1/finances/transactions${q.size ? `?${q}` : ''}`, { token });
  }
  createTransaction(token: string, body: NewTransaction) {
    // An expense that must wait for approval is not recorded yet: `request` instead of `transaction`.
    return this.#call<{ transaction: FinanceTransaction | null; request?: RoleRequest }>('POST', '/api/v1/finances/transactions', { token, body });
  }
  updateTransaction(token: string, id: string, body: Partial<NewTransaction>) {
    return this.#call<{ transaction: FinanceTransaction }>('PATCH', `/api/v1/finances/transactions/${encodeURIComponent(id)}`, { token, body });
  }
  voidTransaction(token: string, id: string) {
    return this.#call<{ transaction: FinanceTransaction }>('POST', `/api/v1/finances/transactions/${encodeURIComponent(id)}/void`, { token, body: {} });
  }
  financeBudgets(token: string, opts: { circleId?: string } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    return this.#call<{ budgets: FinanceBudget[] }>('GET', `/api/v1/finances/budgets${q.size ? `?${q}` : ''}`, { token });
  }
  createBudget(token: string, body: NewBudget) {
    return this.#call<{ budget: FinanceBudget }>('POST', '/api/v1/finances/budgets', { token, body });
  }
  updateBudget(token: string, id: string, body: Partial<NewBudget>) {
    return this.#call<{ budget: FinanceBudget }>('PATCH', `/api/v1/finances/budgets/${encodeURIComponent(id)}`, { token, body });
  }
  closeBudget(token: string, id: string) {
    return this.#call<{ budget: FinanceBudget }>('POST', `/api/v1/finances/budgets/${encodeURIComponent(id)}/close`, { token, body: {} });
  }
  financeBalances(token: string) {
    return this.#call<{ balances: FinanceBalance[] }>('GET', '/api/v1/finances/balances', { token });
  }
  createBalance(token: string, body: NewBalance) {
    return this.#call<{ balance: FinanceBalance }>('POST', '/api/v1/finances/balances', { token, body });
  }
  updateBalance(token: string, id: string, body: Partial<NewBalance>) {
    return this.#call<{ balance: FinanceBalance }>('PATCH', `/api/v1/finances/balances/${encodeURIComponent(id)}`, { token, body });
  }
  voidBalance(token: string, id: string) {
    return this.#call<{ balance: FinanceBalance }>('POST', `/api/v1/finances/balances/${encodeURIComponent(id)}/void`, { token, body: {} });
  }

  aiStatus(token: string) {
    return this.#call<{ enabled: boolean }>('GET', '/api/v1/ai/status', { token });
  }
  aiProviders(token: string) {
    return this.#call<{ providers: AiProvider[]; defaults: Record<AiProviderKind, string | null> }>('GET', '/api/v1/ai/providers', { token });
  }
  addAiProvider(token: string, body: { kind: AiProviderKind; model?: string; baseUrl?: string; apiKey?: string; label?: string }) {
    return this.#call<{ providers: AiProvider[] }>('POST', '/api/v1/ai/providers', { token, body });
  }
  updateAiProvider(token: string, id: string, body: { enabled?: boolean; model?: string; label?: string; baseUrl?: string; apiKey?: string; move?: 'up' | 'down' }) {
    return this.#call<{ providers: AiProvider[] }>('PATCH', `/api/v1/ai/providers/${encodeURIComponent(id)}`, { token, body });
  }
  removeAiProvider(token: string, id: string) {
    return this.#call<{ providers: AiProvider[] }>('DELETE', `/api/v1/ai/providers/${encodeURIComponent(id)}`, { token });
  }
  testAiProvider(token: string, id: string) {
    return this.#call<{ ok: boolean; reply?: string; error?: string; ms: number }>('POST', `/api/v1/ai/providers/${encodeURIComponent(id)}/test`, { token, body: {} });
  }
  aiUsage(token: string) {
    return this.#call<AiUsage>('GET', '/api/v1/ai/usage', { token });
  }
  decisionAssistant(token: string, decisionId: string) {
    return this.#call<AssistantView>('GET', `/api/v1/decisions/${encodeURIComponent(decisionId)}/assistant`, { token });
  }
  /** Before finalizing: the assistant's check (when set up), final-review state and warnings. */
  finalizeCheck(token: string, decisionId: string) {
    return this.#call<FinalizeCheck>('POST', `/api/v1/decisions/${encodeURIComponent(decisionId)}/finalize-check`, { token, body: {} });
  }
  requestFinalReview(token: string, decisionId: string) {
    return this.#call<AssistantView>('POST', `/api/v1/decisions/${encodeURIComponent(decisionId)}/final-review`, { token, body: {} });
  }
  respondFinalReview(token: string, decisionId: string, approved: boolean, feedback = '') {
    return this.#call<AssistantView>('POST', `/api/v1/decisions/${encodeURIComponent(decisionId)}/final-review/respond`, { token, body: { approved, feedback } });
  }
  startAiConversation(token: string, kind: AiConversationKind, context: Record<string, string | undefined> = {}) {
    return this.#call<{ conversation: AiConversation }>('POST', '/api/v1/ai/conversations', { token, body: { kind, context } });
  }
  sayInAiConversation(token: string, id: string, content: string) {
    return this.#call<{ conversation: AiConversation }>('POST', `/api/v1/ai/conversations/${encodeURIComponent(id)}/messages`, { token, body: { content } });
  }
  finishAiConversation(token: string, id: string) {
    return this.#call<{ conversation: AiConversation }>('POST', `/api/v1/ai/conversations/${encodeURIComponent(id)}/finish`, { token, body: {} });
  }
  deleteAiConversation(token: string, id: string) {
    return this.#call<{ ok: boolean }>('DELETE', `/api/v1/ai/conversations/${encodeURIComponent(id)}`, { token });
  }
  askDecisionAssistant(token: string, decisionId: string, kind: AnalysisKind) {
    return this.#call<AssistantView>('POST', `/api/v1/decisions/${encodeURIComponent(decisionId)}/assistant`, { token, body: { kind } });
  }

  // ── peer relationships (the ceremony relay; credentials stay on phones) ─

  createConnection(token: string, did?: string) {
    return this.#call<{ session: ConnectionSession; link: string | null }>('POST', '/api/v1/relationships', { token, body: did ? { did } : {} });
  }
  joinConnection(token: string, code: string) {
    return this.#call<{ session: ConnectionSession }>('POST', '/api/v1/relationships/join', { token, body: { token: code } });
  }
  connection(token: string, id: string) {
    return this.#call<{ session: ConnectionSession }>('GET', `/api/v1/relationships/${encodeURIComponent(id)}`, { token });
  }
  pendingConnections(token: string) {
    return this.#call<{ sessions: ConnectionSession[] }>('GET', '/api/v1/relationships/pending', { token });
  }
  connectionStep(token: string, id: string, step: 'request' | 'accept', signed: unknown) {
    return this.#call<{ session: ConnectionSession }>('POST', `/api/v1/relationships/${encodeURIComponent(id)}/${step}`, { token, body: { signed } });
  }
  uploadConnectionVrc(token: string, id: string, vc: unknown) {
    return this.#call<{ session: ConnectionSession }>('POST', `/api/v1/relationships/${encodeURIComponent(id)}/vrc`, { token, body: { vc } });
  }
  connectionReceived(token: string, id: string) {
    return this.#call<{ session: ConnectionSession }>('POST', `/api/v1/relationships/${encodeURIComponent(id)}/received`, { token, body: {} });
  }
  declineConnection(token: string, id: string) {
    return this.#call<{ session: ConnectionSession }>('POST', `/api/v1/relationships/${encodeURIComponent(id)}/decline`, { token, body: {} });
  }

  /** Organization admins: is there an update for the server, and how does one go? 404 on servers from before 1.0.12. */
  serverUpdate(token: string) {
    return this.#call<ServerUpdate>('GET', '/api/v1/org/server-update', { token });
  }
  /** Starts it. The server is away for a while after that. `version` is the one that was offered. */
  startServerUpdate(token: string, version: string) {
    return this.#call<ServerUpdate>('POST', '/api/v1/org/server-update', { token, body: { version } });
  }

  /** Whether it updates itself at night, and on whose clock. Since 1.0.16. */
  setNightlyUpdates(token: string, set: { nightly?: boolean; timeZone?: string }) {
    return this.#call<ServerUpdate>('PUT', '/api/v1/org/server-update', { token, body: set });
  }

  /** Organization admins: when the last backup was, and whether they stopped. 404 on servers from before 1.0.17. */
  backups(token: string) {
    return this.#call<BackupStatus>('GET', '/api/v1/org/backups', { token });
  }

  /** Organization admins: changes and sign-in attempts, newest first (100 at a time). */
  auditLog(token: string, opts: { before?: number; did?: string; failures?: boolean } = {}) {
    const q = new URLSearchParams();
    if (opts.before) q.set('before', String(opts.before));
    if (opts.did) q.set('did', opts.did);
    if (opts.failures) q.set('failures', '1');
    return this.#call<{ entries: AuditEntry[] }>('GET', `/api/v1/audit${q.size ? `?${q}` : ''}`, { token });
  }

  // ── meetings ────────────────────────────────────────────────────────────

  meetings(token: string, opts: { circleId?: string | null; from?: string; to?: string } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId === null) q.set('org', '1'); else if (opts.circleId) q.set('circleId', opts.circleId);
    if (opts.from) q.set('from', opts.from);
    if (opts.to) q.set('to', opts.to);
    return this.#call<{ occurrences: MeetingOccurrence[] }>('GET', `/api/v1/meetings${q.size ? `?${q}` : ''}`, { token });
  }
  meeting(token: string, id: string) {
    return this.#call<MeetingDetail>('GET', `/api/v1/meetings/${encodeURIComponent(id)}`, { token });
  }
  scheduleMeeting(token: string, body: NewMeeting) {
    return this.#call<MeetingDetail>('POST', '/api/v1/meetings', { token, body });
  }
  updateMeeting(token: string, id: string, body: Partial<NewMeeting>) {
    return this.#call<MeetingDetail>('PATCH', `/api/v1/meetings/${encodeURIComponent(id)}`, { token, body });
  }
  cancelMeeting(token: string, id: string) {
    return this.#call<MeetingDetail>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/cancel`, { token, body: {} });
  }
  rsvp(token: string, id: string, rsvp: 'yes' | 'maybe' | 'no', occurrenceStart?: string) {
    return this.#call<MeetingDetail>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/rsvp`, { token, body: { rsvp, occurrenceStart } });
  }
  setMeetingParticipants(token: string, id: string, body: { add?: string[]; remove?: string[] }) {
    return this.#call<MeetingDetail>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/participants`, { token, body });
  }
  /** Open (create if needed) the session of one occurrence. */
  openMeetingSession(token: string, meetingId: string, occurrenceStart: string) {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meetings/${encodeURIComponent(meetingId)}/sessions`, { token, body: { occurrenceStart } });
  }
  meetingSession(token: string, id: string) {
    return this.#call<MeetingSessionDetail>('GET', `/api/v1/meeting-sessions/${encodeURIComponent(id)}`, { token });
  }
  changeMeetingSession(token: string, id: string, body: { startsAt?: string; endsAt?: string; cancel?: boolean }) {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(id)}/change`, { token, body });
  }
  addAgendaItem(token: string, sessionId: string, body: { kind?: AgendaItemKind; title?: string; description?: string; minutes?: number; tensionId?: string }) {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(sessionId)}/agenda`, { token, body });
  }
  agendaFromTensions(token: string, sessionId: string) {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(sessionId)}/agenda/from-tensions`, { token, body: {} });
  }
  updateAgendaItem(token: string, itemId: string, body: { status?: string; outcome?: string; title?: string; description?: string; move?: 'up' | 'down' }) {
    return this.#call<MeetingSessionDetail>('PATCH', `/api/v1/meeting-agenda-items/${encodeURIComponent(itemId)}`, { token, body });
  }
  /** "Decide now": a live decision from an agenda item. */
  decideNow(token: string, itemId: string, body: { decisionType?: DecisionType; title?: string; proposal?: string } = {}) {
    return this.#call<MeetingSessionDetail & { decisionId: string }>('POST', `/api/v1/meeting-agenda-items/${encodeURIComponent(itemId)}/decide`, { token, body });
  }
  saveMeetingNotes(token: string, sessionId: string, body: { notes?: string; actionItems?: Array<{ text: string; owner?: string | null; done?: boolean }>; attendance?: string[] }) {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(sessionId)}/notes`, { token, body });
  }
  meetingSessionAction(token: string, sessionId: string, action: 'start' | 'end') {
    return this.#call<MeetingSessionDetail>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(sessionId)}/${action}`, { token, body: {} });
  }
  /** Ask the facilitator to sign the minutes (signed on the phone via signRequest). */
  requestMinutesSignature(token: string, sessionId: string) {
    return this.#call<{ ceremonyId: string }>('POST', `/api/v1/meeting-sessions/${encodeURIComponent(sessionId)}/sign-minutes`, { token, body: {} });
  }
  /** Your private calendar feed address (shown once; `rotate` replaces it). */
  calendarFeed(token: string, rotate = false) {
    return this.#call<{ exists: boolean; url: string | null; note: string }>('POST', '/api/v1/calendar/feed', { token, body: { rotate } });
  }
  removeCalendarFeed(token: string) {
    return this.#call<{ exists: boolean }>('DELETE', '/api/v1/calendar/feed', { token });
  }

  // ── a Space's skills and assets (D-34) ──────────────────────────────────

  spaceSkills(token: string, circleId: string) {
    return this.#call<SpaceSkills>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/skills`, { token });
  }
  createSpaceSkill(token: string, circleId: string, body: { name: string; description?: string; category?: string }) {
    return this.#call<SpaceSkills>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/skills`, { token, body });
  }
  spaceAssets(token: string, circleId: string) {
    return this.#call<{ assets: SpaceAsset[]; canAdd?: boolean }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/assets`, { token });
  }
  updateSpaceAsset(token: string, circleId: string, assetId: string, body: { name?: string; contentRef?: string; contentDigest?: string | null; shareId?: string }) {
    return this.#call<{ assets: SpaceAsset[] }>('PATCH', `/api/v1/circles/${encodeURIComponent(circleId)}/assets/${encodeURIComponent(assetId)}`, { token, body });
  }
  removeSpaceAsset(token: string, circleId: string, assetId: string) {
    return this.#call<{ removed: true }>('DELETE', `/api/v1/circles/${encodeURIComponent(circleId)}/assets/${encodeURIComponent(assetId)}`, { token });
  }
  createSpaceAsset(token: string, circleId: string, body: { name: string; kind?: SpaceAsset['kind']; contentRef: string; contentDigest?: string | null; mime?: string | null; shareId?: string }) {
    return this.#call<{ id?: string; assets: SpaceAsset[] }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/assets`, { token, body });
  }
  addSpaceAssetVersion(token: string, circleId: string, assetId: string, body: { contentRef?: string; contentDigest?: string | null; note?: string }) {
    return this.#call<{ assets: SpaceAsset[] }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/assets/${encodeURIComponent(assetId)}/versions`, { token, body });
  }

  // ── a group's workboards and tasks (D-34) ──────────────────────────────

  workboards(token: string, circleId: string) {
    return this.#call<{ workboards: Workboard[] }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards`, { token });
  }
  workboard(token: string, circleId: string, boardId: string) {
    return this.#call<{ workboard: Workboard }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards/${encodeURIComponent(boardId)}`, { token });
  }
  createWorkboard(token: string, circleId: string, body: { name: string; description?: string; columns: WorkboardColumn[]; isDefault?: boolean }) {
    return this.#call<{ workboard: Workboard }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards`, { token, body });
  }
  updateWorkboard(token: string, circleId: string, boardId: string, body: { name?: string; description?: string; columns?: WorkboardColumn[]; doneColumnId?: string | null }) {
    return this.#call<{ workboard: Workboard }>('PATCH', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards/${encodeURIComponent(boardId)}`, { token, body });
  }
  deleteWorkboard(token: string, circleId: string, boardId: string) {
    return this.#call<{ removed: true }>('DELETE', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards/${encodeURIComponent(boardId)}`, { token });
  }

  tasks(token: string, circleId: string) {
    return this.#call<{ tasks: Task[] }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks`, { token });
  }
  task(token: string, circleId: string, taskId: string) {
    return this.#call<{ task: Task }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}`, { token });
  }
  createTask(token: string, circleId: string, body: TaskInput) {
    return this.#call<{ task: Task }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks`, { token, body });
  }
  taskComments(token: string, circleId: string, taskId: string) {
    return this.#call<{ comments: TaskComment[] }>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}/comments`, { token });
  }
  addTaskComment(token: string, circleId: string, taskId: string, content: string) {
    return this.#call<{ comments: TaskComment[] }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}/comments`, { token, body: { content } });
  }
  removeTaskComment(token: string, circleId: string, taskId: string, commentId: string) {
    return this.#call<{ comments: TaskComment[] }>('DELETE', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(commentId)}`, { token });
  }
  /** The Decision Log of a circle, or of the organization (`ORG_SCOPE`). */
  decisionLog(token: string, circleId: string) {
    return this.#call<DecisionLog>('GET', `/api/v1/circles/${encodeURIComponent(circleId)}/decision-log`, { token });
  }
  /** Every ordinary board of the circles you are in. */
  myWorkboards(token: string) {
    return this.#call<{ workboards: Array<{ id: string; name: string; circleId: string; circleName: string }> }>('GET', '/api/v1/me/workboards', { token });
  }
  /** Take a task off its board and put it on another, in the same circle or another one. */
  moveTaskToBoard(token: string, circleId: string, taskId: string, to: { circleId: string; workboardId: string }) {
    return this.#call<{ task: Task }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}/board`, { token, body: to });
  }
  updateTask(token: string, circleId: string, taskId: string, body: Partial<TaskInput>) {
    return this.#call<{ task: Task }>('PATCH', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}`, { token, body });
  }
  setTaskArchived(token: string, circleId: string, taskId: string, archive: boolean) {
    return this.#call<{ task: Task }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}/${archive ? 'archive' : 'unarchive'}`, { token, body: {} });
  }
  deleteTask(token: string, circleId: string, taskId: string) {
    return this.#call<{ removed: true }>('DELETE', `/api/v1/circles/${encodeURIComponent(circleId)}/tasks/${encodeURIComponent(taskId)}`, { token });
  }
  moveTaskOnBoard(token: string, circleId: string, boardId: string, taskId: string, columnId: string, position: number) {
    // A task that needs approval to be finished stays where it is, and `request` says so.
    return this.#call<{ task: Task; request?: RoleRequest }>('PUT', `/api/v1/circles/${encodeURIComponent(circleId)}/workboards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}/move`, { token, body: { columnId, position } });
  }

  // ── documents (a Space's, or without `circleId` your own that an earlier app kept here: read or remove only) ──────────────────────────

  documents(token: string, circleId?: string) {
    const path = circleId ? `/api/v1/circles/${encodeURIComponent(circleId)}/documents` : '/api/v1/me/documents';
    return this.#call<{ documents: DocumentSummary[]; canAdd?: boolean }>('GET', path, { token });
  }
  document(token: string, docId: string, circleId?: string) {
    const path = circleId ? `/api/v1/circles/${encodeURIComponent(circleId)}/documents/${encodeURIComponent(docId)}` : `/api/v1/me/documents/${encodeURIComponent(docId)}`;
    return this.#call<{ document: DocumentDetail }>('GET', path, { token });
  }
  createDocument(token: string, circleId: string, body: { title: string; description?: string; content?: string; docType?: DocumentDetail['docType']; tags?: string[]; shareId?: string }) {
    return this.#call<{ document: DocumentDetail }>('POST', `/api/v1/circles/${encodeURIComponent(circleId)}/documents`, { token, body });
  }
  updateDocument(token: string, docId: string, body: { title?: string; description?: string; content?: string; docType?: DocumentDetail['docType']; tags?: string[]; shareId?: string }, circleId: string) {
    return this.#call<{ document: DocumentDetail }>('PATCH', `/api/v1/circles/${encodeURIComponent(circleId)}/documents/${encodeURIComponent(docId)}`, { token, body });
  }
  deleteDocument(token: string, docId: string, circleId?: string) {
    const path = circleId ? `/api/v1/circles/${encodeURIComponent(circleId)}/documents/${encodeURIComponent(docId)}` : `/api/v1/me/documents/${encodeURIComponent(docId)}`;
    return this.#call<{ removed: true }>('DELETE', path, { token });
  }
  documentEvents(token: string, docId: string, circleId?: string) {
    const path = circleId ? `/api/v1/circles/${encodeURIComponent(circleId)}/documents/${encodeURIComponent(docId)}/events` : `/api/v1/me/documents/${encodeURIComponent(docId)}/events`;
    return this.#call<{ events: DocumentEvent[] }>('GET', path, { token });
  }


  /** Connections an earlier app copied here; they now stay on the phone. */
  myRelationships(token: string) {
    return this.#call<{ relationships: Array<{ peerDid: string; peerName: string; status: string }> }>('GET', '/api/v1/me/relationships', { token });
  }
  /** Copies left by earlier versions; nothing sends new ones. */
  myAssets(token: string) {
    return this.#call<{ assets: PersonalAsset[] }>('GET', '/api/v1/me/assets', { token });
  }
  mySkills(token: string) {
    return this.#call<MySkills>('GET', '/api/v1/me/skills', { token });
  }
  /** Phone only: replace your whole set in this organization. `applied` is false when it already has a newer one. */
  setMySkills(token: string, snapshot: SkillSnapshot) {
    return this.#call<{ applied: boolean; revision: number }>('PUT', '/api/v1/me/skills', { token, body: snapshot });
  }
  /** Your profile as this organization has it. */
  myProfile(token: string) {
    return this.#call<MyOrgProfile>('GET', '/api/v1/me/org-profile', { token });
  }
  /** Replaces it. Phone only. */
  setMyProfile(token: string, body: ProfileSend) {
    return this.#call<{ applied: boolean; revision: number }>('PUT', '/api/v1/me/org-profile', { token, body });
  }

  // ── notifications ───────────────────────────────────────────────────────

  notifications(token: string, opts: { before?: number; unread?: boolean } = {}) {
    const q = [opts.before ? `before=${opts.before}` : '', opts.unread ? 'unread=1' : ''].filter(Boolean).join('&');
    return this.#call<{ notifications: Notification[]; unread: number; more?: boolean }>('GET', `/api/v1/notifications${q ? `?${q}` : ''}`, { token });
  }
  markNotificationsRead(token: string, body: { ids?: number[]; all?: boolean }) {
    return this.#call<{ unread: number }>('POST', '/api/v1/notifications/read', { token, body });
  }

  // ── agreements ──────────────────────────────────────────────────────────

  agreements(token: string, opts: { circleId?: string | null } = {}) {
    return this.#call<{ agreements: AgreementSummary[] }>('GET', `/api/v1/agreements${scopeQuery(opts)}`, { token });
  }
  agreementsToSign(token: string) {
    return this.#call<{ agreements: AgreementSummary[] }>('GET', '/api/v1/me/agreements-to-sign', { token });
  }
  agreement(token: string, id: string) {
    return this.#call<AgreementDetail>('GET', `/api/v1/agreements/${encodeURIComponent(id)}`, { token });
  }
  createAgreement(token: string, body: NewAgreement) {
    return this.#call<AgreementDetail>('POST', '/api/v1/agreements', { token, body });
  }
  editAgreementDraft(token: string, id: string, body: Partial<Pick<NewAgreement, 'title' | 'content' | 'signerScope' | 'people' | 'threshold'>> & { changeNote?: string }) {
    return this.#call<AgreementDetail>('PATCH', `/api/v1/agreements/${encodeURIComponent(id)}/draft`, { token, body });
  }
  /** publish | new-version | retire */
  agreementAction(token: string, id: string, action: 'publish' | 'new-version' | 'retire') {
    return this.#call<AgreementDetail>('POST', `/api/v1/agreements/${encodeURIComponent(id)}/${action}`, { token, body: {} });
  }
  /** Prepare this member's signature; sign the returned ceremony on the phone. */
  requestAgreementSignature(token: string, id: string) {
    return this.#call<{ ceremonyId: string; version: number }>('POST', `/api/v1/agreements/${encodeURIComponent(id)}/sign`, { token, body: {} });
  }
  withdrawAgreementSignature(token: string, id: string, reason = '') {
    return this.#call<AgreementDetail>('POST', `/api/v1/agreements/${encodeURIComponent(id)}/withdraw-signature`, { token, body: { reason } });
  }

  // ── quick votes ─────────────────────────────────────────────────────────

  votes(token: string, opts: { circleId?: string | null } = {}) {
    return this.#call<{ votes: VoteSummary[] }>('GET', `/api/v1/votes${scopeQuery(opts)}`, { token });
  }
  vote(token: string, id: string) {
    return this.#call<VoteDetail>('GET', `/api/v1/votes/${encodeURIComponent(id)}`, { token });
  }
  createVote(token: string, body: NewVote) {
    return this.#call<VoteDetail>('POST', '/api/v1/votes', { token, body });
  }
  castVote(token: string, id: string, response: unknown) {
    return this.#call<VoteDetail>('POST', `/api/v1/votes/${encodeURIComponent(id)}/respond`, { token, body: { response } });
  }
  closeVote(token: string, id: string, cancel = false) {
    return this.#call<VoteDetail>('POST', `/api/v1/votes/${encodeURIComponent(id)}/${cancel ? 'cancel' : 'close'}`, { token, body: {} });
  }

  // ── tensions ────────────────────────────────────────────────────────────

  tensions(token: string, opts: { circleId?: string | null; includeClosed?: boolean } = {}) {
    const q = scopeQuery(opts);
    return this.#call<{ tensions: TensionSummary[] }>('GET', `/api/v1/tensions${q}${opts.includeClosed ? `${q ? '&' : '?'}closed=1` : ''}`, { token });
  }
  tension(token: string, id: string) {
    return this.#call<{ tension: TensionSummary; you: { isRaiser: boolean; canManage: boolean } }>('GET', `/api/v1/tensions/${encodeURIComponent(id)}`, { token });
  }
  raiseTension(token: string, body: NewTension) {
    return this.#call<{ tension: TensionSummary; you: { isRaiser: boolean; canManage: boolean } }>('POST', '/api/v1/tensions', { token, body });
  }
  updateTension(token: string, id: string, body: { title?: string; description?: string; kind?: string; status?: 'open' | 'resolved' | 'archived' }) {
    return this.#call<{ tension: TensionSummary; you: { isRaiser: boolean; canManage: boolean } }>('PATCH', `/api/v1/tensions/${encodeURIComponent(id)}`, { token, body });
  }
  tensionToProposal(token: string, id: string, body: Partial<NewDecision> = {}) {
    return this.#call<DecisionDetail>('POST', `/api/v1/tensions/${encodeURIComponent(id)}/proposal`, { token, body });
  }

  // ── governance rules (groupId null = the organization) ──────────────────

  governance(token: string, groupId: string | null = null) {
    return this.#call<GovernanceView>('GET', groupId ? `/api/v1/circles/${encodeURIComponent(groupId)}/governance` : '/api/v1/governance', { token });
  }

  /** Set this scope's rule, or pass `null` to go back to the inherited one. */
  setRule(token: string, groupId: string | null, action: GovernedAction, condition: RuleCondition | null) {
    const path = `${groupId ? `/api/v1/circles/${encodeURIComponent(groupId)}` : '/api/v1'}/governance/rules/${encodeURIComponent(action)}`;
    return condition
      ? this.#call<GovernanceView>('PUT', path, { token, body: { condition } })
      : this.#call<GovernanceView>('DELETE', path, { token });
  }

  // ── identity resolution (the instance as a did:scid:vh anchor) ─────────
  didLog(token: string, did: string) {
    return this.#call<{ did: string; rotationLog: string[] }>('GET', `/api/v1/did/${encodeURIComponent(did)}/log`, { token });
  }

  // ── restoring from the 24 words ─────────────────────────────────────────
  restoreChallenge() {
    return this.#call<{ nonce: string; domain: string; expiresAt: string }>('POST', '/api/v1/restore/challenge', { body: {} });
  }

  /** The identity one of these keys belongs to. Each key signs the `restore` statement. */
  restoreIdentity(body: { nonce: string; proofs: RestoreProof[] }) {
    return this.#call<{ did: string; rotationLog: string[] }>('POST', '/api/v1/restore/identity', { body });
  }
}

/** ?circleId=… for one group, ?org=1 for organization-level only, nothing for everything. */
function scopeQuery(opts: { circleId?: string | null }): string {
  if (opts.circleId === null) return '?org=1';
  return opts.circleId ? `?circleId=${encodeURIComponent(opts.circleId)}` : '';
}

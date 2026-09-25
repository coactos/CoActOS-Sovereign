/**
 * Decision processes and quick votes: the built-in process templates (ported
 * from CoActOS's seedDecisionTemplates) and the vote counting rules. Shared by
 * the instance (which runs them) and the app (which explains them).
 */

export type DecisionType = 'consent' | 'consensus' | 'integrative' | 'advice' | 'consultative' | 'individual_action';
export type ProcessMode = 'async' | 'realtime';
export type StepType =
  | 'proposal' | 'discussion' | 'objections' | 'integration' | 'amendments' | 'final_check'
  | 'seek_advice' | 'clarifying_questions' | 'reactions' | 'decision' | 'communicate';
/** Who is expected to act in a step. */
export type StepParticipation = 'all' | 'proposer';
/** What participants record in a step with positions. */
export type PositionKind = 'consent' | 'consensus';
export type Position = 'no_objection' | 'agree' | 'stand_aside' | 'block';

export interface StepTemplate {
  type: StepType;
  title: string;
  description: string;
  guidance: string;
  participation: StepParticipation;
  /** Participants state a position here (and may raise objections). */
  positions?: PositionKind;
}

export interface DecisionTemplate {
  type: DecisionType;
  name: string;
  summary: string;
  description: string;
  whenToUse: string[];
  /** Who signs the decision record (plan §5.4): the decider, or the facilitator for group processes. */
  attester: 'decider' | 'facilitator';
  steps: StepTemplate[];
}

const FINALIZE: StepTemplate = {
  type: 'final_check',
  title: 'Finalize decision',
  description: 'Review the final proposal, address last concerns, and record the decision.',
  guidance: 'Read the current proposal once more and raise any last concerns as comments. Check that every objection has been resolved or withdrawn. When ready, the proposer or facilitator finalizes the decision and signs the record.',
  participation: 'all',
};

const DISCUSSION: StepTemplate = {
  type: 'discussion',
  title: 'Discussion',
  description: 'Ask clarifying questions, share reactions, and suggest amendments. The proposer can change the proposal.',
  guidance: 'Clarifying questions: “What exactly do you mean by…?”\nReactions: share thoughts, concerns and enthusiasm; build on others’ ideas.\nAmendments: suggest changes. The proposer listens, then clarifies and amends the proposal, explaining why.\nReply to comments to keep the discussion organized.',
  participation: 'all',
};

export const DECISION_TEMPLATES: readonly DecisionTemplate[] = [
  {
    type: 'consent',
    name: 'Consent',
    summary: 'No principled objections means consent: “safe enough to try”',
    description: 'Asks “Is this safe enough to try?” rather than “Is this perfect?”. The proposal passes if no one has a principled objection, meaning a reason it would cause harm. Silence counts as consent.',
    whenToUse: ['Policy or process changes', 'New or changed roles', 'Budget allocations', 'Decisions needing the team’s buy-in'],
    attester: 'facilitator',
    steps: [
      { type: 'proposal', title: 'Present proposal', description: 'The proposer presents the proposal.', guidance: 'Say what problem or opportunity it addresses, what you propose, the expected impact, and how long it runs if it is an experiment.', participation: 'proposer' },
      DISCUSSION,
      {
        type: 'objections', title: 'Objection round', positions: 'consent',
        description: 'Each person states “no objection” or raises a principled objection.',
        guidance: 'A valid objection names a harm: “This will cause harm because…”. It is not a preference or a better idea (make a separate proposal for that). Discuss each objection, then resolve it by changing the proposal, or the objector withdraws it. Silence counts as consent.',
        participation: 'all',
      },
      FINALIZE,
    ],
  },
  {
    type: 'consensus',
    name: 'Consensus',
    summary: 'Everyone actively agrees',
    description: 'Seeks positive agreement from every participant, not just the absence of objection. The group shapes a proposal everyone can support; people may stand aside, and a block stops it.',
    whenToUse: ['Major strategic decisions', 'Values or mission changes', 'Foundational agreements', 'When full buy-in is essential'],
    attester: 'facilitator',
    steps: [
      { type: 'proposal', title: 'Initial proposal', description: 'Present the proposal or topic to decide.', guidance: 'What needs deciding, the context, and the outcomes sought. In consensus the proposal often changes a lot through discussion.', participation: 'proposer' },
      DISCUSSION,
      {
        type: 'amendments', title: 'Amendments and consent check', positions: 'consensus',
        description: 'Amend the proposal, then everyone states their position.',
        guidance: 'Each participant states: Agree (I support this), Stand aside (I won’t stand in the way), or Block (this would violate our values or cause serious harm). A block keeps the discussion going until the concern is addressed.',
        participation: 'all',
      },
      FINALIZE,
    ],
  },
  {
    type: 'integrative',
    name: 'Integrative decision making',
    summary: 'Build on diverse perspectives: integrate rather than compromise',
    description: 'Separates understanding from evaluation and uses principled objections to improve the proposal until it works for everyone.',
    whenToUse: ['Complex decisions with many stakeholders', 'Several valid perspectives', 'Strategy', 'Cross-functional decisions'],
    attester: 'facilitator',
    steps: [
      { type: 'proposal', title: 'Present proposal', description: 'The proposer presents the proposal.', guidance: 'Present the tension or opportunity and a proposal that addresses it.', participation: 'proposer' },
      DISCUSSION,
      {
        type: 'integration', title: 'Integration and objections', positions: 'consent',
        description: 'Raise objections and integrate them into the proposal.',
        guidance: 'Raise principled objections. For each one, look for an amendment that removes the harm while keeping the proposal’s intent, then update the proposal. Repeat until no objections remain.',
        participation: 'all',
      },
      FINALIZE,
    ],
  },
  {
    type: 'advice',
    name: 'Advice process',
    summary: 'Seek advice, then decide: you own the outcome',
    description: 'Anyone can make a decision after seeking advice from the people it affects and those with expertise. The decider weighs the advice but is not bound by it.',
    whenToUse: ['Decisions within your area that affect others', 'When expertise exists elsewhere', 'Moving quickly while staying informed'],
    attester: 'decider',
    steps: [
      { type: 'proposal', title: 'Present what you intend to decide', description: 'Describe the decision and who you will ask for advice.', guidance: 'State the decision you need to make, your current thinking, and who is affected or has expertise.', participation: 'proposer' },
      { type: 'seek_advice', title: 'Gather advice', description: 'Advisors give their advice as comments; the decider records conversations held elsewhere.', guidance: 'Ask people who will be affected and people with relevant expertise. Advice is input, not a vote.', participation: 'all' },
      { type: 'decision', title: 'Make and document the decision', description: 'Weigh the advice, decide, and explain why.', guidance: 'Record what you decided, how the advice shaped it, and what you did not take up and why.', participation: 'proposer' },
    ],
  },
  {
    type: 'consultative',
    name: 'Consultative',
    summary: 'A designated decider gathers input, then decides',
    description: 'A designated decision-maker collects questions and input from stakeholders before deciding.',
    whenToUse: ['A clear owner exists', 'Input improves the decision', 'Time matters but voices should be heard'],
    attester: 'decider',
    steps: [
      { type: 'proposal', title: 'Frame the decision', description: 'The decision-maker frames the decision and context.', guidance: 'Explain what is being decided, the constraints, and what input you need.', participation: 'proposer' },
      { type: 'clarifying_questions', title: 'Questions', description: 'Stakeholders ask clarifying questions.', guidance: 'Questions only, to understand the decision.', participation: 'all' },
      { type: 'reactions', title: 'Gather input', description: 'Collect perspectives and recommendations.', guidance: 'Share your perspective and recommendation.', participation: 'all' },
      { type: 'decision', title: 'Make the decision', description: 'The decision-maker decides and explains.', guidance: 'Record the decision and how the input shaped it.', participation: 'proposer' },
    ],
  },
  {
    type: 'individual_action',
    name: 'Individual action',
    summary: 'Decide within your authority and document it',
    description: 'One person decides within their defined authority (e.g. a role’s decision rights) and records it for transparency.',
    whenToUse: ['Within your role’s decision rights', 'Routine operational choices', 'Urgent situations'],
    attester: 'decider',
    steps: [
      { type: 'proposal', title: 'Confirm authority', description: 'Say why this is within your authority.', guidance: 'Name the role or agreement that gives you this authority.', participation: 'proposer' },
      { type: 'decision', title: 'Make the decision', description: 'Decide and document it.', guidance: 'Record what you decided and why.', participation: 'proposer' },
      { type: 'communicate', title: 'Communicate', description: 'Inform the people affected.', guidance: 'Tell the people affected, if anyone.', participation: 'proposer' },
    ],
  },
];

export const TEMPLATE_BY_TYPE: Readonly<Record<DecisionType, DecisionTemplate>> =
  Object.fromEntries(DECISION_TEMPLATES.map((t) => [t.type, t])) as Record<DecisionType, DecisionTemplate>;

export const isDecisionType = (v: unknown): v is DecisionType => typeof v === 'string' && v in TEMPLATE_BY_TYPE;

export const POSITIONS: Record<PositionKind, Position[]> = {
  consent: ['no_objection'], // objecting is raising an objection
  consensus: ['agree', 'stand_aside', 'block'],
};

export const POSITION_WORDS: Record<Position, string> = {
  no_objection: 'No objection', agree: 'Agree', stand_aside: 'Stand aside', block: 'Block',
};

// ── quick votes ────────────────────────────────────────────────────────────

export type VoteType = 'yes_no' | 'multiple_choice' | 'multi_select' | 'ranked_choice';
export interface VoteOption { id: string; label: string }
export type VoteResponse = 'yes' | 'no' | 'abstain' | string | string[];

export const isVoteType = (v: unknown): v is VoteType =>
  v === 'yes_no' || v === 'multiple_choice' || v === 'multi_select' || v === 'ranked_choice';

/** Returns an error sentence, or null if the response is valid. */
export function validateVoteResponse(type: VoteType, options: VoteOption[], response: unknown, allowAbstain: boolean): string | null {
  const ids = options.map((o) => o.id);
  if (response === 'abstain') return allowAbstain ? null : 'Abstaining is not allowed in this vote.';
  switch (type) {
    case 'yes_no':
      return response === 'yes' || response === 'no' ? null : 'Answer yes or no.';
    case 'multiple_choice':
      return typeof response === 'string' && ids.includes(response) ? null : 'Pick one of the options.';
    case 'multi_select':
      return Array.isArray(response) && response.length > 0 && new Set(response).size === response.length && response.every((r) => ids.includes(r))
        ? null : 'Pick one or more of the options.';
    case 'ranked_choice':
      return Array.isArray(response) && response.length === ids.length && new Set(response).size === ids.length && response.every((r) => ids.includes(r))
        ? null : 'Rank every option once.';
  }
}

export interface VoteResults {
  total: number;
  abstained: number;
  counts: Record<string, number>;
  /** yes_no: 'yes' | 'no' | 'tie'; single/ranked: winning option id; multi_select: most-picked option id. */
  winner: string | null;
  /** ranked_choice: instant-runoff rounds. */
  rounds?: Array<{ counts: Record<string, number>; eliminated: string | null }>;
}

export function countVotes(type: VoteType, options: VoteOption[], responses: unknown[]): VoteResults {
  const cast = responses.filter((r) => r !== 'abstain');
  const abstained = responses.length - cast.length;
  const zero = () => Object.fromEntries(options.map((o) => [o.id, 0])) as Record<string, number>;
  const top = (c: Record<string, number>) => {
    const sorted = Object.entries(c).sort((a, b) => b[1] - a[1]);
    return sorted.length && sorted[0][1] > 0 && sorted[0][1] !== sorted[1]?.[1] ? sorted[0][0] : null;
  };
  switch (type) {
    case 'yes_no': {
      const counts = { yes: 0, no: 0 };
      for (const r of cast) if (r === 'yes' || r === 'no') counts[r]++;
      return { total: responses.length, abstained, counts, winner: counts.yes > counts.no ? 'yes' : counts.no > counts.yes ? 'no' : 'tie' };
    }
    case 'multiple_choice': {
      const counts = zero();
      for (const r of cast) if (typeof r === 'string' && r in counts) counts[r]++;
      return { total: responses.length, abstained, counts, winner: top(counts) };
    }
    case 'multi_select': {
      const counts = zero();
      for (const r of cast) if (Array.isArray(r)) for (const id of r) if (id in counts) counts[id]++;
      return { total: responses.length, abstained, counts, winner: top(counts) };
    }
    case 'ranked_choice': {
      // Instant runoff, as CoActOS: eliminate the lowest until one option has a majority.
      const ballots = cast.filter(Array.isArray) as string[][];
      let remaining = options.map((o) => o.id);
      const rounds: NonNullable<VoteResults['rounds']> = [];
      const majority = Math.floor(ballots.length / 2) + 1;
      let first: Record<string, number> = zero();
      while (ballots.length && remaining.length) {
        const counts = Object.fromEntries(remaining.map((id) => [id, 0])) as Record<string, number>;
        for (const b of ballots) {
          const choice = b.find((id) => remaining.includes(id));
          if (choice) counts[choice]++;
        }
        if (!rounds.length) first = { ...zero(), ...counts };
        const winner = Object.entries(counts).find(([, n]) => n >= majority);
        if (winner || remaining.length === 1) {
          rounds.push({ counts, eliminated: null });
          return { total: responses.length, abstained, counts: first, winner: winner ? winner[0] : remaining[0], rounds };
        }
        const lowest = Object.entries(counts).sort((a, b) => a[1] - b[1] || remaining.indexOf(b[0]) - remaining.indexOf(a[0]))[0][0];
        rounds.push({ counts, eliminated: lowest });
        remaining = remaining.filter((id) => id !== lowest);
      }
      return { total: responses.length, abstained, counts: first, winner: null, rounds };
    }
  }
}

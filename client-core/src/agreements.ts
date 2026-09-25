/**
 * Agreement templates (ported from CoActOS's seedAgreementTemplates) and
 * shared definitions for agreements.
 */

export type AgreementKind = 'charter' | 'communication_norms' | 'working_agreement' | 'code_of_conduct' | 'other';
export type SignerScope = 'group' | 'org' | 'people';
export type RatifyThreshold = 'all' | 'majority';

export interface AgreementTemplate {
  kind: AgreementKind;
  title: string;
  description: string;
  content: string;
}

export const AGREEMENT_KINDS: Record<AgreementKind, string> = {
  charter: 'Charter', communication_norms: 'Communication norms', working_agreement: 'Working agreement', code_of_conduct: 'Code of conduct', other: 'Other',
};

export const isAgreementKind = (v: unknown): v is AgreementKind => typeof v === 'string' && v in AGREEMENT_KINDS;

export const AGREEMENT_TEMPLATES: readonly AgreementTemplate[] = [
  {
    kind: 'charter',
    title: 'Team charter',
    description: 'Purpose, goals and operating principles',
    content: `# Team charter

## Purpose
[What the team exists to do]

## Goals
1. [Goal]
2. [Goal]

## Scope
In scope: [what the team is responsible for]
Out of scope: [what it is not]

## Success
[How we will know we are succeeding]

## Resources
[What the team can draw on]

## Review
[How often we review this charter]
`,
  },
  {
    kind: 'communication_norms',
    title: 'Communication norms',
    description: 'How we communicate and collaborate',
    content: `# Communication norms

## Channels
- Urgent: [e.g. phone call]
- General updates: [e.g. group chat]
- Decisions: [e.g. CoActOS decisions]

## Response times
- Urgent: [e.g. within an hour]
- Important: [e.g. same day]
- General: [e.g. within 24 hours]

## Meetings
[Which meetings, how often, and how we run them]

## Disagreements
[How we handle disagreements]

## Availability
[Core hours, flexibility, how we show we are away]
`,
  },
  {
    kind: 'code_of_conduct',
    title: 'Code of conduct',
    description: 'Expected behavior and accountability',
    content: `# Code of conduct

## Our commitment
We keep a welcoming, safe and productive environment for everyone.

## Expected behavior
- Respect: treat everyone with dignity
- Inclusion: seek out diverse perspectives
- Transparency: share information openly, within confidentiality
- Accountability: own our commitments and our mistakes

## Unacceptable behavior
- Harassment or discrimination of any kind
- Intimidation or threats
- Sharing confidential information or violating privacy

## Reporting
[Who to contact, and how reports are handled with discretion]

## Consequences
[What happens when this code is broken]

## Review
[How often we review this code]
`,
  },
  {
    kind: 'working_agreement',
    title: 'Working agreement',
    description: 'How we work together day to day',
    content: `# Working agreement

## Hours and availability
[Core hours; how we show availability]

## Meetings
[Regular meetings: when, how long, what for]

## Decisions
Day to day: [who decides]
Significant: [which decision process]

## Our work
[How we track work; what "done" means]

## We agree to
1. Honor our commitments
2. Communicate early
3. Support each other's growth
4. Raise tensions constructively

## Review
[How often we review this, and how we change it]
`,
  },
];

/** Plain words for decision, vote and tension states. */
export const DECISION_STATUS: Record<string, string> = {
  draft: 'Draft', active: 'Running', paused: 'Paused', finalizing: 'Waiting for signature', completed: 'Decided', cancelled: 'Cancelled',
};
export const VOTE_STATUS: Record<string, string> = {
  open: 'Open', passed: 'Passed', failed: 'Did not pass', completed: 'Closed', cancelled: 'Cancelled',
};
export const VOTE_TYPES: Record<string, string> = {
  yes_no: 'Yes / no', multiple_choice: 'Pick one', multi_select: 'Pick any', ranked_choice: 'Rank the options',
};
export const TENSION_KINDS: Record<string, string> = {
  process: 'Process', role: 'Role', accountability: 'Accountability', resource: 'Resource', other: 'Other',
};
export const TENSION_STATUS: Record<string, string> = {
  open: 'Open', processing: 'Being decided', resolved: 'Resolved', archived: 'Archived',
};
export const COMMENT_KINDS: Record<string, string> = {
  discussion: 'Comment', clarification: 'Question', suggestion: 'Suggestion', advice: 'Advice', objection_rationale: 'Objection',
};

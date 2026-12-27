/**
 * Workboards and tasks — a group's kanban-style boards (ported from the SaaS,
 * D-34, and re-keyed to Sovereign: a board belongs to a circle; a person is their
 * VTA's UUID). The types here are shared by the server and both app surfaces so
 * they cannot drift; the start-from templates live here rather than in a table.
 */

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface WorkboardColumn {
  id: string;
  name: string;
  order: number;
}

export interface WorkboardTemplate {
  id: string;
  name: string;
  description: string;
  columns: WorkboardColumn[];
}

/** The built-in templates (IMPACT is deliberately not carried over). */
export const WORKBOARD_TEMPLATES: readonly WorkboardTemplate[] = [
  {
    id: 'default',
    name: 'Default',
    description: 'Standard task board with To Do, In Progress, In Review, Blocked, Done and Cancelled.',
    columns: [
      { id: 'todo', name: 'To Do', order: 0 },
      { id: 'in-progress', name: 'In Progress', order: 1 },
      { id: 'in-review', name: 'In Review', order: 2 },
      { id: 'blocked', name: 'Blocked', order: 3 },
      { id: 'done', name: 'Done', order: 4 },
      { id: 'cancelled', name: 'Cancelled', order: 5 },
    ],
  },
  {
    id: 'simple-kanban',
    name: 'Simple Kanban',
    description: 'Minimal three-column board: To Do, Doing, Done.',
    columns: [
      { id: 'todo', name: 'To Do', order: 0 },
      { id: 'doing', name: 'Doing', order: 1 },
      { id: 'done', name: 'Done', order: 2 },
    ],
  },
];

/** The Decision Log's columns: a board of its own kind that every Space and the organization has. */
export const DECISION_LOG_COLUMNS: readonly WorkboardColumn[] = [
  { id: 'todo', name: 'To Do', order: 0 },
  { id: 'doing', name: 'Doing', order: 1 },
  { id: 'done', name: 'Done', order: 2 },
];

/** Stands for the organization itself where the API takes a circle's id for boards and tasks. */
export const ORG_SCOPE = 'org';

/** A task agreed with a decision (assignees are member DIDs). */
export interface DecisionTaskInput { name: string; assignees?: string[]; dueDate?: string | null }

/** A task that follows from a decision, as the decision shows it. */
export interface DecisionTask {
  id: string; name: string; status: string; isCompleted: boolean; circleId: string | null; dueDate: string | null;
  board: string | null; onLog: boolean; assignees: Array<{ did: string; displayName: string }>;
}

export interface DecisionLog {
  workboard: Workboard;
  decisions: Array<{ id: string; title: string; decisionType: string; outcome: string; completedAt: string; tasks: number; tasksDone: number }>;
}

export interface TaskAssigneeSummary {
  identityUuid: string;
  did: string;
  displayName: string;
}

export interface Task {
  id: string;
  /** Null: the organization's own. */
  circleId: string | null;
  /** The decision it follows from. */
  decisionId?: string | null;
  name: string;
  description: string;
  goals: string;
  definitionOfDone: string;
  /** The name of the column the task is in on its board. */
  status: string;
  priority: TaskPriority;
  isArchived: boolean;
  isCompleted: boolean;
  estimatedHours: number | null;
  actualHours: number | null;
  dueDate: string | null;
  completedAt: string | null;
  tags: string[];
  assignees: TaskAssigneeSummary[];
  /** The role it is given to: whoever holds that role does it. */
  roleId?: string | null;
  roleName?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskComment {
  id: string;
  content: string;
  createdAt: string;
  mine: boolean;
  author: { did: string; displayName: string; agent?: boolean };
}

export interface TaskBoardPosition {
  taskId: string;
  columnId: string;
  position: number;
  task: Task;
}

export interface Workboard {
  id: string;
  circleId: string | null;
  kind?: 'board' | 'decision_log';
  name: string;
  description: string;
  columns: WorkboardColumn[];
  doneColumnId: string | null;
  isDefault: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Positions ordered by position; archived tasks are filtered out. */
  taskPositions: TaskBoardPosition[];
}

export const PRIORITIES: readonly TaskPriority[] = ['low', 'medium', 'high', 'urgent'];

/** What the client sends to create/update a task (assignees are member DIDs). */
export interface TaskInput {
  /** Where a group has no board yet, make its first one instead of refusing. */
  makeBoard?: boolean;
  name: string;
  description?: string;
  goals?: string;
  definitionOfDone?: string;
  priority?: TaskPriority;
  assignees?: string[];
  /** Give it to a role of the same group (null: to none). */
  roleId?: string | null;
  estimatedHours?: number | null;
  actualHours?: number | null;
  dueDate?: string | null;
  tags?: string[];
  workboardId?: string;
  columnId?: string;
  /** Put it in the Decision Log as following from this (completed) decision. */
  decisionId?: string;
}

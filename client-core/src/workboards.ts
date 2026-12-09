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

export interface TaskAssigneeSummary {
  identityUuid: string;
  did: string;
  displayName: string;
}

export interface Task {
  id: string;
  circleId: string;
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
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskBoardPosition {
  taskId: string;
  columnId: string;
  position: number;
  task: Task;
}

export interface Workboard {
  id: string;
  circleId: string;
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
  name: string;
  description?: string;
  goals?: string;
  definitionOfDone?: string;
  priority?: TaskPriority;
  assignees?: string[];
  estimatedHours?: number | null;
  actualHours?: number | null;
  dueDate?: string | null;
  tags?: string[];
  workboardId?: string;
  columnId?: string;
}

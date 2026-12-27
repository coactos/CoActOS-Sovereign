/**
 * Workboards and tasks (D-34, ported from the SaaS and re-keyed to Sovereign).
 *
 * A workboard belongs to a group — a circle of kind `team` or `project` — and a
 * circle may have several. A task belongs to the same circle and sits on exactly
 * one board (a `task_board_positions` row); its `status` is the name of the column
 * it is in, and moving into the board's `done_column` marks it completed. People are
 * the VTA's UUID (`identity_uuid`) throughout; the API accepts assignee DIDs (what
 * the app has) and resolves them.
 *
 * The **Decision Log** is a board of its own kind, one per circle and one for the
 * organization itself (circle_id NULL): tasks that follow from a decision land there
 * and can be moved to another board. It is made the first time it is needed, and its
 * columns are fixed. The organization has no other boards.
 *
 * A task may be given to a role of the same scope: whoever holds it does the task.
 * If the role holds back finishing tasks, moving one into the done column asks for
 * approval instead (roles/role-approval-service.ts).
 *
 * Who may do what: reading, creating, editing and moving tasks is open to the
 * circle's members; the board structure (create, rename/move columns, delete a
 * board) is the circle's admins (`group.edit`). The organization's log is open to
 * every member.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { DECISION_LOG_COLUMNS, WORKBOARD_TEMPLATES, type DecisionTaskInput, type TaskComment, type TaskPriority } from '@coactos/client-core/workboards';
import type { NotificationService } from '../notifications/notification-service.js';
import type { RoleApprovalService } from '../roles/role-approval-service.js';
import type { RoleRequest } from '@coactos/client-core/roles';

const PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const DONE_NAMES = new Set(['done', 'complete', 'completed', 'finished']);

interface ColumnRow { id: string; name: string; order: number }
/** A circle's id, or null for the organization itself. */
type Scope = string | null;

const BOARD_FIELDS = 'id, circle_id, kind, name, description, columns, done_column_id, is_default, created_by, created_at, updated_at';

export class WorkboardService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  readonly #notify: NotificationService['notify'];

  readonly #approvals: RoleApprovalService;

  constructor(deps: { db: Db; governance: GovernanceService; approvals: RoleApprovalService; notifications?: NotificationService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#approvals = deps.approvals;
    this.#approvals.onApproved('task.complete', async ({ taskId, proposed }) => {
      await this.#moveTo(proposed.boardId, taskId!, { id: proposed.columnId, name: proposed.columnName }, null);
    });
    this.#notify = deps.notifications ? deps.notifications.notify.bind(deps.notifications) : async () => {};
  }

  // ── workboards ────────────────────────────────────────────────────────────

  async list(m: AuthedMember, circleId: Scope): Promise<{ workboards: unknown[] }> {
    await this.#memberOf(circleId, m);
    const boards = (await this.#db.query(
      `SELECT ${BOARD_FIELDS} FROM app.workboards WHERE circle_id IS $1 AND kind = 'board' ORDER BY is_default DESC, created_at ASC`, [circleId],
    )).rows;
    const ids = boards.map((b) => b.id as string);
    const positions = ids.length ? (await this.#positions(ids)).positions : [];
    const assignees = ids.length ? await this.#assignees(ids) : new Map<string, unknown[]>();
    return { workboards: boards.map((b) => this.#shapeBoard(b, positions, assignees)) };
  }

  async get(m: AuthedMember, circleId: Scope, boardId: string): Promise<{ workboard: unknown }> {
    await this.#memberOf(circleId, m);
    const b = (await this.#db.query(
      `SELECT ${BOARD_FIELDS} FROM app.workboards WHERE id = $1 AND circle_id IS $2`, [boardId, circleId],
    )).rows[0];
    if (!b) throw new IdentityError('No such workboard in this group.', 404);
    const positions = (await this.#positions([boardId])).positions;
    const assignees = await this.#assignees([boardId]);
    return { workboard: this.#shapeBoard(b, positions, assignees) };
  }

  /** Create a board from an explicit column list (from a template or scratch). */
  async create(m: AuthedMember, circleId: Scope, body: { name?: unknown; description?: unknown; columns?: unknown; isDefault?: unknown }) {
    if (circleId === null) throw new IdentityError('Workboards belong to a Space, team or project.', 400);
    await this.#memberOf(circleId, m);
    await this.#gov.require(m, 'group.edit', circleId);
    const name = text(body.name, 'name', 1, 120);
    const description = body.description === undefined ? '' : text(body.description, 'description', 0, 4000);
    const columns = parseColumns(body.columns);
    const isDefault = body.isDefault === true;
    const id = randomUUID();
    if (isDefault) {
      await this.#db.query('UPDATE app.workboards SET is_default = false WHERE circle_id = $1', [circleId]);
    }
    await this.#db.query(
      `INSERT INTO app.workboards (id, circle_id, name, description, columns, done_column_id, is_default, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, circleId, name, description, JSON.stringify(columns), detectDone(columns), isDefault, m.identityUuid],
    );
    return this.get(m, circleId, id);
  }

  /**
   * Rename, reorder, add or remove columns — the whole column list is replaced.
   * Renaming a column updates the `status` of every task in it; pointing
   * `doneColumnId` at a column marks its tasks completed.
   */
  async update(m: AuthedMember, circleId: Scope, boardId: string, body: { name?: unknown; description?: unknown; columns?: unknown; doneColumnId?: unknown }) {
    await this.#memberOf(circleId, m);
    await this.#notTheLog(circleId, boardId);
    await this.#gov.require(m, 'group.edit', circleId);
    const b = (await this.#db.query('SELECT id, columns, done_column_id FROM app.workboards WHERE id = $1 AND circle_id IS $2', [boardId, circleId])).rows[0];
    if (!b) throw new IdentityError('No such workboard in this group.', 404);

    const updates: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); updates.push(`${col} = $${vals.length + 1}`); };

    if (body.name !== undefined) set('name', text(body.name, 'name', 1, 120));
    if (body.description !== undefined) set('description', text(body.description, 'description', 0, 4000));

    if (body.columns !== undefined) {
      const next = parseColumns(body.columns);
      const old: ColumnRow[] = Array.isArray(b.columns) ? b.columns : [];
      for (const col of next) {
        const before = old.find((c) => c.id === col.id);
        if (before && before.name !== col.name) {
          await this.#db.query(
            'UPDATE app.tasks SET status = $3, updated_at = now() WHERE id IN (SELECT task_id FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2)',
            [boardId, col.id, col.name],
          );
        }
      }
      set('columns', JSON.stringify(next));
    }

    if (body.doneColumnId !== undefined) {
      const doneColumnId = body.doneColumnId === null || body.doneColumnId === '' ? null : text(body.doneColumnId, 'doneColumnId', 1, 200);
      set('done_column_id', doneColumnId);
      // Recompute completion for every task on the board against the (possibly null) done column.
      await this.#db.query(
        `UPDATE app.tasks SET is_completed = CASE WHEN $2 IS NULL THEN 0
             ELSE EXISTS(SELECT 1 FROM app.task_board_positions p WHERE p.task_id = app.tasks.id AND p.workboard_id = $1 AND p.column_id = $2) END,
           completed_at = CASE
             WHEN $2 IS NULL THEN NULL
             WHEN EXISTS(SELECT 1 FROM app.task_board_positions p WHERE p.task_id = app.tasks.id AND p.workboard_id = $1 AND p.column_id = $2)
               THEN coalesce(completed_at, now()) ELSE NULL END, updated_at = now()
           WHERE id IN (SELECT task_id FROM app.task_board_positions WHERE workboard_id = $1)`,
        [boardId, doneColumnId],
      );
    }

    if (!updates.length) return this.get(m, circleId, boardId);
    updates.push('updated_at = now()');
    await this.#db.query(`UPDATE app.workboards SET ${updates.join(', ')} WHERE id = $1`, [boardId, ...vals]);
    return this.get(m, circleId, boardId);
  }

  async remove(m: AuthedMember, circleId: Scope, boardId: string) {
    await this.#memberOf(circleId, m);
    await this.#notTheLog(circleId, boardId);
    await this.#gov.require(m, 'group.edit', circleId);
    const r = await this.#db.query('DELETE FROM app.workboards WHERE id = $1 AND circle_id IS $2', [boardId, circleId]);
    if (!r.rowCount) throw new IdentityError('No such workboard in this group.', 404);
    return { removed: true };
  }

  // ── tasks ─────────────────────────────────────────────────────────────────

  /**
   * On the board that is asked for, or else the group's main one. The organization has no boards of its own,
   * so its tasks go to its log. `makeBoard`, here or from someone who may edit the group: give a group without a board its first one instead of refusing.
   */
  async createTask(m: AuthedMember, circleId: Scope, body: Record<string, unknown>, opts: { makeBoard?: boolean } = {}) {
    await this.#memberOf(circleId, m);
    const fields = this.#taskFields(body);
    const assigneeUuids = await this.#assigneeUuids(circleId, body.assignees ?? []);
    const role = await this.#roleHere(circleId, body.roleId);

    const decisionId = typeof body.decisionId === 'string' && body.decisionId ? body.decisionId : null;
    let board = null as null | { id: string; columns: ColumnRow[] };
    if (decisionId) {
      const d = (await this.#db.query('SELECT status FROM app.decisions WHERE id = $1 AND circle_id IS $2', [decisionId, circleId])).rows[0];
      if (!d) throw new IdentityError('No such decision here.', 404);
      if (d.status !== 'completed') throw new IdentityError('Tasks follow from a decision once it is made.', 409);
      board = await this.#log(circleId, m.identityUuid);
    } else if (typeof body.workboardId === 'string' && body.workboardId) {
      board = (await this.#db.query('SELECT id, columns FROM app.workboards WHERE id = $1 AND circle_id IS $2', [body.workboardId, circleId])).rows[0] ?? null;
    }
    if (!board) {
      board = (await this.#db.query("SELECT id, columns FROM app.workboards WHERE circle_id IS $1 AND kind = 'board' ORDER BY is_default DESC, created_at ASC LIMIT 1", [circleId])).rows[0] ?? null;
    }
    if (!board && circleId === null) board = await this.#log(null, m.identityUuid);
    if (!board && (opts.makeBoard || (body.makeBoard === true && await this.#gov.can(m, 'group.edit', circleId)))) board = await this.#firstBoard(circleId!, m.identityUuid);
    if (!board) throw new IdentityError('This group has no workboard yet. Create one first.', 409);

    const columns: ColumnRow[] = Array.isArray(board.columns) ? board.columns : [];
    const column = pickColumn(columns, typeof body.columnId === 'string' ? body.columnId : undefined);

    if (role && column.id === await this.#doneColumn(board.id) && await this.#heldBack(m, role)) {
      throw new IdentityError(`Finishing a task given to ${role.name} needs approval, so start it in another column.`, 409);
    }

    const id = await this.#insertTask({ circleId, fields, assigneeUuids, board, column, createdBy: m.identityUuid, decisionId, roleId: role?.id ?? null });
    await this.#tellAssignees(circleId, id, fields.name, [...new Set([...assigneeUuids, ...await this.#holders(role)])], m.identityUuid);
    return this.#taskView(circleId, id);
  }

  async #insertTask(t: {
    circleId: Scope; fields: TaskFields; assigneeUuids: string[]; board: { id: string }; column: ColumnRow; createdBy: string; decisionId: string | null; roleId?: string | null;
  }): Promise<string> {
    const { circleId, fields, assigneeUuids, board, column } = t;
    const id = randomUUID();
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO app.tasks (id, circle_id, name, description, goals, definition_of_done, status, priority, estimated_hours, actual_hours, due_date, tags, created_by, decision_id, role_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, circleId, fields.name, fields.description, fields.goals, fields.definitionOfDone, column.name, fields.priority,
          fields.estimatedHours, fields.actualHours, fields.dueDate, JSON.stringify(fields.tags), t.createdBy, t.decisionId, t.roleId ?? null],
      );
      for (const uuid of assigneeUuids) {
        await client.query('INSERT INTO app.task_assignees (id, task_id, identity_uuid) VALUES ($1, $2, $3)', [randomUUID(), id, uuid]);
      }
      const inColumn = (await client.query(
        'SELECT count(*)::int AS n FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2', [board.id, column.id],
      )).rows[0].n;
      await client.query(
        'INSERT INTO app.task_board_positions (id, task_id, workboard_id, column_id, position) VALUES ($1, $2, $3, $4, $5)',
        [randomUUID(), id, board.id, column.id, inColumn],
      );
      const done = await this.#doneColumn(board.id);
      if (done && done === column.id) {
        await client.query('UPDATE app.tasks SET is_completed = true, completed_at = now() WHERE id = $1', [id]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return id;
  }

  /** Someone given a task by another person hears about it. */
  async #tellAssignees(circleId: Scope, taskId: string, name: string, uuids: string[], actor: string, body?: string) {
    await this.#notify(uuids, { kind: 'task.assigned', title: `You have a task: ${name}`, body, link: `task/${taskId}?circleId=${circleId ?? 'org'}`, actor });
  }

  async task(m: AuthedMember, circleId: Scope, taskId: string) {
    await this.#memberOf(circleId, m);
    return this.#taskView(circleId, taskId);
  }

  async listTasks(m: AuthedMember, circleId: Scope) {
    await this.#memberOf(circleId, m);
    const rows = (await this.#db.query('SELECT id FROM app.tasks WHERE circle_id IS $1 AND is_archived = false ORDER BY created_at DESC', [circleId])).rows;
    const out: unknown[] = [];
    for (const r of rows) out.push((await this.#taskView(circleId, r.id as string)).task);
    return { tasks: out };
  }

  async updateTask(m: AuthedMember, circleId: Scope, taskId: string, body: Record<string, unknown>) {
    await this.#memberOf(circleId, m);
    const task = (await this.#db.query('SELECT id, name, role_id, is_completed FROM app.tasks WHERE id = $1 AND circle_id IS $2', [taskId, circleId])).rows[0];
    if (!task) throw new IdentityError('No such task in this group.', 404);

    const updates: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => { vals.push(v); updates.push(`${col} = $${vals.length + 1}`); };

    if (body.name !== undefined) set('name', text(body.name, 'name', 1, 200));
    if (body.description !== undefined) set('description', text(body.description, 'description', 0, 8000));
    if (body.goals !== undefined) set('goals', text(body.goals, 'goals', 0, 8000));
    if (body.definitionOfDone !== undefined) set('definition_of_done', text(body.definitionOfDone, 'definitionOfDone', 0, 8000));
    if (body.priority !== undefined) set('priority', priority(body.priority));
    if (body.estimatedHours !== undefined) set('estimated_hours', optionalNumber(body.estimatedHours, 'estimatedHours', 0, 1_000_000));
    if (body.actualHours !== undefined) set('actual_hours', optionalNumber(body.actualHours, 'actualHours', 0, 1_000_000));
    if (body.dueDate !== undefined) set('due_date', optionalDate(body.dueDate, 'dueDate'));
    if (body.tags !== undefined) set('tags', JSON.stringify(tags(body.tags)));
    if (body.isArchived !== undefined) set('is_archived', body.isArchived === true);

    if (body.roleId !== undefined && (body.roleId || null) !== (task.role_id ?? null)) {
      const role = await this.#roleHere(circleId, body.roleId);
      const was = task.role_id ? await this.#role(task.role_id) : null;
      if (was && !task.is_completed && await this.#heldBack(m, was)) {
        throw new IdentityError(`Finishing this task needs approval, so only someone else who defines roles here can take it off ${was.name}.`, 409);
      }
      set('role_id', role?.id ?? null);
      await this.#tellAssignees(circleId, taskId, task.name as string, await this.#holders(role), m.identityUuid);
    }

    if (body.assignees !== undefined) {
      const uuids = await this.#assigneeUuids(circleId, body.assignees);
      const added = await this.#syncAssignees(taskId, uuids);
      await this.#tellAssignees(circleId, taskId, typeof body.name === 'string' ? body.name.trim() : task.name as string, added, m.identityUuid);
    }

    if (updates.length) {
      updates.push('updated_at = now()');
      await this.#db.query(`UPDATE app.tasks SET ${updates.join(', ')} WHERE id = $1`, [taskId, ...vals]);
    }
    return this.#taskView(circleId, taskId);
  }

  async archiveTask(m: AuthedMember, circleId: Scope, taskId: string, archive: boolean) {
    await this.#memberOf(circleId, m);
    const r = await this.#db.query('UPDATE app.tasks SET is_archived = $3, updated_at = now() WHERE id = $1 AND circle_id IS $2', [taskId, circleId, archive]);
    if (!r.rowCount) throw new IdentityError('No such task in this group.', 404);
    return this.#taskView(circleId, taskId);
  }

  async removeTask(m: AuthedMember, circleId: Scope, taskId: string) {
    await this.#memberOf(circleId, m);
    const r = await this.#db.query('DELETE FROM app.tasks WHERE id = $1 AND circle_id IS $2', [taskId, circleId]);
    if (!r.rowCount) throw new IdentityError('No such task in this group.', 404);
    return { removed: true };
  }

  /** Move a task to another column and/or position on one board (status follows the column). */
  async moveOnBoard(m: AuthedMember, circleId: Scope, boardId: string, taskId: string, body: { columnId?: unknown; position?: unknown }) {
    await this.#memberOf(circleId, m);
    const board = (await this.#db.query('SELECT id, columns FROM app.workboards WHERE id = $1 AND circle_id IS $2', [boardId, circleId])).rows[0];
    if (!board) throw new IdentityError('No such workboard in this group.', 404);
    const columns: ColumnRow[] = Array.isArray(board.columns) ? board.columns : [];
    const columnId = typeof body.columnId === 'string' && body.columnId ? body.columnId : undefined;
    const position = Number(body.position);
    if (!Number.isInteger(position) || position < 0) throw new IdentityError('position must be a non-negative integer.', 400);
    const column = pickColumn(columns, columnId);

    const request = await this.#askToFinish(m, circleId, boardId, taskId, column);
    if (!request) await this.#moveTo(boardId, taskId, column, position);
    return { ...await this.#taskView(circleId, taskId), ...(request ? { request } : {}) };
  }

  /** Moving a task into the done column when its role holds that back: ask, and leave it where it is. */
  async #askToFinish(m: AuthedMember, circleId: Scope, boardId: string, taskId: string, column: { id: string; name: string }): Promise<RoleRequest | null> {
    if (column.id !== await this.#doneColumn(boardId)) return null;
    const task = (await this.#db.query('SELECT name, role_id, is_completed FROM app.tasks WHERE id = $1 AND circle_id IS $2', [taskId, circleId])).rows[0];
    if (!task?.role_id || task.is_completed) return null;
    const on = await this.#db.query('SELECT 1 FROM app.task_board_positions WHERE task_id = $1 AND workboard_id = $2', [taskId, boardId]);
    if (!on.rowCount) throw new IdentityError('That task is not on this workboard.', 404);
    const role = await this.#role(task.role_id);
    if (!(await this.#heldBack(m, role))) return null;
    return this.#approvals.ask(m, role, {
      action: 'task.complete', reason: 'always', taskId, proposed: { boardId, columnId: column.id, columnName: column.name }, what: `Finished: ${task.name}`,
    });
  }

  /** Move a task to the column of this name, wherever its board is. For AI agents, which know a task by its status. */
  async setStatus(m: AuthedMember, circleId: Scope, taskId: string, name: string) {
    const at = await this.placeOf(m, circleId, taskId);
    const column = at.columns.find((c) => c.name.toLowerCase() === name.trim().toLowerCase());
    if (!column) throw new IdentityError(`The status must be one of: ${at.columns.map((c) => c.name).join(', ')}.`);
    if (column.id === at.columnId) return this.task(m, circleId, taskId);
    const last = (await this.#db.query('SELECT count(*)::int AS n FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2', [at.boardId, column.id])).rows[0].n as number;
    return this.moveOnBoard(m, circleId, at.boardId, taskId, { columnId: column.id, position: last });
  }

  /** The board a task is on, with its columns in order. */
  async placeOf(m: AuthedMember, circleId: Scope, taskId: string): Promise<{ boardId: string; columnId: string; columns: ColumnRow[] }> {
    await this.#memberOf(circleId, m);
    const r = (await this.#db.query(
      `SELECT p.workboard_id, p.column_id, w.columns FROM app.task_board_positions p JOIN app.workboards w ON w.id = p.workboard_id JOIN app.tasks t ON t.id = p.task_id
        WHERE t.id = $1 AND t.circle_id IS $2 LIMIT 1`, [taskId, circleId],
    )).rows[0];
    if (!r) throw new IdentityError('No such task in this group.', 404);
    return { boardId: r.workboard_id, columnId: r.column_id, columns: [...(r.columns as ColumnRow[])].sort((a, b) => a.order - b.order) };
  }

  // ── comments ──────────────────────────────────────────────────────────────

  async comments(m: AuthedMember, circleId: Scope, taskId: string): Promise<{ comments: TaskComment[] }> {
    await this.task(m, circleId, taskId);
    const rows = (await this.#db.query(
      `SELECT c.id, c.content, c.created_at, c.author, m.did, m.display_name, m.kind FROM app.task_comments c JOIN app.members m ON m.identity_uuid = c.author
        WHERE c.task_id = $1 ORDER BY c.created_at, c.rowid`, [taskId],
    )).rows;
    return {
      comments: rows.map((r) => ({
        id: r.id, content: r.content, createdAt: iso(r.created_at), mine: r.author === m.identityUuid,
        author: { did: r.did, displayName: r.display_name, ...(r.kind === 'ai_agent' ? { agent: true } : {}) },
      })),
    };
  }

  /** Whoever does the task, whoever made it and whoever commented before hear about it. */
  async comment(m: AuthedMember, circleId: Scope, taskId: string, body: { content?: unknown }) {
    await this.task(m, circleId, taskId);
    const content = text(body.content, 'comment', 1, 8000);
    const t = (await this.#db.query('SELECT name, created_by, role_id FROM app.tasks WHERE id = $1', [taskId])).rows[0];
    const about = (await this.#db.query(
      `SELECT identity_uuid FROM app.task_assignees WHERE task_id = $1 AND status = 'active' UNION SELECT author FROM app.task_comments WHERE task_id = $1`, [taskId],
    )).rows.map((r) => r.identity_uuid as string);
    await this.#db.query('INSERT INTO app.task_comments (id, task_id, author, content) VALUES ($1, $2, $3, $4)', [randomUUID(), taskId, m.identityUuid, content]);
    const holders = t.role_id ? await this.#holders(await this.#role(t.role_id)) : [];
    const told = [];
    for (const who of new Set([...about, ...holders, t.created_by as string])) if (await this.#inScope(circleId, who)) told.push(who);
    await this.#notify(told, { kind: 'task.comment', title: `${m.displayName} commented on “${t.name}”`, link: `task/${taskId}?circleId=${circleId ?? 'org'}`, actor: m.identityUuid });
    return this.comments(m, circleId, taskId);
  }

  async removeComment(m: AuthedMember, circleId: Scope, taskId: string, commentId: string) {
    await this.task(m, circleId, taskId);
    const r = await this.#db.query('DELETE FROM app.task_comments WHERE id = $1 AND task_id = $2 AND author = $3', [commentId, taskId, m.identityUuid]);
    if (!r.rowCount) throw new IdentityError('Only the person who wrote a comment can remove it.', 403);
    return this.comments(m, circleId, taskId);
  }

  /** Position null: at the end of the column. */
  async #moveTo(boardId: string, taskId: string, column: { id: string; name: string }, at: number | null): Promise<void> {
    const cur = (await this.#db.query('SELECT id, column_id, position FROM app.task_board_positions WHERE task_id = $1 AND workboard_id = $2', [taskId, boardId])).rows[0];
    if (!cur) throw new IdentityError('That task is no longer on this workboard.', 404);
    if (at === null && cur.column_id === column.id) return;
    const position = at ?? (await this.#db.query('SELECT count(*)::int AS n FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2', [boardId, column.id])).rows[0].n as number;

    const oldColumn = cur.column_id as string;
    const oldPos = cur.position as number;
    if (oldColumn === column.id && oldPos === position) return;

    if (oldColumn === column.id) {
      if (oldPos < position) {
        await this.#db.query('UPDATE app.task_board_positions SET position = position - 1 WHERE workboard_id = $1 AND column_id = $2 AND position > $3 AND position <= $4', [boardId, column.id, oldPos, position]);
      } else {
        await this.#db.query('UPDATE app.task_board_positions SET position = position + 1 WHERE workboard_id = $1 AND column_id = $2 AND position >= $3 AND position < $4', [boardId, column.id, position, oldPos]);
      }
    } else {
      await this.#db.query('UPDATE app.task_board_positions SET position = position - 1 WHERE workboard_id = $1 AND column_id = $2 AND position > $3', [boardId, oldColumn, oldPos]);
      await this.#db.query('UPDATE app.task_board_positions SET position = position + 1 WHERE workboard_id = $1 AND column_id = $2 AND position >= $3', [boardId, column.id, position]);
    }
    await this.#db.query('UPDATE app.task_board_positions SET column_id = $2, position = $3, updated_at = now() WHERE id = $1', [cur.id, column.id, position]);

    const done = await this.#doneColumn(boardId);
    await this.#db.query(
      'UPDATE app.tasks SET status = $2, is_completed = $3, completed_at = $4, updated_at = now() WHERE id = $1',
      [taskId, column.name, column.id === done, column.id === done ? new Date() : null],
    );
  }

  /** Put an existing circle task onto a board's column (moves it if already on one). */
  async addToBoard(m: AuthedMember, circleId: Scope, boardId: string, body: { taskId?: unknown; columnId?: unknown }) {
    await this.#memberOf(circleId, m);
    const board = (await this.#db.query('SELECT id, columns FROM app.workboards WHERE id = $1 AND circle_id IS $2', [boardId, circleId])).rows[0];
    if (!board) throw new IdentityError('No such workboard in this group.', 404);
    const taskId = text(body.taskId, 'taskId', 1, 200);
    const task = (await this.#db.query('SELECT id, role_id, is_completed FROM app.tasks WHERE id = $1 AND circle_id IS $2', [taskId, circleId])).rows[0];
    if (!task) throw new IdentityError('No such task in this group.', 404);
    const columns: ColumnRow[] = Array.isArray(board.columns) ? board.columns : [];
    const columnId = typeof body.columnId === 'string' && body.columnId ? body.columnId : undefined;
    const column = pickColumn(columns, columnId);
    await this.#notStraightToDone(m, task, boardId, column.id);

    const inColumn = (await this.#db.query('SELECT count(*)::int AS n FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2', [boardId, column.id])).rows[0].n;
    await this.#db.query(
      `INSERT INTO app.task_board_positions (id, task_id, workboard_id, column_id, position) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (task_id, workboard_id) DO UPDATE SET column_id = excluded.column_id, position = excluded.position, updated_at = now()`,
      [randomUUID(), taskId, boardId, column.id, inColumn],
    );
    const done = await this.#doneColumn(boardId);
    await this.#db.query(
      'UPDATE app.tasks SET status = $2, is_completed = $3, completed_at = $4, updated_at = now() WHERE id = $1',
      [taskId, column.name, column.id === done, column.id === done ? new Date() : null],
    );
    return this.#taskView(circleId, taskId);
  }

  async removeFromBoard(m: AuthedMember, circleId: Scope, boardId: string, taskId: string) {
    await this.#memberOf(circleId, m);
    const pos = (await this.#db.query('SELECT id, column_id, position FROM app.task_board_positions WHERE task_id = $1 AND workboard_id = $2', [taskId, boardId])).rows[0];
    if (!pos) throw new IdentityError('That task is not on this workboard.', 404);
    await this.#db.query('DELETE FROM app.task_board_positions WHERE id = $1', [pos.id]);
    await this.#db.query('UPDATE app.task_board_positions SET position = position - 1 WHERE workboard_id = $1 AND column_id = $2 AND position > $3', [boardId, pos.column_id, pos.position]);
    return { removed: true };
  }

  // ── the Decision Log ──────────────────────────────────────────────────────

  /** The log's board, with every decision made here (those without tasks too). */
  async decisionLog(m: AuthedMember, circleId: Scope) {
    await this.#memberOf(circleId, m);
    const log = await this.#log(circleId, m.identityUuid);
    const { workboard } = await this.get(m, circleId, log.id);
    const decisions = (await this.#db.query(
      `SELECT d.id, d.title, d.decision_type, d.completed_at, r.outcome,
              (SELECT count(*)::int FROM app.tasks t WHERE t.decision_id = d.id) AS tasks,
              (SELECT count(*)::int FROM app.tasks t WHERE t.decision_id = d.id AND t.is_completed) AS tasks_done
         FROM app.decisions d JOIN app.decision_records r ON r.decision_id = d.id
        WHERE d.circle_id IS $1 AND d.status = 'completed' ORDER BY d.completed_at DESC LIMIT 200`, [circleId],
    )).rows;
    return {
      workboard,
      decisions: decisions.map((d) => ({
        id: d.id as string, title: d.title as string, decisionType: d.decision_type as string, outcome: d.outcome as string,
        completedAt: d.completed_at as Date, tasks: d.tasks as number, tasksDone: d.tasks_done as number,
      })),
    };
  }

  /** The boards this member can move a task to: the ordinary ones of the circles they are in. */
  async boardsFor(m: AuthedMember) {
    const r = await this.#db.query(
      `SELECT w.id, w.name, w.circle_id, c.name AS circle_name FROM app.workboards w
         JOIN app.circles c ON c.id = w.circle_id JOIN app.circle_members cm ON cm.circle_id = c.id AND cm.identity_uuid = $1
        WHERE w.kind = 'board' AND c.archived_at IS NULL ORDER BY lower(c.name), w.is_default DESC, w.created_at`, [m.identityUuid],
    );
    return { workboards: r.rows.map((w) => ({ id: w.id as string, name: w.name as string, circleId: w.circle_id as string, circleName: w.circle_name as string })) };
  }

  /** Take a task off the board it is on and put it on another one, which may be another circle's. */
  async moveToBoard(m: AuthedMember, circleId: Scope, taskId: string, body: { circleId?: unknown; workboardId?: unknown }) {
    await this.#memberOf(circleId, m);
    const task = (await this.#db.query('SELECT id, role_id, is_completed FROM app.tasks WHERE id = $1 AND circle_id IS $2', [taskId, circleId])).rows[0];
    if (!task) throw new IdentityError('No such task in this group.', 404);
    const to = text(body.circleId, 'circleId', 1, 200);
    const boardId = text(body.workboardId, 'workboardId', 1, 200);
    await this.#memberOf(to, m);
    const board = (await this.#db.query("SELECT id, columns, done_column_id FROM app.workboards WHERE id = $1 AND circle_id = $2 AND kind = 'board'", [boardId, to])).rows[0];
    if (!board) throw new IdentityError('No such workboard in this group.', 404);
    if (to !== circleId) {
      if (task.role_id) throw new IdentityError(`This task is given to the role ${(await this.#role(task.role_id)).name}, which belongs here. Take it off the role, then move it.`, 409);
      const outside = (await this.#db.query(
        `SELECT m.display_name FROM app.task_assignees a JOIN app.members m USING (identity_uuid)
          WHERE a.task_id = $1 AND a.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM app.circle_members cm WHERE cm.circle_id = $2 AND cm.identity_uuid = a.identity_uuid)`, [taskId, to],
      )).rows.map((r) => r.display_name as string);
      if (outside.length) {
        throw new IdentityError(`${outside.join(', ')} ${outside.length === 1 ? 'has this task but is' : 'have this task but are'} not in that group. Give the task to someone who is, then move it.`, 409);
      }
    }
    const column = pickColumn(Array.isArray(board.columns) ? board.columns : []);
    await this.#notStraightToDone(m, task, boardId, column.id);
    const done = board.done_column_id === column.id;
    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      for (const p of (await c.query('SELECT id, workboard_id, column_id, position FROM app.task_board_positions WHERE task_id = $1', [taskId])).rows) {
        await c.query('DELETE FROM app.task_board_positions WHERE id = $1', [p.id]);
        await c.query('UPDATE app.task_board_positions SET position = position - 1 WHERE workboard_id = $1 AND column_id = $2 AND position > $3', [p.workboard_id, p.column_id, p.position]);
      }
      const at = (await c.query('SELECT count(*)::int AS n FROM app.task_board_positions WHERE workboard_id = $1 AND column_id = $2', [boardId, column.id])).rows[0].n;
      await c.query('INSERT INTO app.task_board_positions (id, task_id, workboard_id, column_id, position) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), taskId, boardId, column.id, at]);
      await c.query('UPDATE app.tasks SET circle_id = $2, status = $3, is_completed = $4, completed_at = $5, updated_at = now() WHERE id = $1',
        [taskId, to, column.name, done, done ? new Date() : null]);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    return this.#taskView(to, taskId);
  }

  /** The tasks agreed with a decision, created in its log once the record is signed. Anyone no longer there is left off. */
  async addDecisionTasks(d: { id: string; title: string; circleId: Scope; by: string }, tasks: DecisionTaskInput[]) {
    if (!tasks.length) return;
    const board = await this.#log(d.circleId, d.by);
    const column = pickColumn(board.columns);
    for (const t of tasks) {
      const assigneeUuids: string[] = [];
      for (const did of t.assignees ?? []) assigneeUuids.push(...await this.#assigneeUuids(d.circleId, [did]).catch(() => []));
      const fields = this.#taskFields({ name: t.name, dueDate: t.dueDate });
      const id = await this.#insertTask({ circleId: d.circleId, fields, assigneeUuids, board, column, createdBy: d.by, decisionId: d.id });
      await this.#tellAssignees(d.circleId, id, fields.name, assigneeUuids, d.by, `It follows from the decision “${d.title}”.`);
    }
  }

  /** Check the tasks someone wants a decision to create, before it is recorded. */
  async checkDecisionTasks(circleId: Scope, raw: unknown): Promise<DecisionTaskInput[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > 50) throw new IdentityError('tasks must be a list of up to 50.');
    const out: DecisionTaskInput[] = [];
    for (const x of raw as Array<Record<string, unknown> | null>) {
      const f = this.#taskFields({ name: x?.name, dueDate: x?.dueDate });
      const assignees = x?.assignees ?? [];
      await this.#assigneeUuids(circleId, assignees);
      out.push({ name: f.name, assignees: assignees as string[], dueDate: f.dueDate ? f.dueDate.toISOString() : null });
    }
    return out;
  }

  /** The tasks that follow from a decision, wherever they are now, as far as the member may open them. */
  async tasksOf(m: AuthedMember, decisionId: string) {
    const r = await this.#db.query(
      `SELECT t.id, t.name, t.status, t.is_completed, t.circle_id, t.due_date, w.name AS board, w.kind FROM app.tasks t
         LEFT JOIN app.task_board_positions p ON p.task_id = t.id LEFT JOIN app.workboards w ON w.id = p.workboard_id
        WHERE t.decision_id = $1 AND t.is_archived = false
          AND (t.circle_id IS NULL OR EXISTS (SELECT 1 FROM app.circle_members cm WHERE cm.circle_id = t.circle_id AND cm.identity_uuid = $2))
        ORDER BY t.created_at, t.rowid`, [decisionId, m.identityUuid],
    );
    const people = r.rowCount ? (await this.#db.query(
      `SELECT a.task_id, m.did, m.display_name FROM app.task_assignees a JOIN app.members m USING (identity_uuid)
        WHERE a.status = 'active' AND a.task_id = ANY($1) ORDER BY lower(m.display_name)`, [r.rows.map((t) => t.id)],
    )).rows : [];
    return r.rows.map((t) => ({
      id: t.id as string, name: t.name as string, status: t.status as string, isCompleted: Boolean(t.is_completed), circleId: t.circle_id as string | null,
      dueDate: t.due_date as Date | null, board: t.board as string | null, onLog: t.kind === 'decision_log',
      assignees: people.filter((p) => p.task_id === t.id).map((p) => ({ did: p.did as string, displayName: p.display_name as string })),
    }));
  }

  async #firstBoard(circleId: string, by: string): Promise<{ id: string; columns: ColumnRow[] }> {
    const columns = WORKBOARD_TEMPLATES[0].columns.map((c) => ({ ...c }));
    const id = randomUUID();
    await this.#db.query(
      'INSERT INTO app.workboards (id, circle_id, name, columns, done_column_id, is_default, created_by) VALUES ($1, $2, $3, $4, $5, true, $6)',
      [id, circleId, 'Tasks', JSON.stringify(columns), detectDone(columns), by],
    );
    return { id, columns };
  }

  /** The scope's log, made the first time it is needed. */
  async #log(circleId: Scope, by: string): Promise<{ id: string; columns: ColumnRow[] }> {
    const find = async () => (await this.#db.query("SELECT id, columns FROM app.workboards WHERE circle_id IS $1 AND kind = 'decision_log'", [circleId])).rows[0] as { id: string; columns: ColumnRow[] } | undefined;
    const found = await find();
    if (found) return found;
    const columns = DECISION_LOG_COLUMNS.map((c) => ({ ...c }));
    await this.#db.query(
      `INSERT INTO app.workboards (id, circle_id, kind, name, columns, done_column_id, created_by) VALUES ($1, $2, 'decision_log', 'Decision Log', $3, $4, $5) ON CONFLICT DO NOTHING`,
      [randomUUID(), circleId, JSON.stringify(columns), detectDone(columns), by],
    );
    return (await find())!;
  }

  async #notTheLog(circleId: Scope, boardId: string) {
    const r = await this.#db.query("SELECT 1 FROM app.workboards WHERE id = $1 AND circle_id IS $2 AND kind = 'decision_log'", [boardId, circleId]);
    if (r.rowCount) throw new IdentityError('The Decision Log cannot be changed or deleted. Its tasks can be moved to other boards.', 409);
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  async #memberOf(circleId: Scope, m: AuthedMember) {
    if (circleId === null) return; // every member is in the organization
    const c = await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1', [circleId]);
    if (!c.rowCount) throw new IdentityError('No such group.', 404);
    const cm = await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, m.identityUuid]);
    if (!cm.rowCount) throw new IdentityError('You are not a member of this group.', 403);
  }

  async #inScope(circleId: Scope, identityUuid: string): Promise<boolean> {
    return circleId === null || (await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, identityUuid])).rowCount > 0;
  }

  /** The role a task is given to: one of the task's own scope, still in use. */
  async #roleHere(circleId: Scope, raw: unknown): Promise<TaskRole | null> {
    if (raw === undefined || raw === null || raw === '') return null;
    const role = await this.#role(text(raw, 'roleId', 1, 200));
    if (role.circle_id !== circleId) throw new IdentityError('That role belongs to a different group.', 409);
    if (role.archived_at) throw new IdentityError('This role is archived.', 409);
    return role;
  }

  async #role(id: string): Promise<TaskRole> {
    const r = (await this.#db.query('SELECT id, name, circle_id, approvals, archived_at FROM app.roles WHERE id = $1', [id])).rows[0];
    if (!r) throw new IdentityError('No such role.', 404);
    return { ...r, circle_id: r.circle_id ?? null } as TaskRole;
  }

  async #holders(role: TaskRole | null): Promise<string[]> {
    if (!role) return [];
    return (await this.#db.query("SELECT identity_uuid FROM app.role_assignments WHERE role_id = $1 AND status = 'accepted'", [role.id])).rows.map((r) => r.identity_uuid as string);
  }

  /** Whether this member needs someone else to agree that a task of this role is finished. An archived role holds nothing back. */
  async #heldBack(m: AuthedMember, role: TaskRole): Promise<boolean> {
    return !role.archived_at && role.approvals.includes('task.complete') && !(await this.#approvals.actsAlone(m, role));
  }

  async #notStraightToDone(m: AuthedMember, task: Record<string, any>, boardId: string, columnId: string) {
    if (!task.role_id || task.is_completed || columnId !== await this.#doneColumn(boardId)) return;
    const role = await this.#role(task.role_id);
    if (await this.#heldBack(m, role)) throw new IdentityError(`Finishing a task given to ${role.name} needs approval. Move it to the done column on its own board to ask.`, 409);
  }

  #taskFields(body: Record<string, unknown>): TaskFields {
    const name = text(body.name, 'name', 1, 200);
    const description = body.description === undefined || body.description === null ? '' : text(body.description, 'description', 0, 8000);
    const goals = body.goals === undefined || body.goals === null ? '' : text(body.goals, 'goals', 0, 8000);
    const definitionOfDone = body.definitionOfDone === undefined || body.definitionOfDone === null ? '' : text(body.definitionOfDone, 'definitionOfDone', 0, 8000);
    return {
      name,
      description,
      goals,
      definitionOfDone,
      priority: body.priority === undefined ? 'medium' as TaskPriority : priority(body.priority),
      estimatedHours: optionalNumber(body.estimatedHours, 'estimatedHours', 0, 1_000_000),
      actualHours: optionalNumber(body.actualHours, 'actualHours', 0, 1_000_000),
      dueDate: optionalDate(body.dueDate, 'dueDate'),
      tags: tags(body.tags),
    };
  }

  /** Someone left the organization: what they have not finished is free for others. */
  async memberLeft(identityUuid: string) {
    await this.#db.query(
      "UPDATE app.task_assignees SET status = 'inactive', unassigned_at = now() WHERE identity_uuid = $1 AND status = 'active' AND task_id IN (SELECT id FROM app.tasks WHERE NOT is_completed)", [identityUuid]);
  }

  /** Resolve assignee DIDs to member UUIDs, verifying each is in the circle. */
  async #assigneeUuids(circleId: Scope, raw: unknown): Promise<string[]> {
    if (!Array.isArray(raw)) throw new IdentityError('assignees must be an array of member DIDs.', 400);
    const out: string[] = [];
    for (const did of raw) {
      if (typeof did !== 'string') throw new IdentityError('assignees must be an array of member DIDs.', 400);
      const m = (await this.#db.query("SELECT identity_uuid FROM app.members WHERE did = $1 AND kind <> 'former'", [did])).rows[0];
      if (!m) throw new IdentityError('That person is not a member of this organization.', 404);
      const inScope = circleId === null
        || (await this.#db.query('SELECT 1 FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, m.identity_uuid])).rowCount;
      if (!inScope) throw new IdentityError('Assignees must be members of this group.', 404);
      if (!out.includes(m.identity_uuid as string)) out.push(m.identity_uuid as string);
    }
    return out;
  }

  /** Differential assignee update, preserving history (removed → inactive). */
  async #syncAssignees(taskId: string, next: string[]): Promise<string[]> {
    const current = (await this.#db.query('SELECT identity_uuid FROM app.task_assignees WHERE task_id = $1 AND status = $2', [taskId, 'active'])).rows.map((r) => r.identity_uuid as string);
    const removed = current.filter((u) => !next.includes(u));
    const added = next.filter((u) => !current.includes(u));
    if (removed.length) {
      await this.#db.query(
        'UPDATE app.task_assignees SET status = $3, unassigned_at = now() WHERE task_id = $1 AND identity_uuid = ANY($2) AND status = $4',
        [taskId, removed, 'inactive', 'active'],
      );
    }
    for (const uuid of added) {
      const existing = (await this.#db.query('SELECT id FROM app.task_assignees WHERE task_id = $1 AND identity_uuid = $2 AND status = $3', [taskId, uuid, 'inactive'])).rows[0];
      if (existing) {
        await this.#db.query('UPDATE app.task_assignees SET status = $3, assigned_at = now(), unassigned_at = NULL WHERE id = $1', [existing.id, taskId, 'active']);
      } else {
        await this.#db.query('INSERT INTO app.task_assignees (id, task_id, identity_uuid) VALUES ($1, $2, $3)', [randomUUID(), taskId, uuid]);
      }
    }
    return added;
  }

  async #positions(boardIds: string[]): Promise<{ positions: Array<Record<string, unknown>> }> {
    if (!boardIds.length) return { positions: [] };
    const rows = await this.#db.query(
      `SELECT p.task_id, p.workboard_id, p.column_id, p.position,
              t.id, t.circle_id, t.name, t.description, t.goals, t.definition_of_done, t.status, t.priority, t.is_archived, t.is_completed,
              t.estimated_hours, t.actual_hours, t.due_date, t.completed_at, t.tags, t.decision_id, t.role_id, (SELECT r.name FROM app.roles r WHERE r.id = t.role_id) AS role_name, t.created_by, t.created_at, t.updated_at
         FROM app.task_board_positions p JOIN app.tasks t ON t.id = p.task_id
        WHERE p.workboard_id = ANY($1) AND t.is_archived = false
        ORDER BY p.workboard_id, p.position ASC`, [boardIds],
    );
    return { positions: rows.rows };
  }

  async #assignees(boardIds: string[]): Promise<Map<string, unknown[]>> {
    if (!boardIds.length) return new Map();
    const taskIds = (await this.#db.query(
      'SELECT DISTINCT task_id FROM app.task_board_positions WHERE workboard_id = ANY($1)', [boardIds],
    )).rows.map((r) => r.task_id as string);
    if (!taskIds.length) return new Map();
    const rows = await this.#db.query(
      `SELECT a.task_id, a.identity_uuid, m.did, m.display_name
         FROM app.task_assignees a JOIN app.members m USING (identity_uuid)
        WHERE a.task_id = ANY($1) AND a.status = 'active' ORDER BY lower(m.display_name)`, [taskIds],
    );
    const map = new Map<string, unknown[]>();
    for (const r of rows.rows) {
      const arr = map.get(r.task_id as string) ?? [];
      arr.push({ identity_uuid: r.identity_uuid, did: r.did, display_name: r.display_name }); // as shapeTask reads them
      map.set(r.task_id as string, arr);
    }
    return map;
  }

  async #taskView(circleId: Scope, taskId: string): Promise<{ task: unknown }> {
    const t = (await this.#db.query('SELECT t.*, r.name AS role_name FROM app.tasks t LEFT JOIN app.roles r ON r.id = t.role_id WHERE t.id = $1 AND t.circle_id IS $2', [taskId, circleId])).rows[0];
    if (!t) throw new IdentityError('No such task in this group.', 404);
    const assignees = (await this.#db.query(
      `SELECT a.identity_uuid, m.did, m.display_name FROM app.task_assignees a JOIN app.members m USING (identity_uuid)
        WHERE a.task_id = $1 AND a.status = 'active' ORDER BY lower(m.display_name)`, [taskId],
    )).rows as Array<{ identity_uuid: string; did: string; display_name: string }>;
    return { task: shapeTask(t, assignees) };
  }

  async #doneColumn(boardId: string): Promise<string | null> {
    const r = (await this.#db.query('SELECT done_column_id FROM app.workboards WHERE id = $1', [boardId])).rows[0];
    return (r?.done_column_id as string | null) ?? null;
  }

  #shapeBoard(b: Record<string, unknown>, positions: Array<Record<string, unknown>>, assignees: Map<string, unknown[]>): unknown {
    const cols: ColumnRow[] = Array.isArray(b.columns) ? b.columns : [];
    const boardPositions = positions
      .filter((p) => p.workboard_id === b.id)
      .sort((a, z) => (a.position as number) - (z.position as number))
      .map((p) => ({
        taskId: p.task_id as string, columnId: p.column_id as string, position: p.position as number,
        task: shapeTask(p, (assignees.get(p.task_id as string) ?? []) as Array<{ identity_uuid: string; did: string; display_name: string }>),
      }));
    return {
      id: b.id, circleId: b.circle_id, name: b.name, description: b.description,
      columns: cols.map((c) => ({ id: c.id, name: c.name, order: c.order })),
      kind: b.kind, doneColumnId: b.done_column_id ?? null, isDefault: Boolean(b.is_default),
      createdBy: b.created_by, createdAt: iso(b.created_at), updatedAt: iso(b.updated_at),
      taskPositions: boardPositions,
    };
  }
}

// ── pure helpers ─────────────────────────────────────────────────────────────

interface TaskRole { id: string; name: string; circle_id: string | null; approvals: string[]; archived_at: Date | null }

interface TaskFields {
  name: string; description: string; goals: string; definitionOfDone: string; priority: TaskPriority;
  estimatedHours: number | null; actualHours: number | null; dueDate: Date | null; tags: string[];
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function priority(v: unknown): TaskPriority {
  const s = String(v ?? '').toLowerCase();
  if (!PRIORITIES.has(s)) throw new IdentityError('priority must be low, medium, high or urgent');
  return s as TaskPriority;
}

function tags(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new IdentityError('tags must be an array.');
  return v.map((t) => text(t, 'tag', 1, 80));
}

function optionalNumber(v: unknown, field: string, min: number, max: number): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new IdentityError(`${field} must be a number between ${min} and ${max}.`);
  return n;
}

function optionalDate(v: unknown, field: string): Date | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new IdentityError(`${field} must be an ISO date.`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new IdentityError(`${field} must be an ISO date.`);
  return d;
}

function parseColumns(v: unknown): ColumnRow[] {
  if (!Array.isArray(v) || v.length === 0) throw new IdentityError('columns must be a non-empty array.');
  const cols = v.map((c, i) => {
    const id = text((c as { id?: unknown })?.id, 'column id', 1, 200);
    const name = text((c as { name?: unknown })?.name, 'column name', 1, 120);
    const order = typeof (c as { order?: unknown })?.order === 'number' ? (c as { order: number }).order : i;
    return { id, name, order };
  });
  if (new Set(cols.map((c) => c.id)).size !== cols.length) throw new IdentityError('Column ids must be unique.');
  return cols;
}

/** The first column by order; a requested column is used only if it exists. */
function pickColumn(columns: ColumnRow[], requested?: string): ColumnRow {
  const sorted = [...columns].sort((a, b) => a.order - b.order);
  const hit = requested ? sorted.find((c) => c.id === requested) : undefined;
  if (hit) return hit;
  return sorted[0] ?? { id: 'todo', name: 'To Do', order: 0 };
}

function detectDone(columns: ColumnRow[]): string | null {
  const done = columns.find((c) => DONE_NAMES.has(c.name.trim().toLowerCase()));
  return done ? done.id : null;
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? '');
}

function shapeTask(t: Record<string, unknown>, assignees: Array<{ identity_uuid: string; did: string; display_name: string }>): unknown {
  return {
    id: t.id, circleId: t.circle_id, decisionId: t.decision_id ?? null, roleId: t.role_id ?? null, roleName: t.role_name ?? null, name: t.name,
    description: t.description ?? '', goals: t.goals ?? '', definitionOfDone: t.definition_of_done ?? '',
    status: t.status ?? 'To Do', priority: t.priority ?? 'medium',
    isArchived: Boolean(t.is_archived), isCompleted: Boolean(t.is_completed),
    estimatedHours: t.estimated_hours === null || t.estimated_hours === undefined ? null : Number(t.estimated_hours),
    actualHours: t.actual_hours === null || t.actual_hours === undefined ? null : Number(t.actual_hours),
    dueDate: t.due_date == null ? null : (t.due_date instanceof Date ? t.due_date.toISOString() : String(t.due_date)),
    completedAt: t.completed_at == null ? null : (t.completed_at instanceof Date ? t.completed_at.toISOString() : String(t.completed_at)),
    tags: Array.isArray(t.tags) ? t.tags : [],
    assignees: assignees.map((a) => ({ identityUuid: a.identity_uuid, did: a.did, displayName: a.display_name })),
    createdBy: t.created_by, createdAt: iso(t.created_at), updatedAt: iso(t.updated_at),
  };
}

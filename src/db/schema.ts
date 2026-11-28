// Local SQLite cache for the EVC Mesh plugin (bb.storage.database()).
//
// Migrations are append-only: never edit a shipped statement, add a new one.
// raw_json holds only the stripped, normalized task (see mesh-api.ts): no
// checkout tokens, no emails, no presigned URLs, never the apiKey.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { TaskSummary } from "../contracts";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

export const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS mesh_project_bindings (
     bb_project_id TEXT PRIMARY KEY,
     mesh_project_id TEXT NOT NULL,
     mesh_project_name TEXT,
     default_assignee_id TEXT,
     updated_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS mesh_tasks_cache (
     task_id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL,
     short_id TEXT NOT NULL,
     title TEXT NOT NULL,
     status_slug TEXT,
     priority TEXT,
     assignee_id TEXT,
     assignee_name TEXT,
     runtime_kind TEXT,
     human_gate_json TEXT,
     updated_at TEXT,
     raw_json TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS mesh_fleet_watches (
     task_id TEXT PRIMARY KEY,
     origin_bb_thread_id TEXT NOT NULL,
     last_status_slug TEXT,
     last_runtime_kind TEXT,
     last_notified_at INTEGER,
     active INTEGER DEFAULT 1
   )`,
  `CREATE TABLE IF NOT EXISTS mesh_sync_state (
     key TEXT PRIMARY KEY,
     value TEXT,
     updated_at INTEGER NOT NULL
   )`,
  // Thread ↔ card/doc links (linkThread / getThreadBinding / configure()).
  `CREATE TABLE IF NOT EXISTS mesh_thread_links (
     bb_thread_id TEXT PRIMARY KEY,
     mesh_task_id TEXT,
     mesh_doc_id TEXT,
     updated_at INTEGER NOT NULL
   )`,
  // Dedup ledger for "Send to Fleet" notifications: one row per
  // (task_id, status_slug, runtime_kind) that was already announced.
  `CREATE TABLE IF NOT EXISTS mesh_fleet_notifications (
     task_id TEXT NOT NULL,
     status_slug TEXT NOT NULL,
     runtime_kind TEXT NOT NULL,
     mode TEXT NOT NULL,
     notified_at INTEGER NOT NULL,
     PRIMARY KEY (task_id, status_slug, runtime_kind)
   )`,
];

export interface ProjectBinding {
  bbProjectId: string;
  meshProjectId: string;
  meshProjectName: string | null;
  defaultAssigneeId: string | null;
  updatedAt: number;
}

export interface FleetWatch {
  taskId: string;
  originThreadId: string;
  lastStatusSlug: string | null;
  lastRuntimeKind: string | null;
  lastNotifiedAt: number | null;
  active: boolean;
}

export interface ThreadLink {
  threadId: string;
  taskId: string | null;
  docId: string | null;
  updatedAt: number;
}

/** Typed accessors over the plugin database. All calls are synchronous. */
export class MeshStore {
  constructor(private readonly db: Db) {}

  static open(bb: BbPluginApi): MeshStore {
    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS);
    return new MeshStore(db);
  }

  // ---- project bindings -------------------------------------------------
  getBinding(bbProjectId: string): ProjectBinding | null {
    const row = this.db
      .prepare(
        `SELECT bb_project_id, mesh_project_id, mesh_project_name, default_assignee_id, updated_at
           FROM mesh_project_bindings WHERE bb_project_id = ?`,
      )
      .get(bbProjectId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      bbProjectId: String(row.bb_project_id),
      meshProjectId: String(row.mesh_project_id),
      meshProjectName: (row.mesh_project_name as string | null) ?? null,
      defaultAssigneeId: (row.default_assignee_id as string | null) ?? null,
      updatedAt: Number(row.updated_at),
    };
  }

  listBindings(): ProjectBinding[] {
    const rows = this.db
      .prepare(`SELECT bb_project_id FROM mesh_project_bindings ORDER BY bb_project_id`)
      .all() as Array<{ bb_project_id: string }>;
    return rows.map((r) => this.getBinding(r.bb_project_id)).filter((b): b is ProjectBinding => b !== null);
  }

  setBinding(binding: Omit<ProjectBinding, "updatedAt">, now = Date.now()): ProjectBinding {
    this.db
      .prepare(
        `INSERT INTO mesh_project_bindings (bb_project_id, mesh_project_id, mesh_project_name, default_assignee_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(bb_project_id) DO UPDATE SET
           mesh_project_id = excluded.mesh_project_id,
           mesh_project_name = excluded.mesh_project_name,
           default_assignee_id = excluded.default_assignee_id,
           updated_at = excluded.updated_at`,
      )
      .run(binding.bbProjectId, binding.meshProjectId, binding.meshProjectName, binding.defaultAssigneeId, now);
    return { ...binding, updatedAt: now };
  }

  // ---- task cache -------------------------------------------------------
  upsertTask(task: TaskSummary): void {
    const gate = task.humanGate
      ? JSON.stringify({ class: task.humanGateClass, armedAt: task.humanGateArmedAt })
      : null;
    this.db
      .prepare(
        `INSERT INTO mesh_tasks_cache (task_id, project_id, short_id, title, status_slug, priority, assignee_id,
            assignee_name, runtime_kind, human_gate_json, updated_at, raw_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           project_id = excluded.project_id, short_id = excluded.short_id, title = excluded.title,
           status_slug = excluded.status_slug, priority = excluded.priority, assignee_id = excluded.assignee_id,
           assignee_name = excluded.assignee_name, runtime_kind = excluded.runtime_kind,
           human_gate_json = excluded.human_gate_json, updated_at = excluded.updated_at, raw_json = excluded.raw_json`,
      )
      .run(
        task.taskId,
        task.projectId,
        task.shortId,
        task.title,
        task.statusSlug,
        task.priority,
        task.assigneeId,
        task.assigneeName,
        task.runtimeKind,
        gate,
        task.updatedAt,
        JSON.stringify(task),
      );
  }

  getCachedTask(taskId: string): TaskSummary | null {
    const row = this.db.prepare(`SELECT raw_json FROM mesh_tasks_cache WHERE task_id = ?`).get(taskId) as
      | { raw_json: string | null }
      | undefined;
    if (!row?.raw_json) return null;
    try {
      return JSON.parse(row.raw_json) as TaskSummary;
    } catch {
      return null;
    }
  }

  listCachedTasks(filter: { projectId?: string; humanGateOnly?: boolean } = {}): TaskSummary[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (filter.projectId) {
      where.push("project_id = ?");
      args.push(filter.projectId);
    }
    if (filter.humanGateOnly) where.push("human_gate_json IS NOT NULL");
    const sql = `SELECT raw_json FROM mesh_tasks_cache ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                 ORDER BY updated_at DESC`;
    return (this.db.prepare(sql).all(...args) as Array<{ raw_json: string }>).map(
      (r) => JSON.parse(r.raw_json) as TaskSummary,
    );
  }

  // ---- fleet watches ----------------------------------------------------
  addWatch(taskId: string, originThreadId: string): void {
    this.db
      .prepare(
        `INSERT INTO mesh_fleet_watches (task_id, origin_bb_thread_id, active) VALUES (?, ?, 1)
         ON CONFLICT(task_id) DO UPDATE SET origin_bb_thread_id = excluded.origin_bb_thread_id, active = 1`,
      )
      .run(taskId, originThreadId);
  }

  listWatches(activeOnly = true): FleetWatch[] {
    const rows = this.db
      .prepare(
        `SELECT task_id, origin_bb_thread_id, last_status_slug, last_runtime_kind, last_notified_at, active
           FROM mesh_fleet_watches ${activeOnly ? "WHERE active = 1" : ""} ORDER BY task_id`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      taskId: String(r.task_id),
      originThreadId: String(r.origin_bb_thread_id),
      lastStatusSlug: (r.last_status_slug as string | null) ?? null,
      lastRuntimeKind: (r.last_runtime_kind as string | null) ?? null,
      lastNotifiedAt: (r.last_notified_at as number | null) ?? null,
      active: Number(r.active) === 1,
    }));
  }

  updateWatchState(taskId: string, statusSlug: string | null, runtimeKind: string | null, active: boolean): void {
    this.db
      .prepare(
        `UPDATE mesh_fleet_watches SET last_status_slug = ?, last_runtime_kind = ?, active = ? WHERE task_id = ?`,
      )
      .run(statusSlug, runtimeKind, active ? 1 : 0, taskId);
  }

  /**
   * Claim the right to announce (task, status, runtime) once. Returns true
   * only for the first claim; every later claim of the same triple is false.
   */
  claimNotification(taskId: string, statusSlug: string, runtimeKind: string, mode: string, now = Date.now()): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO mesh_fleet_notifications (task_id, status_slug, runtime_kind, mode, notified_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(taskId, statusSlug, runtimeKind, mode, now);
    if (res.changes === 1) {
      this.db.prepare(`UPDATE mesh_fleet_watches SET last_notified_at = ? WHERE task_id = ?`).run(now, taskId);
      return true;
    }
    return false;
  }

  /** Undo a claim whose delivery failed, so the next sync retries it. */
  releaseNotification(taskId: string, statusSlug: string, runtimeKind: string): void {
    this.db
      .prepare(`DELETE FROM mesh_fleet_notifications WHERE task_id = ? AND status_slug = ? AND runtime_kind = ?`)
      .run(taskId, statusSlug, runtimeKind);
  }

  /**
   * Drop a task's claims for every other (status, runtime) pair: once the card
   * has moved on, returning to an earlier state is a new event.
   */
  forgetOtherNotifications(taskId: string, statusSlug: string, runtimeKind: string): void {
    this.db
      .prepare(
        `DELETE FROM mesh_fleet_notifications
          WHERE task_id = ? AND NOT (status_slug = ? AND runtime_kind = ?)`,
      )
      .run(taskId, statusSlug, runtimeKind);
  }

  countNotifications(taskId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM mesh_fleet_notifications WHERE task_id = ?`)
      .get(taskId) as { n: number };
    return Number(row.n);
  }

  // ---- thread links -----------------------------------------------------
  setThreadLink(threadId: string, taskId: string | null, docId: string | null, now = Date.now()): ThreadLink {
    this.db
      .prepare(
        `INSERT INTO mesh_thread_links (bb_thread_id, mesh_task_id, mesh_doc_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(bb_thread_id) DO UPDATE SET mesh_task_id = excluded.mesh_task_id,
           mesh_doc_id = excluded.mesh_doc_id, updated_at = excluded.updated_at`,
      )
      .run(threadId, taskId, docId, now);
    return { threadId, taskId, docId, updatedAt: now };
  }

  /** Distinct Mesh cards linked to any thread, in a stable order. */
  listLinkedTaskIds(): string[] {
    const rows = this.db
      .prepare(`SELECT DISTINCT mesh_task_id FROM mesh_thread_links WHERE mesh_task_id IS NOT NULL ORDER BY mesh_task_id`)
      .all() as Array<{ mesh_task_id: string }>;
    return rows.map((r) => r.mesh_task_id);
  }

  getThreadLink(threadId: string): ThreadLink | null {
    const row = this.db
      .prepare(`SELECT bb_thread_id, mesh_task_id, mesh_doc_id, updated_at FROM mesh_thread_links WHERE bb_thread_id = ?`)
      .get(threadId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      threadId: String(row.bb_thread_id),
      taskId: (row.mesh_task_id as string | null) ?? null,
      docId: (row.mesh_doc_id as string | null) ?? null,
      updatedAt: Number(row.updated_at),
    };
  }

  // ---- sync state -------------------------------------------------------
  setState(key: string, value: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO mesh_sync_state (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, now);
  }

  getState(key: string): { value: string | null; updatedAt: number } | null {
    const row = this.db.prepare(`SELECT value, updated_at FROM mesh_sync_state WHERE key = ?`).get(key) as
      | { value: string | null; updated_at: number }
      | undefined;
    return row ? { value: row.value, updatedAt: Number(row.updated_at) } : null;
  }

  /**
   * Bind the cache to one Mesh instance and workspace. When `scope` differs
   * from the stored one, every cached row (cards, bindings, watches, thread
   * links, notification claims, sync state) belongs to another workspace and
   * is dropped. Returns true when the cache was reset.
   */
  ensureScope(scope: string): boolean {
    const prev = this.getState(SCOPE_KEY)?.value ?? null;
    if (prev === scope) return false;
    const wipe = this.db.transaction(() => {
      for (const table of [
        "mesh_tasks_cache",
        "mesh_project_bindings",
        "mesh_fleet_watches",
        "mesh_fleet_notifications",
        "mesh_thread_links",
        "mesh_sync_state",
      ]) {
        this.db.prepare(`DELETE FROM ${table}`).run();
      }
      this.setState(SCOPE_KEY, scope);
    });
    wipe();
    return prev !== null;
  }
}

const SCOPE_KEY = "scope";

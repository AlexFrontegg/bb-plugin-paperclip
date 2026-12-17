import type { BbPluginApi } from "@get-bb/plugin-sdk";

const INACTIVE_RETENTION_DAYS = 30;
const MAX_DELIVERY_ATTEMPTS = 20;

export type Assignment = { issueId: string; threadId: string | null; includeSubtasks: boolean };

export type DeliveryKind = "inbox" | "stuck";
export type NewDelivery = { kind: DeliveryKind; issueId: string; payload: unknown };
export type PendingDelivery = NewDelivery & { id: number; attempts: number };
export type DeliveryOutcome = "sent" | "unrouted" | "skipped";

type AssignmentRow = { issue_id: string; thread_id: string | null; include_subtasks: number };
type DeliveryRow = { id: number; kind: DeliveryKind; issue_id: string; payload: string; attempts: number };

export type SourceName = "inbox" | "tasks" | "routines";

export type SourceStatus = {
  source: SourceName;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
};

type StatusRow = {
  source: SourceName;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
};

type NotifiedRow = { key: string; fingerprint: string; active: number };

export function openStore(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS snapshots (source TEXT PRIMARY KEY, payload TEXT NOT NULL, saved_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS source_status (source TEXT PRIMARY KEY, last_attempt_at TEXT, last_success_at TEXT, last_error TEXT, last_error_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS notified (key TEXT PRIMARY KEY, scope TEXT NOT NULL, fingerprint TEXT NOT NULL, active INTEGER NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS slack_links (issue_id TEXT PRIMARY KEY, url TEXT)`,
    `CREATE TABLE IF NOT EXISTS thread_links (link_key TEXT PRIMARY KEY, thread_id TEXT NOT NULL, linked_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS assignments (issue_id TEXT PRIMARY KEY, thread_id TEXT, include_subtasks INTEGER NOT NULL, updated_at TEXT NOT NULL)`,
    `INSERT OR IGNORE INTO assignments (issue_id, thread_id, include_subtasks, updated_at) SELECT link_key, thread_id, 1, linked_at FROM thread_links`,
    `CREATE TABLE IF NOT EXISTS deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, issue_id TEXT NOT NULL, payload TEXT NOT NULL,
       state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, thread_id TEXT, last_error TEXT, created_at TEXT NOT NULL, settled_at TEXT)`,
    `CREATE INDEX IF NOT EXISTS deliveries_state ON deliveries (state)`,
    `CREATE TABLE IF NOT EXISTS request_names (issue_id TEXT PRIMARY KEY, name TEXT NOT NULL)`,
  ]);

  function readSnapshot<T>(source: SourceName): { payload: T; savedAt: string } | null {
    const row = db.prepare(`SELECT payload, saved_at FROM snapshots WHERE source = ?`).get(source) as
      | { payload: string; saved_at: string }
      | undefined;
    return row === undefined ? null : { payload: JSON.parse(row.payload) as T, savedAt: row.saved_at };
  }

  function upsertStatus(source: SourceName, columns: Partial<Omit<StatusRow, "source">>): void {
    const current = (db.prepare(`SELECT * FROM source_status WHERE source = ?`).get(source) as StatusRow | undefined) ?? {
      source,
      last_attempt_at: null,
      last_success_at: null,
      last_error: null,
      last_error_at: null,
    };
    const next = { ...current, ...columns };
    db.prepare(
      `INSERT INTO source_status (source, last_attempt_at, last_success_at, last_error, last_error_at)
       VALUES (@source, @last_attempt_at, @last_success_at, @last_error, @last_error_at)
       ON CONFLICT(source) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, last_success_at = excluded.last_success_at,
         last_error = excluded.last_error, last_error_at = excluded.last_error_at`,
    ).run(next);
  }

  /** Keys whose item is new, came back, or changed since it was last notified. */
  function diffNotified(scope: string, current: Map<string, string>, now: string): string[] {
    const previous = new Map(
      (db.prepare(`SELECT key, fingerprint, active FROM notified WHERE scope = ?`).all(scope) as NotifiedRow[]).map((row) => [row.key, row]),
    );
    const changedKeys: string[] = [];
    const upsert = db.prepare(
      `INSERT INTO notified (key, scope, fingerprint, active, updated_at) VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET fingerprint = excluded.fingerprint, active = 1, updated_at = excluded.updated_at`,
    );
    for (const [key, fingerprint] of current) {
      const before = previous.get(key);
      if (before === undefined || before.active === 0 || before.fingerprint !== fingerprint) changedKeys.push(key);
      upsert.run(key, scope, fingerprint, now);
    }
    const deactivate = db.prepare(`UPDATE notified SET active = 0, updated_at = ? WHERE key = ? AND active = 1`);
    for (const key of previous.keys()) {
      if (!current.has(key)) deactivate.run(now, key);
    }
    return changedKeys;
  }

  return {
    readSnapshot,

    /** Saves a complete scan, queues thread deliveries and returns the keys to notify about, all in one transaction. */
    commitScan<T>(
      source: SourceName,
      payload: T,
      notifyScope: string,
      fingerprints: Map<string, string>,
      deliveriesFor: (changedKeys: string[]) => NewDelivery[],
    ): string[] {
      const now = new Date().toISOString();
      return db.transaction(() => {
        const isFirstScan = readSnapshot(source) === null;
        db.prepare(
          `INSERT INTO snapshots (source, payload, saved_at) VALUES (?, ?, ?)
           ON CONFLICT(source) DO UPDATE SET payload = excluded.payload, saved_at = excluded.saved_at`,
        ).run(source, JSON.stringify(payload), now);
        upsertStatus(source, { last_success_at: now, last_error: null, last_error_at: null });
        const changedKeys = diffNotified(notifyScope, fingerprints, now);
        if (isFirstScan) return [];
        const insert = db.prepare(`INSERT INTO deliveries (kind, issue_id, payload, created_at) VALUES (?, ?, ?, ?)`);
        for (const delivery of deliveriesFor(changedKeys)) insert.run(delivery.kind, delivery.issueId, JSON.stringify(delivery.payload), now);
        return changedKeys;
      })();
    },

    recordAttempt(source: SourceName): void {
      upsertStatus(source, { last_attempt_at: new Date().toISOString() });
    },

    recordFailure(source: SourceName, message: string): void {
      upsertStatus(source, { last_error: message, last_error_at: new Date().toISOString() });
    },

    statuses(): SourceStatus[] {
      const rows = db.prepare(`SELECT * FROM source_status`).all() as StatusRow[];
      return rows.map((row) => ({
        source: row.source,
        lastAttemptAt: row.last_attempt_at,
        lastSuccessAt: row.last_success_at,
        lastError: row.last_error,
        lastErrorAt: row.last_error_at,
      }));
    },

    slackLinks(issueIds: string[]): Map<string, string | null> {
      const select = db.prepare(`SELECT url FROM slack_links WHERE issue_id = ?`);
      const links = new Map<string, string | null>();
      for (const issueId of issueIds) {
        const row = select.get(issueId) as { url: string | null } | undefined;
        if (row !== undefined) links.set(issueId, row.url);
      }
      return links;
    },

    saveSlackLink(issueId: string, url: string | null): void {
      db.prepare(`INSERT INTO slack_links (issue_id, url) VALUES (?, ?) ON CONFLICT(issue_id) DO UPDATE SET url = excluded.url`).run(issueId, url);
    },

    requestNames(): Record<string, string> {
      const rows = db.prepare(`SELECT issue_id, name FROM request_names`).all() as Array<{ issue_id: string; name: string }>;
      return Object.fromEntries(rows.map((row) => [row.issue_id, row.name]));
    },

    renameRequest(issueId: string, name: string): void {
      if (name === "") db.prepare(`DELETE FROM request_names WHERE issue_id = ?`).run(issueId);
      else db.prepare(`INSERT INTO request_names (issue_id, name) VALUES (?, ?) ON CONFLICT(issue_id) DO UPDATE SET name = excluded.name`).run(issueId, name);
    },

    assignments(): Assignment[] {
      const rows = db.prepare(`SELECT issue_id, thread_id, include_subtasks FROM assignments`).all() as AssignmentRow[];
      return rows.map((row) => ({ issueId: row.issue_id, threadId: row.thread_id, includeSubtasks: row.include_subtasks === 1 }));
    },

    saveAssignments(issueIds: string[], threadId: string | null, includeSubtasks: boolean): void {
      const now = new Date().toISOString();
      const upsert = db.prepare(
        `INSERT INTO assignments (issue_id, thread_id, include_subtasks, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(issue_id) DO UPDATE SET thread_id = excluded.thread_id, include_subtasks = excluded.include_subtasks, updated_at = excluded.updated_at`,
      );
      db.transaction(() => {
        for (const issueId of issueIds) upsert.run(issueId, threadId, includeSubtasks ? 1 : 0, now);
      })();
    },

    removeAssignments(issueIds: string[]): void {
      const remove = db.prepare(`DELETE FROM assignments WHERE issue_id = ?`);
      db.transaction(() => {
        for (const issueId of issueIds) remove.run(issueId);
      })();
    },

    pendingDeliveries(): PendingDelivery[] {
      const rows = db.prepare(`SELECT id, kind, issue_id, payload, attempts FROM deliveries WHERE state = 'pending' ORDER BY id`).all() as DeliveryRow[];
      return rows.map((row) => ({ id: row.id, kind: row.kind, issueId: row.issue_id, payload: JSON.parse(row.payload) as unknown, attempts: row.attempts }));
    },

    settleDeliveries(ids: number[], outcome: DeliveryOutcome, threadId: string | null): void {
      const settle = db.prepare(`UPDATE deliveries SET state = ?, thread_id = ?, settled_at = ? WHERE id = ? AND state = 'pending'`);
      const now = new Date().toISOString();
      db.transaction(() => {
        for (const id of ids) settle.run(outcome, threadId, now, id);
      })();
    },

    /** Counts a failed attempt; a delivery that keeps failing is given up as failed. */
    retryDeliveries(ids: number[], error: string): void {
      const retry = db.prepare(
        `UPDATE deliveries SET attempts = attempts + 1, last_error = ?,
           state = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'pending' END,
           settled_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE NULL END
         WHERE id = ? AND state = 'pending'`,
      );
      const now = new Date().toISOString();
      db.transaction(() => {
        for (const id of ids) retry.run(error, MAX_DELIVERY_ATTEMPTS, MAX_DELIVERY_ATTEMPTS, now, id);
      })();
    },

    pruneInactive(): void {
      const cutoff = new Date(Date.now() - INACTIVE_RETENTION_DAYS * 86_400_000).toISOString();
      db.prepare(`DELETE FROM notified WHERE active = 0 AND updated_at < ?`).run(cutoff);
      db.prepare(`DELETE FROM deliveries WHERE state != 'pending' AND settled_at < ?`).run(cutoff);
    },
  };
}

export type Store = ReturnType<typeof openStore>;

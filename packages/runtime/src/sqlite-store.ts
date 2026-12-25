import { DatabaseSync } from 'node:sqlite';
import {
  RuntimeStore,
  type DeliveryAuditRecord,
  type IdempotencyRecord,
  type OnboardingFunnelMetrics,
} from './store.ts';
import type {
  Artifact,
  Evidence,
  Fact,
  Run,
  RuntimeEvent,
  Snapshot,
  Step,
  Task,
} from './types.ts';

const CURRENT_SCHEMA_VERSION = 2;

/**
 * SQLite-backed RuntimeStore using Node's built-in `node:sqlite` (zero native C++ build deps).
 * Hydrates state on startup for crash recovery (T09) and commits writes atomically.
 */
export class SqliteRuntimeStore extends RuntimeStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    super();
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
    this.hydrateFromDisk();
  }

  private initSchema(): void {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as
      | { user_version?: number }
      | undefined;
    const existingVersion = Number(versionRow?.user_version ?? 0);
    if (existingVersion > CURRENT_SCHEMA_VERSION) {
      this.db.close();
      throw new Error(
        `Unsupported newer SQLite schema version ${existingVersion} (max supported: ${CURRENT_SCHEMA_VERSION}).`,
      );
    }

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS steps (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS evidences (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS facts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
      CREATE TABLE IF NOT EXISTS idempotency (
        idem_key TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS delivery_audits (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS funnel_metrics (
        singleton_key TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runs_task_id ON runs (task_id);
      CREATE INDEX IF NOT EXISTS idx_steps_run_seq ON steps (run_id, seq);
      CREATE INDEX IF NOT EXISTS idx_snapshots_task_exp ON snapshots (task_id, expires_at);
      CREATE INDEX IF NOT EXISTS idx_evidences_task_id ON evidences (task_id);
      CREATE INDEX IF NOT EXISTS idx_facts_task_id ON facts (task_id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_task_id ON artifacts (task_id);
      CREATE INDEX IF NOT EXISTS idx_delivery_audits_ts ON delivery_audits (timestamp);
    `);

    if (existingVersion < CURRENT_SCHEMA_VERSION) {
      this.scrubLegacyPersistedBodies();
      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    }
  }

  private scrubLegacyPersistedBodies(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const updateSnap = this.db.prepare('UPDATE snapshots SET json = ? WHERE id = ?');
      for (const row of this.db.prepare('SELECT id, json FROM snapshots').all() as Array<{
        id: string;
        json: string;
      }>) {
        const parsed = JSON.parse(row.json) as Snapshot;
        if (parsed.visibleText) {
          parsed.visibleText = '';
          updateSnap.run(JSON.stringify(parsed), row.id);
        }
      }

      const updateEv = this.db.prepare('UPDATE evidences SET json = ? WHERE id = ?');
      for (const row of this.db.prepare('SELECT id, json FROM evidences').all() as Array<{
        id: string;
        json: string;
      }>) {
        const parsed = JSON.parse(row.json) as Evidence;
        const next: Evidence = {
          ...parsed,
          quote: '',
          locator: { exactText: '' },
        };
        updateEv.run(JSON.stringify(next), row.id);
      }

      const updateFact = this.db.prepare('UPDATE facts SET json = ? WHERE id = ?');
      for (const row of this.db.prepare('SELECT id, json FROM facts').all() as Array<{
        id: string;
        json: string;
      }>) {
        const parsed = JSON.parse(row.json) as Fact;
        if (parsed.fieldName.startsWith('research_') && parsed.value !== '') {
          parsed.value = '';
          updateFact.run(JSON.stringify(parsed), row.id);
        }
      }

      const updateArt = this.db.prepare('UPDATE artifacts SET json = ? WHERE id = ?');
      for (const row of this.db.prepare('SELECT id, json FROM artifacts').all() as Array<{
        id: string;
        json: string;
      }>) {
        const parsed = JSON.parse(row.json) as Artifact;
        const next: Artifact = {
          ...parsed,
          markdown: '',
          researchJson: undefined,
        };
        updateArt.run(JSON.stringify(next), row.id);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private hydrateFromDisk(): void {
    const taskRows = this.db.prepare('SELECT json FROM tasks').all() as Array<{ json: string }>;
    const auditRows = this.db
      .prepare('SELECT json FROM delivery_audits ORDER BY timestamp ASC')
      .all() as Array<{ json: string }>;
    for (const r of auditRows) {
      this.deliveryAudits.push(JSON.parse(r.json) as DeliveryAuditRecord);
    }
    const metricRow = this.db
      .prepare('SELECT json FROM funnel_metrics WHERE singleton_key = ?')
      .get('v01') as { json: string } | undefined;
    if (metricRow?.json) {
      this.funnelMetrics = JSON.parse(metricRow.json) as OnboardingFunnelMetrics;
    }
    for (const r of taskRows) {
      const task = JSON.parse(r.json) as Task;
      this.tasks.set(task.id, task);
    }

    const runRows = this.db
      .prepare('SELECT json FROM runs ORDER BY version ASC')
      .all() as Array<{ json: string }>;
    for (const r of runRows) {
      const run = JSON.parse(r.json) as Run;
      this.runs.set(run.id, run);
    }

    const stepRows = this.db
      .prepare('SELECT json FROM steps ORDER BY seq ASC')
      .all() as Array<{ json: string }>;
    for (const r of stepRows) {
      const step = JSON.parse(r.json) as Step;
      const list = this.steps.get(step.runId) ?? [];
      list.push(step);
      this.steps.set(step.runId, list);
    }

    const snapRows = this.db.prepare('SELECT json FROM snapshots').all() as Array<{ json: string }>;
    for (const r of snapRows) {
      const snap = JSON.parse(r.json) as Snapshot;
      this.snapshots.set(snap.id, snap);
    }

    const evRows = this.db.prepare('SELECT json FROM evidences').all() as Array<{ json: string }>;
    for (const r of evRows) {
      const ev = JSON.parse(r.json) as Evidence;
      this.evidences.set(ev.id, ev);
    }

    const factRows = this.db.prepare('SELECT json FROM facts').all() as Array<{ json: string }>;
    for (const r of factRows) {
      const fact = JSON.parse(r.json) as Fact;
      this.facts.set(fact.id, fact);
    }

    const artRows = this.db.prepare('SELECT json FROM artifacts').all() as Array<{ json: string }>;
    for (const r of artRows) {
      const art = JSON.parse(r.json) as Artifact;
      this.artifacts.set(art.id, art);
    }

    const eventRows = this.db
      .prepare('SELECT json FROM events ORDER BY run_id ASC, seq ASC')
      .all() as Array<{ json: string }>;
    for (const r of eventRows) {
      const ev = JSON.parse(r.json) as RuntimeEvent;
      const list = this.events.get(ev.runId) ?? [];
      list.push(ev);
      this.events.set(ev.runId, list);
    }

    const idemRows = this.db
      .prepare('SELECT idem_key, json FROM idempotency')
      .all() as Array<{ idem_key: string; json: string }>;
    for (const r of idemRows) {
      this.idempotency.set(r.idem_key, JSON.parse(r.json) as IdempotencyRecord);
    }
  }

  override saveTask(task: Task): void {
    super.saveTask(task);
    this.db
      .prepare('INSERT OR REPLACE INTO tasks (id, json) VALUES (?, ?)')
      .run(task.id, JSON.stringify(task));
  }

  override saveRun(run: Run): void {
    super.saveRun(run);
    this.db
      .prepare('INSERT OR REPLACE INTO runs (id, task_id, version, json) VALUES (?, ?, ?, ?)')
      .run(run.id, run.taskId, run.version, JSON.stringify(run));
  }

  override saveStep(step: Step): void {
    super.saveStep(step);
    const list = this.steps.get(step.runId) ?? [];
    const seq = list.findIndex((s) => s.id === step.id);
    this.db
      .prepare('INSERT OR REPLACE INTO steps (id, run_id, seq, json) VALUES (?, ?, ?, ?)')
      .run(step.id, step.runId, seq >= 0 ? seq : list.length, JSON.stringify(step));
  }

  override saveSnapshot(snapshot: Snapshot): void {
    // Keep full snapshot in memory for active-run extraction, but NEVER persist raw page body text to disk.
    super.saveSnapshot(snapshot);
    const diskRecord: Snapshot = {
      ...snapshot,
      visibleText: '',
    };
    this.db
      .prepare(
        'INSERT OR REPLACE INTO snapshots (id, task_id, source_id, expires_at, json) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        diskRecord.id,
        diskRecord.taskId,
        diskRecord.sourceId,
        diskRecord.expiresAt,
        JSON.stringify(diskRecord),
      );
  }

  override saveEvidence(evidence: Evidence): void {
    // Keep full evidence quote in memory for the live session, but NEVER persist raw webpage quotes to SQLite.
    super.saveEvidence(evidence);
    const diskRecord: Evidence = {
      ...evidence,
      quote: '',
      locator: { exactText: '' },
    };
    this.db
      .prepare('INSERT OR REPLACE INTO evidences (id, task_id, json) VALUES (?, ?, ?)')
      .run(diskRecord.id, diskRecord.taskId, JSON.stringify(diskRecord));
  }

  override saveFact(fact: Fact): void {
    // Keep full facts in memory; scrub free-form research prose from disk while keeping structured comparison fields.
    super.saveFact(fact);
    const diskRecord: Fact = fact.fieldName.startsWith('research_')
      ? { ...fact, value: '' }
      : fact;
    this.db
      .prepare('INSERT OR REPLACE INTO facts (id, task_id, json) VALUES (?, ?, ?)')
      .run(diskRecord.id, diskRecord.taskId, JSON.stringify(diskRecord));
  }

  override saveArtifact(artifact: Artifact): void {
    // Keep full rendered artifact in memory; NEVER persist raw markdown prose or research excerpts to SQLite.
    super.saveArtifact(artifact);
    const diskRecord: Artifact = {
      ...artifact,
      markdown: '',
      researchJson: undefined,
    };
    this.db
      .prepare('INSERT OR REPLACE INTO artifacts (id, task_id, run_id, json) VALUES (?, ?, ?, ?)')
      .run(diskRecord.id, diskRecord.taskId, diskRecord.runId, JSON.stringify(diskRecord));
  }

  override appendEvent(
    runId: string,
    type: RuntimeEvent['type'],
    payload: Record<string, unknown>,
  ): RuntimeEvent {
    const ev = super.appendEvent(runId, type, payload);
    // A synchronous event listener can delete the task while publishing this event.
    if (!this.events.has(runId)) return ev;
    this.db
      .prepare('INSERT OR REPLACE INTO events (run_id, seq, json) VALUES (?, ?, ?)')
      .run(ev.runId, ev.seq, JSON.stringify(ev));
    return ev;
  }

  saveIdempotency(key: string, record: IdempotencyRecord): void {
    this.idempotency.set(key, record);
    this.db
      .prepare('INSERT OR REPLACE INTO idempotency (idem_key, task_id, json) VALUES (?, ?, ?)')
      .run(key, record.taskId, JSON.stringify(record));
  }

  /**
   * Atomically commits step update and completion event in a single SQLite transaction.
   */
  commitStepWithEvent(
    step: Step,
    eventType: RuntimeEvent['type'],
    payload: Record<string, unknown>,
  ): RuntimeEvent {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.saveStep(step);
      const ev = this.appendEvent(step.runId, eventType, payload);
      this.db.exec('COMMIT');
      return ev;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Purges snapshots older than their 24h TTL while retaining structured facts & evidences.
   */
  purgeExpiredSnapshots(now = new Date()): number {
    const iso = now.toISOString();
    let removed = 0;
    for (const [id, snap] of [...this.snapshots.entries()]) {
      if (snap.expiresAt <= iso) {
        this.snapshots.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.db.prepare('DELETE FROM snapshots WHERE expires_at <= ?').run(iso);
    }
    return removed;
  }

  override deleteTaskData(taskId: string): void {
    const runIds = [...this.runs.values()]
      .filter((r) => r.taskId === taskId)
      .map((r) => r.id);

    super.deleteTaskData(taskId);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      this.db.prepare('DELETE FROM runs WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM snapshots WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM evidences WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM facts WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM artifacts WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM idempotency WHERE task_id = ?').run(taskId);
      const delSteps = this.db.prepare('DELETE FROM steps WHERE run_id = ?');
      const delEvents = this.db.prepare('DELETE FROM events WHERE run_id = ?');
      for (const runId of runIds) {
        delSteps.run(runId);
        delEvents.run(runId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  override saveDeliveryAudit(record: DeliveryAuditRecord): void {
    super.saveDeliveryAudit(record);
    this.db
      .prepare('INSERT OR REPLACE INTO delivery_audits (id, timestamp, json) VALUES (?, ?, ?)')
      .run(record.id, record.timestamp, JSON.stringify(record));
  }

  override clearDeliveryAudits(): void {
    super.clearDeliveryAudits();
    this.db.exec('DELETE FROM delivery_audits; DELETE FROM funnel_metrics;');
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
    } catch {
      // Ignore vacuum lock errors if inside nested readers
    }
  }

  override saveFunnelMetrics(metrics: OnboardingFunnelMetrics): void {
    super.saveFunnelMetrics(metrics);
    this.db
      .prepare('INSERT OR REPLACE INTO funnel_metrics (singleton_key, json) VALUES (?, ?)')
      .run('v01', JSON.stringify(metrics));
  }

  close(): void {
    this.db.close();
  }
}

import type { Database } from 'bun:sqlite'
import { nowIso } from '@worktree/shared'

const MIGRATIONS = [
  {
    id: '001_init.sql',
    sql: `CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  repo_root TEXT NOT NULL,
  current_branch TEXT,
  active_task_id TEXT,
  open_task_ids TEXT NOT NULL,
  checkpoint_event_id TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  repo_root TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  mode TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  budget_json TEXT NOT NULL,
  active_packet_id TEXT,
  worktree_path TEXT,
  final_artifact_ids TEXT NOT NULL,
  plan_json TEXT,
  report_json TEXT,
  current_step TEXT,
  pending_action_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_packets (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  parent_packet_id TEXT,
  role TEXT NOT NULL,
  goal TEXT NOT NULL,
  file_scope_json TEXT NOT NULL,
  constraints_json TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  assigned_model_json TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  confidence REAL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_results (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  packet_id TEXT NOT NULL,
  profile TEXT NOT NULL,
  status TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  failure_summary TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS escalation_records (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  packet_id TEXT NOT NULL,
  from_role TEXT NOT NULL,
  to_role TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  trigger_snapshot_json TEXT NOT NULL,
  additional_budget_cents INTEGER NOT NULL,
  approved_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  packet_id TEXT,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_memories (
  id TEXT PRIMARY KEY,
  repo_root TEXT NOT NULL,
  kind TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cost_ledger (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  estimated_cost_cents INTEGER NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_task_packets_task_id ON task_packets(task_id);
CREATE INDEX IF NOT EXISTS idx_events_task_id ON events(task_id);
CREATE INDEX IF NOT EXISTS idx_cost_ledger_task_id ON cost_ledger(task_id);`,
  },
  {
    id: '002_runtime_hardening.sql',
    sql: `ALTER TABLE tasks ADD COLUMN cancellation_requested_at TEXT;
ALTER TABLE tasks ADD COLUMN lease_owner TEXT;
ALTER TABLE tasks ADD COLUMN lease_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_tasks_lease_expires_at ON tasks(lease_expires_at);`,
  },
] as const

export async function runMigrations(db: Database) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);'
  )

  const applied = new Set(
    db
      .query<{ id: string }, []>('SELECT id FROM schema_migrations ORDER BY id')
      .all()
      .map((row) => row.id)
  )

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) {
      continue
    }

    db.exec('BEGIN')

    try {
      db.exec(migration.sql)
      db.query('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        migration.id,
        nowIso()
      )
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

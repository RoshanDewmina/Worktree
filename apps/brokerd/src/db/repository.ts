import type { Database } from 'bun:sqlite'
import type {
  Artifact,
  CostLedgerEntry,
  EscalationRecord,
  SessionState,
  Task,
  TaskEvent,
  TaskPacket,
  VerificationResult,
} from '@worktree/contracts'
import { createId, nowIso, safeJsonParse, serializeJson } from '@worktree/shared'

function mapTask(row: Record<string, string | null>): Task {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    repoRoot: String(row.repo_root),
    prompt: String(row.prompt),
    status: row.status as Task['status'],
    mode: row.mode as Task['mode'],
    policyId: String(row.policy_id),
    budget: safeJsonParse(String(row.budget_json), {
      currency: 'USD',
      capCents: 0,
      reservedCents: 0,
      spentCents: 0,
      estimatedRemainingCents: 0,
      byProvider: {},
      byModel: {},
      hardStop: false,
    }),
    activePacketId: row.active_packet_id ? String(row.active_packet_id) : undefined,
    worktreePath: row.worktree_path ? String(row.worktree_path) : undefined,
    finalArtifactIds: safeJsonParse(String(row.final_artifact_ids), []),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    currentStep: row.current_step ? String(row.current_step) : undefined,
    plan: row.plan_json ? safeJsonParse(String(row.plan_json), undefined) : undefined,
    report: row.report_json ? safeJsonParse(String(row.report_json), undefined) : undefined,
    pendingAction: row.pending_action_json
      ? safeJsonParse(String(row.pending_action_json), undefined)
      : undefined,
    cancellationRequestedAt: row.cancellation_requested_at
      ? String(row.cancellation_requested_at)
      : undefined,
    leaseOwner: row.lease_owner ? String(row.lease_owner) : undefined,
    leaseExpiresAt: row.lease_expires_at ? String(row.lease_expires_at) : undefined,
  }
}

function mapPacket(row: Record<string, string | number | null>): TaskPacket {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    parentPacketId: row.parent_packet_id ? String(row.parent_packet_id) : undefined,
    role: row.role as TaskPacket['role'],
    goal: String(row.goal),
    fileScope: safeJsonParse(String(row.file_scope_json), {
      include: [],
      exclude: [],
      maxFiles: 0,
    }),
    constraints: safeJsonParse(String(row.constraints_json), []),
    inputs: safeJsonParse(String(row.inputs_json), []),
    assignedModel: safeJsonParse(String(row.assigned_model_json), {
      provider: 'mock',
      model: 'scripted-v1',
    }),
    attempt: Number(row.attempt),
    confidence: row.confidence == null ? undefined : Number(row.confidence),
    status: row.status as TaskPacket['status'],
  }
}

export class BrokerRepository {
  constructor(private readonly db: Database) {}

  getSession(repoRoot: string) {
    const row = this.db
      .query<Record<string, string | null>, [string]>(
        'SELECT * FROM sessions WHERE repo_root = ? LIMIT 1'
      )
      .get(repoRoot)

    if (!row) {
      return null
    }

    return {
      id: String(row.id),
      repoRoot: String(row.repo_root),
      currentBranch: row.current_branch ? String(row.current_branch) : undefined,
      activeTaskId: row.active_task_id ? String(row.active_task_id) : undefined,
      openTaskIds: safeJsonParse(String(row.open_task_ids), []),
      checkpointEventId: row.checkpoint_event_id ? String(row.checkpoint_event_id) : undefined,
      lastSeenAt: String(row.last_seen_at),
    } satisfies SessionState
  }

  saveSession(session: SessionState) {
    this.db
      .query(
        `INSERT OR REPLACE INTO sessions
        (id, repo_root, current_branch, active_task_id, open_task_ids, checkpoint_event_id, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        session.id,
        session.repoRoot,
        session.currentBranch ?? null,
        session.activeTaskId ?? null,
        serializeJson(session.openTaskIds),
        session.checkpointEventId ?? null,
        session.lastSeenAt
      )
  }

  createTask(task: Task) {
    this.db
      .query(
        `INSERT INTO tasks
        (id, session_id, repo_root, prompt, status, mode, policy_id, budget_json, active_packet_id,
         worktree_path, final_artifact_ids, plan_json, report_json, current_step, pending_action_json,
         cancellation_requested_at, lease_owner, lease_expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        task.sessionId,
        task.repoRoot,
        task.prompt,
        task.status,
        task.mode,
        task.policyId,
        serializeJson(task.budget),
        task.activePacketId ?? null,
        task.worktreePath ?? null,
        serializeJson(task.finalArtifactIds),
        task.plan ? serializeJson(task.plan) : null,
        task.report ? serializeJson(task.report) : null,
        task.currentStep ?? null,
        task.pendingAction ? serializeJson(task.pendingAction) : null,
        task.cancellationRequestedAt ?? null,
        task.leaseOwner ?? null,
        task.leaseExpiresAt ?? null,
        task.createdAt,
        task.updatedAt
      )
  }

  saveTask(task: Task) {
    task.updatedAt = nowIso()
    this.db
      .query(
        `UPDATE tasks
        SET session_id = ?, repo_root = ?, prompt = ?, status = ?, mode = ?, policy_id = ?,
            budget_json = ?, active_packet_id = ?, worktree_path = ?, final_artifact_ids = ?,
            plan_json = ?, report_json = ?, current_step = ?, pending_action_json = ?,
            cancellation_requested_at = ?, lease_owner = ?, lease_expires_at = ?, updated_at = ?
        WHERE id = ?`
      )
      .run(
        task.sessionId,
        task.repoRoot,
        task.prompt,
        task.status,
        task.mode,
        task.policyId,
        serializeJson(task.budget),
        task.activePacketId ?? null,
        task.worktreePath ?? null,
        serializeJson(task.finalArtifactIds),
        task.plan ? serializeJson(task.plan) : null,
        task.report ? serializeJson(task.report) : null,
        task.currentStep ?? null,
        task.pendingAction ? serializeJson(task.pendingAction) : null,
        task.cancellationRequestedAt ?? null,
        task.leaseOwner ?? null,
        task.leaseExpiresAt ?? null,
        task.updatedAt,
        task.id
      )
  }

  getTask(taskId: string) {
    const row = this.db
      .query<Record<string, string | null>, [string]>('SELECT * FROM tasks WHERE id = ?')
      .get(taskId)
    return row ? mapTask(row) : null
  }

  listTasks(limit = 50) {
    return this.db
      .query<Record<string, string | null>, [number]>(
        'SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?'
      )
      .all(limit)
      .map(mapTask)
  }

  listRecoverableTasks() {
    return this.db
      .query<Record<string, string | null>, [string]>(
        `SELECT * FROM tasks
         WHERE status IN ('queued', 'scanning', 'planning', 'editing', 'verifying', 'escalated')
           AND cancellation_requested_at IS NULL
           AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ?)`
      )
      .all(nowIso())
      .map(mapTask)
  }

  tryAcquireTaskLease(taskId: string, owner: string, leaseExpiresAt: string) {
    const result = this.db
      .query(
        `UPDATE tasks
         SET lease_owner = ?, lease_expires_at = ?
         WHERE id = ?
           AND status IN ('queued', 'scanning', 'planning', 'editing', 'verifying', 'escalated', 'paused')
           AND cancellation_requested_at IS NULL
           AND (
             lease_owner IS NULL OR
             lease_owner = ? OR
             lease_expires_at IS NULL OR
             lease_expires_at < ?
           )`
      )
      .run(owner, leaseExpiresAt, taskId, owner, nowIso())

    return result.changes > 0
  }

  renewTaskLease(taskId: string, owner: string, leaseExpiresAt: string) {
    const result = this.db
      .query(
        `UPDATE tasks
         SET lease_expires_at = ?
         WHERE id = ? AND lease_owner = ?`
      )
      .run(leaseExpiresAt, taskId, owner)

    return result.changes > 0
  }

  releaseTaskLease(taskId: string, owner: string) {
    this.db
      .query(
        `UPDATE tasks
         SET lease_owner = NULL, lease_expires_at = NULL
         WHERE id = ? AND lease_owner = ?`
      )
      .run(taskId, owner)
  }

  requestTaskCancellation(taskId: string) {
    const requestedAt = nowIso()
    this.db
      .query(
        `UPDATE tasks
         SET cancellation_requested_at = ?
         WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`
      )
      .run(requestedAt, taskId)

    return this.getTask(taskId)
  }

  savePacket(packet: TaskPacket) {
    const timestamp = nowIso()
    this.db
      .query(
        `INSERT OR REPLACE INTO task_packets
        (id, task_id, parent_packet_id, role, goal, file_scope_json, constraints_json, inputs_json,
         assigned_model_json, attempt, confidence, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM task_packets WHERE id = ?), ?), ?)`
      )
      .run(
        packet.id,
        packet.taskId,
        packet.parentPacketId ?? null,
        packet.role,
        packet.goal,
        serializeJson(packet.fileScope),
        serializeJson(packet.constraints),
        serializeJson(packet.inputs),
        serializeJson(packet.assignedModel),
        packet.attempt,
        packet.confidence ?? null,
        packet.status,
        packet.id,
        timestamp,
        timestamp
      )
  }

  listPackets(taskId: string) {
    return this.db
      .query<Record<string, string | number | null>, [string]>(
        'SELECT * FROM task_packets WHERE task_id = ? ORDER BY created_at ASC'
      )
      .all(taskId)
      .map(mapPacket)
  }

  addVerificationResult(result: VerificationResult) {
    this.db
      .query(
        `INSERT OR REPLACE INTO verification_results
        (id, task_id, packet_id, profile, status, checks_json, failure_summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        result.id,
        result.taskId,
        result.packetId,
        result.profile,
        result.status,
        serializeJson(result.checks),
        result.failureSummary ?? null,
        result.createdAt
      )
  }

  listVerificationResults(taskId: string) {
    return this.db
      .query<Record<string, string | null>, [string]>(
        'SELECT * FROM verification_results WHERE task_id = ? ORDER BY created_at ASC'
      )
      .all(taskId)
      .map(
        (row) =>
          ({
            id: String(row.id),
            taskId: String(row.task_id),
            packetId: String(row.packet_id),
            profile: String(row.profile),
            status: row.status as VerificationResult['status'],
            checks: safeJsonParse(String(row.checks_json), []),
            failureSummary: row.failure_summary ? String(row.failure_summary) : undefined,
            createdAt: String(row.created_at),
          }) satisfies VerificationResult
      )
  }

  addEscalation(record: EscalationRecord) {
    this.db
      .query(
        `INSERT OR REPLACE INTO escalation_records
        (id, task_id, packet_id, from_role, to_role, reason_code, trigger_snapshot_json,
         additional_budget_cents, approved_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.taskId,
        record.packetId,
        record.fromRole,
        record.toRole,
        record.reasonCode,
        serializeJson(record.triggerSnapshot),
        record.additionalBudgetCents,
        record.approvedBy,
        record.createdAt
      )
  }

  listEscalations(taskId: string) {
    return this.db
      .query<Record<string, string | number>, [string]>(
        'SELECT * FROM escalation_records WHERE task_id = ? ORDER BY created_at ASC'
      )
      .all(taskId)
      .map(
        (row) =>
          ({
            id: String(row.id),
            taskId: String(row.task_id),
            packetId: String(row.packet_id),
            fromRole: row.from_role as EscalationRecord['fromRole'],
            toRole: row.to_role as EscalationRecord['toRole'],
            reasonCode: String(row.reason_code),
            triggerSnapshot: safeJsonParse(String(row.trigger_snapshot_json), {}),
            additionalBudgetCents: Number(row.additional_budget_cents),
            approvedBy: row.approved_by as EscalationRecord['approvedBy'],
            createdAt: String(row.created_at),
          }) satisfies EscalationRecord
      )
  }

  addArtifact(artifact: Artifact) {
    this.db
      .query(
        `INSERT OR REPLACE INTO artifacts
        (id, task_id, packet_id, kind, path, sha256, mime_type, size_bytes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        artifact.id,
        artifact.taskId,
        artifact.packetId ?? null,
        artifact.kind,
        artifact.path,
        artifact.sha256,
        artifact.mimeType,
        artifact.sizeBytes,
        artifact.createdAt
      )
  }

  listArtifacts(taskId: string) {
    return this.db
      .query<Record<string, string | number | null>, [string]>(
        'SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at ASC'
      )
      .all(taskId)
      .map(
        (row) =>
          ({
            id: String(row.id),
            taskId: String(row.task_id),
            packetId: row.packet_id ? String(row.packet_id) : undefined,
            kind: row.kind as Artifact['kind'],
            path: String(row.path),
            sha256: String(row.sha256),
            mimeType: String(row.mime_type),
            sizeBytes: Number(row.size_bytes),
            createdAt: String(row.created_at),
          }) satisfies Artifact
      )
  }

  addCostEntry(entry: CostLedgerEntry) {
    this.db
      .query(
        `INSERT OR REPLACE INTO cost_ledger
        (id, task_id, stage, provider, model, input_tokens, output_tokens, estimated_cost_cents,
         metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.taskId,
        entry.stage,
        entry.provider,
        entry.model,
        entry.inputTokens,
        entry.outputTokens,
        entry.estimatedCostCents,
        entry.metadata ? serializeJson(entry.metadata) : null,
        entry.createdAt
      )
  }

  listCostLedger(taskId: string) {
    return this.db
      .query<Record<string, string | number | null>, [string]>(
        'SELECT * FROM cost_ledger WHERE task_id = ? ORDER BY created_at ASC'
      )
      .all(taskId)
      .map(
        (row) =>
          ({
            id: String(row.id),
            taskId: String(row.task_id),
            stage: row.stage as CostLedgerEntry['stage'],
            provider: String(row.provider),
            model: String(row.model),
            inputTokens: Number(row.input_tokens),
            outputTokens: Number(row.output_tokens),
            estimatedCostCents: Number(row.estimated_cost_cents),
            metadata: row.metadata_json
              ? safeJsonParse(String(row.metadata_json), undefined)
              : undefined,
            createdAt: String(row.created_at),
          }) satisfies CostLedgerEntry
      )
  }

  addEvent(taskId: string, type: string, payload: Record<string, unknown>) {
    this.db
      .query('INSERT INTO events (task_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)')
      .run(taskId, type, serializeJson(payload), nowIso())

    const row = this.db
      .query<Record<string, string | number>, []>(
        'SELECT * FROM events WHERE id = last_insert_rowid() LIMIT 1'
      )
      .get()

    return {
      id: Number(row?.id ?? 0),
      taskId,
      type,
      payload,
      createdAt: String(row?.created_at ?? nowIso()),
    } satisfies TaskEvent
  }

  listEvents(taskId: string) {
    return this.db
      .query<Record<string, string | number>, [string]>(
        'SELECT * FROM events WHERE task_id = ? ORDER BY id ASC'
      )
      .all(taskId)
      .map(
        (row) =>
          ({
            id: Number(row.id),
            taskId: String(row.task_id),
            type: String(row.type),
            payload: safeJsonParse(String(row.payload_json), {}),
            createdAt: String(row.created_at),
          }) satisfies TaskEvent
      )
  }

  upsertRepoMemory(repoRoot: string, kind: string, key: string, value: unknown) {
    const existing = this.db
      .query<Record<string, string>, [string, string, string]>(
        'SELECT id FROM repo_memories WHERE repo_root = ? AND kind = ? AND memory_key = ? LIMIT 1'
      )
      .get(repoRoot, kind, key)

    const id = existing?.id ?? createId('mem')
    this.db
      .query(
        `INSERT OR REPLACE INTO repo_memories
        (id, repo_root, kind, memory_key, value_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM repo_memories WHERE id = ?), ?), ?)`
      )
      .run(id, repoRoot, kind, key, serializeJson(value), id, nowIso(), nowIso())
  }
}

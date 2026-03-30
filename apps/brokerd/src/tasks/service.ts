import type {
  Artifact,
  CreateTaskRequest,
  EscalationRecord,
  Policy,
  RepoScanSummary,
  SessionState,
  Task,
  TaskDetailResponse,
  TaskPacket,
} from '@worktree/contracts'
import type { BrokerConfig } from '@worktree/shared'
import {
  createId,
  fileExists,
  formatUsd,
  loadYamlFile,
  makeBudgetState,
  matchesAnyGlob,
  mergePolicy,
  nowIso,
  releaseBudget,
  reserveBudget,
  resolveProjectConfigPath,
  updateBudget,
  validatePolicy,
} from '@worktree/shared'
import type { ArtifactStore } from '../artifacts/store'
import type { BrokerRepository } from '../db/repository'
import type { ProviderRegistry } from '../providers'
import { scanRepository } from '../repo/scan'
import {
  applyFileEdits,
  applyUnifiedDiff,
  createTaskWorktree,
  createWorktreeSnapshot,
  readWorktreeDiff,
  readWorktreeStatus,
  restoreWorktreeSnapshot,
} from '../repo/worktree'
import type { RealtimeHub } from '../server/realtime'
import { runVerification } from '../verify/run'
import { normalizePlanPackets } from './planning'

function patchTouchedFiles(patch: string) {
  return patch
    .split('\n')
    .filter((line) => line.startsWith('+++ '))
    .map((line) => line.replace('+++ ', '').replace(/^b\//, '').trim())
    .filter((line) => line !== '/dev/null')
}

function withinScope(files: string[], packet: TaskPacket) {
  if (files.length > packet.fileScope.maxFiles) {
    return false
  }

  for (const file of files) {
    if (packet.fileScope.exclude.length > 0 && matchesAnyGlob(file, packet.fileScope.exclude)) {
      return false
    }

    if (packet.fileScope.include.length > 0 && !matchesAnyGlob(file, packet.fileScope.include)) {
      return false
    }
  }

  return true
}

function buildTaskSummary(task: Task) {
  return `Task ${task.id} ended with status ${task.status}. Spend ${formatUsd(task.budget.spentCents)} of ${formatUsd(task.budget.capCents)}.`
}

function confidenceRule(policy: Policy, reasonCode: string) {
  return policy.escalation.find((candidate) => candidate.when === reasonCode)
}

function collectTouchedFiles(result: {
  touchedFiles: string[]
  fileEdits: Array<{ path: string }>
  patch: string
}) {
  if (result.touchedFiles.length > 0) {
    return result.touchedFiles
  }

  if (result.fileEdits.length > 0) {
    return result.fileEdits.map((edit) => edit.path)
  }

  return patchTouchedFiles(result.patch)
}

export class TaskService {
  private readonly workerId = createId('worker')

  constructor(
    private readonly repoRoot: string,
    private readonly config: BrokerConfig,
    private readonly repository: BrokerRepository,
    private readonly artifacts: ArtifactStore,
    private readonly providers: ProviderRegistry,
    private readonly realtime: RealtimeHub
  ) {}

  getRepoRoot() {
    return this.repoRoot
  }

  private emit(taskId: string, type: string, payload: Record<string, unknown>) {
    const event = this.repository.addEvent(taskId, type, payload)
    this.realtime.publish(event)
    return event
  }

  private async loadPolicy(): Promise<Policy> {
    const base = await loadYamlFile<Policy>(
      resolveProjectConfigPath(this.repoRoot, 'policies/default.yaml')
    )
    const overridePath = resolveProjectConfigPath(this.repoRoot, 'policies/repo-overrides.yaml')

    if (!(await fileExists(overridePath))) {
      return validatePolicy(base)
    }

    const overrideDocument = await loadYamlFile<Record<string, unknown>>(overridePath)
    const rootOverride = Object.fromEntries(
      Object.entries(overrideDocument).filter(([key]) => key !== 'inherits' && key !== 'overrides')
    ) as Partial<Policy>

    return validatePolicy(mergePolicy(base, rootOverride))
  }

  private remainingBudget(task: Task) {
    return Math.max(0, task.budget.capCents - task.budget.spentCents - task.budget.reservedCents)
  }

  private nextLeaseExpiry() {
    return new Date(Date.now() + this.config.runtime.taskLeaseTtlMs).toISOString()
  }

  private renewLease(task: Task) {
    task.leaseOwner = this.workerId
    task.leaseExpiresAt = this.nextLeaseExpiry()
    this.repository.renewTaskLease(task.id, this.workerId, task.leaseExpiresAt)
  }

  private async applyCostEntry(
    task: Task,
    input: {
      provider: string
      model: string
      estimatedCostCents: number
      id: string
      taskId: string
      stage: 'planner' | 'editor' | 'reviewer' | 'system'
      inputTokens: number
      outputTokens: number
      createdAt: string
      metadata?: Record<string, unknown>
    },
    maxSpendCents?: number
  ) {
    updateBudget(task.budget, input.provider, input.model, input.estimatedCostCents)
    this.repository.addCostEntry(input)
    this.repository.saveTask(task)

    if (typeof maxSpendCents === 'number' && input.estimatedCostCents > maxSpendCents) {
      await this.failTask(
        task,
        `Budget guardrail hit. ${input.stage} spend ${formatUsd(input.estimatedCostCents)} exceeded the configured cap of ${formatUsd(maxSpendCents)}.`,
        'budget_role_cap_exceeded'
      )
      return 'failed' as const
    }

    if (task.budget.spentCents > task.budget.capCents) {
      await this.failTask(
        task,
        `Budget exhausted. Task spent ${formatUsd(task.budget.spentCents)} against a cap of ${formatUsd(task.budget.capCents)}.`,
        'budget_exhausted'
      )
      return 'failed' as const
    }

    return 'ok' as const
  }

  private async failTask(
    task: Task,
    summary: string,
    reasonCode: string,
    payload?: Record<string, unknown>
  ) {
    task.status = 'failed'
    task.currentStep = 'failed'
    task.pendingAction = undefined
    task.activePacketId = undefined
    task.leaseOwner = this.workerId
    task.leaseExpiresAt = this.nextLeaseExpiry()
    this.repository.saveTask(task)
    await this.finalizeTask(task, summary)
    this.emit(task.id, 'task.failed', {
      reason: reasonCode,
      ...(payload ?? {}),
    })
  }

  private async cancelTaskNow(task: Task, reason: string) {
    task.status = 'cancelled'
    task.currentStep = 'cancelled'
    task.pendingAction = undefined
    task.activePacketId = undefined
    this.repository.saveTask(task)
    await this.finalizeTask(task, reason)
    this.emit(task.id, 'task.cancelled', { reason })
    return task
  }

  private async abortIfCancellationRequested(taskId: string) {
    const latest = this.repository.getTask(taskId)
    if (!latest?.cancellationRequestedAt) {
      return null
    }

    return this.cancelTaskNow(latest, 'Task cancelled by operator.')
  }

  private getOrCreateSession(): SessionState {
    const existing = this.repository.getSession(this.repoRoot)
    if (existing) {
      return existing
    }

    const session: SessionState = {
      id: createId('session'),
      repoRoot: this.repoRoot,
      openTaskIds: [],
      lastSeenAt: nowIso(),
    }
    this.repository.saveSession(session)
    return session
  }

  async createTask(request: CreateTaskRequest) {
    const session = this.getOrCreateSession()
    const task: Task = {
      id: createId('task'),
      sessionId: session.id,
      repoRoot: this.repoRoot,
      prompt: request.prompt,
      status: 'queued',
      mode: request.mode ?? 'worktree',
      policyId: 'default',
      budget: makeBudgetState(Math.round(request.budgetUsd * 100)),
      finalArtifactIds: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
      currentStep: 'queued',
    }

    this.repository.createTask(task)
    session.activeTaskId = task.id
    session.openTaskIds = [task.id, ...session.openTaskIds.filter((id) => id !== task.id)]
    session.lastSeenAt = nowIso()
    this.repository.saveSession(session)
    this.emit(task.id, 'task.created', {
      prompt: task.prompt,
      mode: task.mode,
      budgetCents: task.budget.capCents,
    })

    return task
  }

  listTasks() {
    return this.repository.listTasks()
  }

  async getTaskDetail(taskId: string): Promise<TaskDetailResponse | null> {
    const task = this.repository.getTask(taskId)
    if (!task) {
      return null
    }

    return {
      task,
      packets: this.repository.listPackets(taskId),
      verificationResults: this.repository.listVerificationResults(taskId),
      escalationRecords: this.repository.listEscalations(taskId),
      artifacts: this.repository.listArtifacts(taskId),
      costLedger: this.repository.listCostLedger(taskId),
      events: this.repository.listEvents(taskId),
    }
  }

  async readArtifactText(taskId: string, artifactId: string) {
    const artifact = this.repository
      .listArtifacts(taskId)
      .find((candidate) => candidate.id === artifactId)

    if (!artifact) {
      return null
    }

    const file = Bun.file(artifact.path)
    if (!(await file.exists())) {
      throw new Error(`Artifact file missing: ${artifact.path}`)
    }

    const text = await file.text()
    const maxBytes = this.config.runtime.maxArtifactPreviewBytes
    return {
      artifact,
      text: text.length > maxBytes ? `${text.slice(0, maxBytes)}\n[artifact truncated]` : text,
    }
  }

  async resumeTask(taskId: string) {
    const task = this.repository.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status === 'paused') {
      task.status = task.pendingAction?.kind === 'review-approval' ? 'escalated' : 'queued'
      task.currentStep = 'resume'
      this.repository.saveTask(task)
      this.emit(task.id, 'task.resumed', {
        pendingAction: task.pendingAction?.kind ?? null,
      })
    }

    return task
  }

  async approveTask(taskId: string) {
    const task = this.repository.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status !== 'paused' || task.pendingAction?.kind !== 'review-approval') {
      throw new Error(`Task ${taskId} is not awaiting review approval`)
    }

    return this.resumeTask(taskId)
  }

  async rejectTask(taskId: string, reason?: string) {
    const task = this.repository.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (task.status !== 'paused' || task.pendingAction?.kind !== 'review-approval') {
      throw new Error(`Task ${taskId} is not awaiting review approval`)
    }

    return this.cancelTaskNow(task, reason?.trim() || 'Reviewer escalation rejected by operator.')
  }

  async cancelTask(taskId: string) {
    const task = this.repository.getTask(taskId)
    if (!task) {
      throw new Error(`Task ${taskId} not found`)
    }

    if (['completed', 'failed', 'cancelled'].includes(task.status)) {
      return task
    }

    if (task.status === 'paused' || task.status === 'queued') {
      return this.cancelTaskNow(task, 'Task cancelled by operator.')
    }

    const requested = this.repository.requestTaskCancellation(taskId)
    if (!requested) {
      throw new Error(`Task ${taskId} could not be cancelled`)
    }

    this.emit(taskId, 'task.cancellation_requested', {})
    return requested
  }

  async handleUnexpectedTaskError(taskId: string, error: unknown) {
    const task = this.repository.getTask(taskId)
    if (!task || ['completed', 'failed', 'cancelled'].includes(task.status)) {
      return
    }

    await this.failTask(
      task,
      error instanceof Error ? error.message : 'Unexpected task failure',
      'unexpected_task_failure'
    )
  }

  recoverTasks() {
    return this.repository.listRecoverableTasks()
  }

  private async ensureRepoSummary(taskId: string) {
    const summary = await scanRepository(this.repoRoot)
    this.repository.upsertRepoMemory(this.repoRoot, 'repo-summary', 'default', summary)
    this.emit(taskId, 'repo.scanned', summary as unknown as Record<string, unknown>)
    return summary
  }

  private assignPackets(task: Task, policy: Policy) {
    const packets = task.plan?.packets?.length ? task.plan.packets : []
    const nextPackets = packets.map(
      (packet): TaskPacket => ({
        id: createId('packet'),
        taskId: task.id,
        role: 'editor',
        goal: packet.goal,
        fileScope: packet.fileScope,
        constraints: packet.constraints,
        inputs: packet.inputs,
        assignedModel: {
          provider: policy.editor.provider,
          model: policy.editor.model,
        },
        attempt: 0,
        status: 'ready',
      })
    )

    if (nextPackets.length === 0) {
      nextPackets.push({
        id: createId('packet'),
        taskId: task.id,
        role: 'editor',
        goal: task.prompt,
        fileScope: {
          include: [],
          exclude: ['.worktree/state/**', '.broker/state/**', 'node_modules/**', '.git/**'],
          maxFiles: 8,
        },
        constraints: ['Keep the change set narrow.'],
        inputs: ['repo-summary', 'policy'],
        assignedModel: {
          provider: policy.editor.provider,
          model: policy.editor.model,
        },
        attempt: 0,
        status: 'ready',
      })
    }

    for (const packet of nextPackets) {
      this.repository.savePacket(packet)
    }

    return nextPackets
  }

  private async planTask(task: Task, policy: Policy, repoSummary: RepoScanSummary) {
    task.status = 'planning'
    task.currentStep = 'planning'
    this.repository.saveTask(task)
    this.emit(task.id, 'task.status', { status: task.status })

    const { result, costEntry } = await this.providers.plan({
      task,
      policy,
      repo: repoSummary,
    })

    const normalizedPackets = normalizePlanPackets(this.repoRoot, result.plan.packets, repoSummary)
    task.plan = {
      ...result.plan,
      packets: normalizedPackets,
    }
    const costStatus = await this.applyCostEntry(task, costEntry, policy.planner.maxSpendCents)
    if (costStatus === 'failed') {
      return []
    }

    if (normalizedPackets.length !== result.plan.packets.length) {
      this.emit(task.id, 'plan.normalized', {
        originalPacketCount: result.plan.packets.length,
        packetCount: normalizedPackets.length,
      })
    }

    const artifact = await this.artifacts.writeJsonArtifact({
      taskId: task.id,
      kind: 'plan',
      fileName: 'plan.json',
      payload: task.plan,
    })

    this.repository.addArtifact(artifact)
    task.finalArtifactIds.push(artifact.id)
    this.repository.saveTask(task)
    this.emit(task.id, 'plan.created', {
      summary: task.plan.summary,
      packetCount: task.plan.packets.length,
    })

    return this.assignPackets(task, policy)
  }

  private async finalizeTask(task: Task, summary: string, extraArtifacts: Artifact[] = []) {
    if (task.worktreePath) {
      try {
        const diff = await readWorktreeDiff(task.worktreePath, this.repoRoot)
        const diffArtifact = await this.artifacts.writeArtifact({
          taskId: task.id,
          kind: 'diff',
          fileName: 'patch.diff',
          mimeType: 'text/x-diff',
          content: diff,
        })
        this.repository.addArtifact(diffArtifact)
        extraArtifacts.push(diffArtifact)
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Unable to generate final diff'
        const logArtifact = await this.artifacts.writeArtifact({
          taskId: task.id,
          kind: 'log',
          fileName: 'finalize.log',
          mimeType: 'text/plain',
          content: detail,
        })
        this.repository.addArtifact(logArtifact)
        extraArtifacts.push(logArtifact)
        summary = `${summary}\n\nDiff generation warning: ${detail}`
      }
    }

    const verificationResults = this.repository.listVerificationResults(task.id)
    const escalations = this.repository.listEscalations(task.id)

    const summaryArtifact = await this.artifacts.writeArtifact({
      taskId: task.id,
      kind: 'summary',
      fileName: 'summary.md',
      mimeType: 'text/markdown',
      content: `# Task Summary\n\n${summary}\n`,
    })

    this.repository.addArtifact(summaryArtifact)
    task.finalArtifactIds.push(summaryArtifact.id, ...extraArtifacts.map((artifact) => artifact.id))
    task.report = {
      summary,
      planOverview: task.plan?.summary,
      finalDiffPath: extraArtifacts.find((artifact) => artifact.kind === 'diff')?.path,
      verificationResultIds: verificationResults.map((item) => item.id),
      escalationRecordIds: escalations.map((item) => item.id),
      artifactIds: task.finalArtifactIds,
    }
    this.repository.saveTask(task)
  }

  private async handleEscalation(input: {
    task: Task
    packet: TaskPacket
    policy: Policy
    repoSummary: RepoScanSummary
    reasonCode: string
    failureContext: string
  }) {
    const rule =
      input.policy.escalation.find((candidate) => candidate.when === input.reasonCode) ??
      input.policy.escalation.find((candidate) => candidate.when === 'retries_exhausted')

    const reserveCents = rule?.reserveCents ?? 0
    if (reserveCents > 0) {
      if (this.remainingBudget(input.task) < reserveCents) {
        await this.failTask(
          input.task,
          `Escalation blocked because only ${formatUsd(this.remainingBudget(input.task))} remained but ${formatUsd(reserveCents)} was required.`,
          'budget_exhausted'
        )
        return 'failed' as const
      }
      reserveBudget(input.task.budget, reserveCents)
      this.repository.saveTask(input.task)
    }

    const record: EscalationRecord = {
      id: createId('esc'),
      taskId: input.task.id,
      packetId: input.packet.id,
      fromRole: 'editor',
      toRole: 'reviewer',
      reasonCode: input.reasonCode,
      triggerSnapshot: {
        failureContext: input.failureContext,
        attempt: input.packet.attempt,
      },
      additionalBudgetCents: reserveCents,
      approvedBy: input.policy.reviewer.approvalMode === 'manual' ? 'user' : 'policy',
      createdAt: nowIso(),
    }

    this.repository.addEscalation(record)
    this.emit(input.task.id, 'task.escalated', {
      reasonCode: record.reasonCode,
      packetId: input.packet.id,
      reserveCents,
    })

    if (input.policy.reviewer.approvalMode === 'manual') {
      input.task.status = 'paused'
      input.task.currentStep = 'awaiting-review-approval'
      input.task.pendingAction = {
        kind: 'review-approval',
        packetId: input.packet.id,
        reason: input.reasonCode,
        payload: {
          failureContext: input.failureContext,
          reserveCents,
        },
      }
      this.repository.saveTask(input.task)
      this.emit(input.task.id, 'task.paused', {
        reason: input.reasonCode,
      })
      return 'paused' as const
    }

    return this.runReviewer(
      input.task,
      input.packet,
      input.policy,
      input.repoSummary,
      input.failureContext,
      reserveCents
    )
  }

  private async runReviewer(
    task: Task,
    packet: TaskPacket,
    policy: Policy,
    repoSummary: RepoScanSummary,
    failureContext: string,
    reserveCents = 0
  ) {
    task.status = 'escalated'
    task.currentStep = 'reviewing'
    this.repository.saveTask(task)
    this.renewLease(task)

    const snapshotPath = task.worktreePath
      ? await createWorktreeSnapshot({
          repoRoot: this.repoRoot,
          stateRoot: this.config.storage.stateRoot,
          taskId: task.id,
          worktreePath: task.worktreePath,
          packetId: `${packet.id}-review`,
          attempt: packet.attempt,
        })
      : undefined

    let result: Awaited<ReturnType<ProviderRegistry['review']>>['result']
    let costEntry: Awaited<ReturnType<ProviderRegistry['review']>>['costEntry']
    try {
      ;({ result, costEntry } = await this.providers.review({
        task,
        policy,
        packet,
        repo: repoSummary,
        failureContext,
      }))
    } catch (error) {
      await this.failTask(
        task,
        error instanceof Error ? error.message : 'Reviewer failed unexpectedly.',
        'reviewer_provider_failed'
      )
      return 'failed'
    }

    if (reserveCents > 0) {
      releaseBudget(task.budget, reserveCents)
      this.repository.saveTask(task)
    }

    const costStatus = await this.applyCostEntry(task, costEntry, policy.reviewer.maxSpendCents)
    if (costStatus === 'failed') {
      return 'failed'
    }

    if (!result.patch.trim() && result.fileEdits.length === 0) {
      packet.status = 'failed'
      this.repository.savePacket(packet)
      await this.failTask(
        task,
        `${result.summary}\n\nReviewer returned no patch.`,
        'reviewer_no_patch'
      )
      return 'failed'
    }

    if (result.fileEdits.length > 0) {
      const applyFileResult = await applyFileEdits(
        task.worktreePath ?? this.repoRoot,
        result.fileEdits
      )
      if (!applyFileResult.ok) {
        if (snapshotPath && task.worktreePath) {
          await restoreWorktreeSnapshot(snapshotPath, task.worktreePath)
        }
        packet.status = 'failed'
        this.repository.savePacket(packet)
        await this.failTask(
          task,
          `${result.summary}\n\n${applyFileResult.error}`,
          'reviewer_file_edit_apply_failed'
        )
        return 'failed'
      }

      const patchText = await readWorktreeDiff(task.worktreePath ?? this.repoRoot, snapshotPath)
      if (!patchText.trim()) {
        if (snapshotPath && task.worktreePath) {
          await restoreWorktreeSnapshot(snapshotPath, task.worktreePath)
        }
        packet.status = 'failed'
        this.repository.savePacket(packet)
        await this.failTask(
          task,
          `${result.summary}\n\nReviewer file edits produced no diff.`,
          'reviewer_file_edit_empty'
        )
        return 'failed'
      }

      const patchArtifact = await this.artifacts.writeArtifact({
        taskId: task.id,
        packetId: packet.id,
        kind: 'patch',
        fileName: `review-${packet.id}.diff`,
        mimeType: 'text/x-diff',
        content: patchText,
      })
      this.repository.addArtifact(patchArtifact)
    } else {
      const patchArtifact = await this.artifacts.writeArtifact({
        taskId: task.id,
        packetId: packet.id,
        kind: 'patch',
        fileName: `review-${packet.id}.diff`,
        mimeType: 'text/x-diff',
        content: result.patch,
      })

      this.repository.addArtifact(patchArtifact)
      const applyResult = await applyUnifiedDiff(
        task.worktreePath ?? this.repoRoot,
        patchArtifact.path
      )

      if (applyResult.exitCode !== 0) {
        if (snapshotPath && task.worktreePath) {
          await restoreWorktreeSnapshot(snapshotPath, task.worktreePath)
        }
        packet.status = 'failed'
        this.repository.savePacket(packet)
        await this.failTask(
          task,
          `${result.summary}\n\nReviewer patch failed to apply.`,
          'reviewer_patch_apply_failed',
          {
            stderr: applyResult.stderr,
          }
        )
        return 'failed'
      }
    }

    const verification = await runVerification({
      taskId: task.id,
      packetId: packet.id,
      profile: policy.verify.profile,
      commands: policy.verify.commands,
      cwd: task.worktreePath ?? this.repoRoot,
      timeoutMs: this.config.runtime.verificationCommandTimeoutMs,
      maxOutputBytes: this.config.runtime.maxCommandOutputBytes,
      onCheckStarted: (command) => {
        this.emit(task.id, 'verification.check.started', {
          packetId: packet.id,
          command,
        })
      },
      onCheckCompleted: (check) => {
        this.emit(task.id, 'verification.check.completed', {
          packetId: packet.id,
          command: check.command,
          exitCode: check.exitCode,
          durationMs: check.durationMs,
        })
      },
    })

    this.repository.addVerificationResult(verification)
    const artifact = await this.artifacts.writeJsonArtifact({
      taskId: task.id,
      packetId: packet.id,
      kind: 'verification',
      fileName: `review-verification-${packet.id}.json`,
      payload: verification,
    })
    this.repository.addArtifact(artifact)

    if (verification.status !== 'pass') {
      if (snapshotPath && task.worktreePath) {
        await restoreWorktreeSnapshot(snapshotPath, task.worktreePath)
      }
      packet.status = 'failed'
      this.repository.savePacket(packet)
      await this.failTask(
        task,
        `${result.summary}\n\nReviewer verification failed.`,
        'reviewer_verification_failed'
      )
      return 'failed'
    }

    packet.status = 'done'
    packet.confidence = result.confidence
    this.repository.savePacket(packet)
    task.pendingAction = undefined
    task.cancellationRequestedAt = undefined
    this.repository.saveTask(task)
    this.emit(task.id, 'packet.completed', {
      packetId: packet.id,
      via: 'reviewer',
    })
    return 'done'
  }

  private async processPacket(
    task: Task,
    packet: TaskPacket,
    policy: Policy,
    repoSummary: RepoScanSummary
  ) {
    const worktreePath = task.worktreePath ?? this.repoRoot
    let failureContext = ''

    while (packet.attempt < policy.editor.maxRetries) {
      if (await this.abortIfCancellationRequested(task.id)) {
        return 'failed'
      }

      this.renewLease(task)
      packet.attempt += 1
      packet.status = 'running'
      this.repository.savePacket(packet)

      task.status = 'editing'
      task.currentStep = `editing:${packet.id}:${packet.attempt}`
      task.activePacketId = packet.id
      this.repository.saveTask(task)
      this.emit(task.id, 'packet.started', {
        packetId: packet.id,
        attempt: packet.attempt,
      })

      const snapshotPath = await createWorktreeSnapshot({
        repoRoot: this.repoRoot,
        stateRoot: this.config.storage.stateRoot,
        taskId: task.id,
        worktreePath,
        packetId: packet.id,
        attempt: packet.attempt,
      })

      let result: Awaited<ReturnType<ProviderRegistry['edit']>>['result']
      let costEntry: Awaited<ReturnType<ProviderRegistry['edit']>>['costEntry']
      try {
        ;({ result, costEntry } = await this.providers.edit({
          task,
          policy,
          packet,
          repo: repoSummary,
          failureContext,
        }))
      } catch (error) {
        failureContext = error instanceof Error ? error.message : 'Editor failed unexpectedly'
        this.emit(task.id, 'packet.model_error', {
          packetId: packet.id,
          attempt: packet.attempt,
          error: failureContext,
        })
        continue
      }

      const costStatus = await this.applyCostEntry(task, costEntry, policy.editor.maxSpendCents)
      if (costStatus === 'failed') {
        return 'failed'
      }

      const touchedFiles = collectTouchedFiles(result)
      const confidenceBelowThreshold = result.confidence < policy.thresholds.minConfidence
      if (!withinScope(touchedFiles, packet)) {
        return this.handleEscalation({
          task,
          packet,
          policy,
          repoSummary,
          reasonCode: 'scope_expanded',
          failureContext: `Touched files exceeded file scope: ${touchedFiles.join(', ')}`,
        })
      }

      if (!result.patch.trim() && result.fileEdits.length === 0) {
        await restoreWorktreeSnapshot(snapshotPath, worktreePath)
        failureContext = confidenceBelowThreshold
          ? `${result.summary}\n\nConfidence ${result.confidence} was below ${policy.thresholds.minConfidence}.`
          : result.summary
        continue
      }

      if (result.fileEdits.length > 0) {
        const applyFileResult = await applyFileEdits(worktreePath, result.fileEdits)
        if (!applyFileResult.ok) {
          await restoreWorktreeSnapshot(snapshotPath, worktreePath)
          failureContext = applyFileResult.error
          continue
        }

        const patchText = await readWorktreeDiff(worktreePath, snapshotPath)
        if (!patchText.trim()) {
          await restoreWorktreeSnapshot(snapshotPath, worktreePath)
          failureContext = 'File edits produced no diff'
          continue
        }

        const patchArtifact = await this.artifacts.writeArtifact({
          taskId: task.id,
          packetId: packet.id,
          kind: 'patch',
          fileName: `packet-${packet.id}-attempt-${packet.attempt}.diff`,
          mimeType: 'text/x-diff',
          content: patchText,
        })
        this.repository.addArtifact(patchArtifact)
      } else {
        const patchArtifact = await this.artifacts.writeArtifact({
          taskId: task.id,
          packetId: packet.id,
          kind: 'patch',
          fileName: `packet-${packet.id}-attempt-${packet.attempt}.diff`,
          mimeType: 'text/x-diff',
          content: result.patch,
        })
        this.repository.addArtifact(patchArtifact)

        const applyResult = await applyUnifiedDiff(worktreePath, patchArtifact.path)
        if (applyResult.exitCode !== 0) {
          await restoreWorktreeSnapshot(snapshotPath, worktreePath)
          failureContext = applyResult.stderr || applyResult.stdout || 'Patch apply failed'
          continue
        }
      }

      this.emit(task.id, 'patch.applied', {
        packetId: packet.id,
        touchedFiles,
      })

      task.status = 'verifying'
      task.currentStep = `verifying:${packet.id}:${packet.attempt}`
      this.repository.saveTask(task)

      const verification = await runVerification({
        taskId: task.id,
        packetId: packet.id,
        profile: policy.verify.profile,
        commands: policy.verify.commands,
        cwd: worktreePath,
        timeoutMs: this.config.runtime.verificationCommandTimeoutMs,
        maxOutputBytes: this.config.runtime.maxCommandOutputBytes,
        onCheckStarted: (command) => {
          this.emit(task.id, 'verification.check.started', {
            packetId: packet.id,
            command,
          })
        },
        onCheckCompleted: (check) => {
          this.emit(task.id, 'verification.check.completed', {
            packetId: packet.id,
            command: check.command,
            exitCode: check.exitCode,
            durationMs: check.durationMs,
          })
        },
      })
      this.repository.addVerificationResult(verification)

      const verificationArtifact = await this.artifacts.writeJsonArtifact({
        taskId: task.id,
        packetId: packet.id,
        kind: 'verification',
        fileName: `verification-${packet.id}-attempt-${packet.attempt}.json`,
        payload: verification,
      })
      this.repository.addArtifact(verificationArtifact)

      this.emit(task.id, 'verification.completed', {
        packetId: packet.id,
        status: verification.status,
      })

      if (verification.status === 'pass') {
        if (touchedFiles.some((file) => matchesAnyGlob(file, policy.thresholds.criticalPaths))) {
          return this.handleEscalation({
            task,
            packet,
            policy,
            repoSummary,
            reasonCode: 'critical_path',
            failureContext: `Touched policy-marked critical files: ${touchedFiles.join(', ')}`,
          })
        }

        const lowConfidenceRule = confidenceRule(policy, 'confidence_low')
        if (confidenceBelowThreshold && lowConfidenceRule) {
          if (lowConfidenceRule.action === 'pause') {
            task.status = 'paused'
            task.currentStep = 'awaiting-confidence-approval'
            task.pendingAction = {
              kind: 'resume-run',
              packetId: packet.id,
              reason: 'confidence_low',
              payload: {
                failureContext: `Confidence ${result.confidence} was below ${policy.thresholds.minConfidence}.`,
              },
            }
            this.repository.saveTask(task)
            this.emit(task.id, 'task.paused', {
              reason: 'confidence_low',
              packetId: packet.id,
            })
            return 'paused'
          }

          if (lowConfidenceRule.action === 'escalate') {
            return this.handleEscalation({
              task,
              packet,
              policy,
              repoSummary,
              reasonCode: 'confidence_low',
              failureContext: `Confidence ${result.confidence} was below ${policy.thresholds.minConfidence} after verification passed.`,
            })
          }
        }

        packet.status = 'done'
        packet.confidence = result.confidence
        this.repository.savePacket(packet)
        task.cancellationRequestedAt = undefined
        this.repository.saveTask(task)
        return 'done'
      }

      await restoreWorktreeSnapshot(snapshotPath, worktreePath)
      failureContext = verification.failureSummary ?? 'Verification failed'
      const verificationRule = policy.escalation.find(
        (candidate) => candidate.when === 'verification_failed'
      )
      if (verificationRule?.action === 'escalate') {
        return this.handleEscalation({
          task,
          packet,
          policy,
          repoSummary,
          reasonCode: 'verification_failed',
          failureContext,
        })
      }
      if (verificationRule?.action === 'pause') {
        task.status = 'paused'
        task.currentStep = 'awaiting-local-retry-approval'
        task.pendingAction = {
          kind: 'resume-run',
          packetId: packet.id,
          reason: 'verification_failed',
          payload: {
            failureContext,
          },
        }
        this.repository.saveTask(task)
        this.emit(task.id, 'task.paused', {
          reason: 'verification_failed',
        })
        return 'paused'
      }
    }

    return this.handleEscalation({
      task,
      packet,
      policy,
      repoSummary,
      reasonCode: 'retries_exhausted',
      failureContext,
    })
  }

  async runTask(taskId: string) {
    const task = this.repository.getTask(taskId)
    if (!task) {
      return
    }

    if (['completed', 'failed', 'cancelled'].includes(task.status)) {
      return
    }

    const leaseAcquired = this.repository.tryAcquireTaskLease(
      task.id,
      this.workerId,
      this.nextLeaseExpiry()
    )
    if (!leaseAcquired) {
      return
    }

    task.leaseOwner = this.workerId
    task.leaseExpiresAt = this.nextLeaseExpiry()
    this.repository.saveTask(task)

    try {
      if (await this.abortIfCancellationRequested(task.id)) {
        return
      }

      const policy = await this.loadPolicy()
      const repoSummary = await this.ensureRepoSummary(task.id)

      let packets = this.repository.listPackets(task.id)
      if (!task.plan) {
        packets = await this.planTask(task, policy, repoSummary)
        if (task.status === 'failed') {
          return
        }
      }

      if (task.mode === 'dry-run') {
        task.status = 'completed'
        task.currentStep = 'completed'
        await this.finalizeTask(
          task,
          `Dry-run complete.\n\n${task.plan?.summary ?? 'Plan generated.'}`
        )
        this.emit(task.id, 'task.completed', {
          dryRun: true,
        })
        return
      }

      if (!task.worktreePath) {
        const worktree = await createTaskWorktree({
          repoRoot: this.repoRoot,
          stateRoot: this.config.storage.stateRoot,
          taskId: task.id,
          branchPrefix: policy.workspace.branchPrefix,
        })
        task.worktreePath = worktree.worktreePath
        this.repository.saveTask(task)
        this.emit(task.id, 'worktree.created', worktree as Record<string, unknown>)
      }

      if (task.pendingAction?.kind === 'review-approval' && task.activePacketId) {
        const packet = packets.find((candidate) => candidate.id === task.activePacketId)
        if (packet) {
          await this.runReviewer(
            task,
            packet,
            policy,
            repoSummary,
            String(task.pendingAction.payload?.failureContext ?? 'Manual approval resume'),
            Number(task.pendingAction.payload?.reserveCents ?? 0)
          )
        }

        const afterReview = this.repository.getTask(task.id)
        if (
          afterReview &&
          ['completed', 'failed', 'paused', 'cancelled'].includes(afterReview.status)
        ) {
          return
        }
      }

      packets = this.repository.listPackets(task.id)

      for (const packet of packets) {
        if (packet.status === 'done') {
          continue
        }

        const result = await this.processPacket(task, packet, policy, repoSummary)
        if (result === 'paused' || result === 'failed') {
          return
        }
      }

      if (await this.abortIfCancellationRequested(task.id)) {
        return
      }

      task.status = 'completed'
      task.currentStep = 'completed'
      task.pendingAction = undefined
      task.cancellationRequestedAt = undefined
      const worktreeStatus = task.worktreePath ? await readWorktreeStatus(task.worktreePath) : ''
      const summary = `${buildTaskSummary(task)}\n\nWorktree status:\n${worktreeStatus || 'clean'}`
      await this.finalizeTask(task, summary)
      this.emit(task.id, 'task.completed', {
        status: task.status,
      })
    } finally {
      this.repository.releaseTaskLease(task.id, this.workerId)
    }
  }
}

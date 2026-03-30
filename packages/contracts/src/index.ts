export type Role = 'planner' | 'editor' | 'verifier' | 'reviewer'

export type TaskStatus =
  | 'queued'
  | 'scanning'
  | 'planning'
  | 'editing'
  | 'verifying'
  | 'paused'
  | 'escalated'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type PacketStatus = 'ready' | 'running' | 'blocked' | 'done' | 'failed'

export type ArtifactKind = 'plan' | 'patch' | 'diff' | 'verification' | 'log' | 'summary' | 'memory'

export interface AssignedModel {
  provider: string
  model: string
}

export interface FileScope {
  include: string[]
  exclude: string[]
  maxFiles: number
}

export interface TaskPacket {
  id: string
  taskId: string
  parentPacketId?: string
  role: Role
  goal: string
  fileScope: FileScope
  constraints: string[]
  inputs: string[]
  assignedModel: AssignedModel
  attempt: number
  confidence?: number
  status: PacketStatus
}

export interface BudgetState {
  currency: 'USD'
  capCents: number
  reservedCents: number
  spentCents: number
  estimatedRemainingCents: number
  byProvider: Record<string, number>
  byModel: Record<string, number>
  baselineAllPremiumCents?: number
  hardStop: boolean
}

export interface VerificationCheck {
  name: string
  command: string
  exitCode: number
  durationMs: number
  summary: string
}

export interface VerificationResult {
  id: string
  taskId: string
  packetId: string
  profile: string
  status: 'pass' | 'fail' | 'skipped'
  checks: VerificationCheck[]
  failureSummary?: string
  createdAt: string
}

export interface EscalationRecord {
  id: string
  taskId: string
  packetId: string
  fromRole: Role
  toRole: Role
  reasonCode: string
  triggerSnapshot: Record<string, unknown>
  additionalBudgetCents: number
  approvedBy: 'policy' | 'user'
  createdAt: string
}

export interface Artifact {
  id: string
  taskId: string
  packetId?: string
  kind: ArtifactKind
  path: string
  sha256: string
  mimeType: string
  sizeBytes: number
  createdAt: string
}

export interface TaskReport {
  summary: string
  planOverview?: string
  finalDiffPath?: string
  verificationResultIds: string[]
  escalationRecordIds: string[]
  artifactIds: string[]
}

export interface Task {
  id: string
  sessionId: string
  repoRoot: string
  prompt: string
  status: TaskStatus
  mode: 'dry-run' | 'worktree'
  policyId: string
  budget: BudgetState
  activePacketId?: string
  worktreePath?: string
  finalArtifactIds: string[]
  createdAt: string
  updatedAt: string
  currentStep?: string
  plan?: PlanArtifact
  report?: TaskReport
  pendingAction?: PendingAction
  cancellationRequestedAt?: string
  leaseOwner?: string
  leaseExpiresAt?: string
}

export interface SessionState {
  id: string
  repoRoot: string
  currentBranch?: string
  activeTaskId?: string
  openTaskIds: string[]
  checkpointEventId?: string
  lastSeenAt: string
}

export interface PlannerConfig {
  provider: string
  model: string
  maxSpendCents: number
}

export interface EditorConfig {
  provider: string
  model: string
  maxRetries: number
  maxSpendCents?: number
}

export interface ReviewerConfig {
  provider: string
  model: string
  approvalMode: 'auto' | 'manual'
  maxSpendCents?: number
}

export interface EscalationRule {
  when: string
  action: 'retry-local' | 'escalate' | 'pause'
  reserveCents?: number
}

export interface VerificationProfile {
  profile: string
  commands: string[]
}

export interface WorkspacePolicy {
  strategy: 'git-worktree' | 'copy'
  branchPrefix: string
}

export interface PolicyThresholds {
  minConfidence: number
  criticalPaths: string[]
}

export interface Policy {
  id: string
  planner: PlannerConfig
  editor: EditorConfig
  reviewer: ReviewerConfig
  escalation: EscalationRule[]
  verify: VerificationProfile
  workspace: WorkspacePolicy
  thresholds: PolicyThresholds
}

export interface PlanPacketDraft {
  goal: string
  fileScope: FileScope
  constraints: string[]
  inputs: string[]
}

export interface PlanArtifact {
  summary: string
  approach: string[]
  packets: PlanPacketDraft[]
}

export interface RepoScanSummary {
  repoRoot: string
  branch: string
  trackedFileCount: number
  topDirectories: Array<{ path: string; count: number }>
  extensionCounts: Array<{ extension: string; count: number }>
  readmePreview?: string
  sampleFiles?: string[]
}

export interface PendingAction {
  kind: 'review-approval' | 'resume-run' | 'cancel-run'
  packetId?: string
  reason?: string
  payload?: Record<string, unknown>
}

export interface CostLedgerEntry {
  id: string
  taskId: string
  stage: Role | 'system'
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  estimatedCostCents: number
  createdAt: string
  metadata?: Record<string, unknown>
}

export interface ProviderUsage {
  inputTokens: number
  outputTokens: number
  raw?: Record<string, unknown>
}

export interface ModelTextResult {
  text: string
  usage: ProviderUsage
  raw: unknown
}

export interface FileEdit {
  path: string
  content: string
}

export interface PlannerResult extends ModelTextResult {
  plan: PlanArtifact
}

export interface EditorResult extends ModelTextResult {
  patch: string
  fileEdits: FileEdit[]
  summary: string
  confidence: number
  touchedFiles: string[]
}

export interface TaskEvent<T = Record<string, unknown>> {
  id: number
  taskId: string
  type: string
  payload: T
  createdAt: string
}

export interface CreateTaskRequest {
  prompt: string
  budgetUsd: number
  mode?: 'dry-run' | 'worktree'
}

export interface CreateTaskResponse {
  task: Task
}

export interface TaskDetailResponse {
  task: Task
  packets: TaskPacket[]
  verificationResults: VerificationResult[]
  escalationRecords: EscalationRecord[]
  artifacts: Artifact[]
  costLedger: CostLedgerEntry[]
  events: TaskEvent[]
}

export interface TaskListResponse {
  tasks: Task[]
}

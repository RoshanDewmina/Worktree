import { existsSync } from 'node:fs'
import path from 'node:path'
import type { BudgetState, Policy } from '@worktree/contracts'

export type ProviderKind =
  | 'mock'
  | 'openai'
  | 'openai-compatible'
  | 'ollama'
  | 'anthropic'
  | 'gemini'
  | 'claude-code'

export interface ProviderSettings {
  kind: ProviderKind
  baseUrl?: string
  apiKeyEnv?: string
  defaultModel: string
  command?: string
  args?: string[]
}

export interface PriceSettings {
  inputPerMillionUsd: number
  outputPerMillionUsd: number
}

export interface BrokerConfig {
  server: {
    host: string
    port: number
    dashboardOrigin: string
    dashboardOrigins?: string[]
  }
  storage: {
    stateRoot: string
    databasePath: string
  }
  runtime: {
    commandTimeoutMs: number
    verificationCommandTimeoutMs: number
    maxCommandOutputBytes: number
    taskLeaseTtlMs: number
    maxArtifactPreviewBytes: number
  }
  providers: Record<string, ProviderSettings>
  pricing: Record<string, PriceSettings>
}

export const APP_NAME = 'worktree'
export const LEGACY_APP_NAME = 'broker'
export const PRIMARY_PROJECT_DIR = '.worktree'
export const LEGACY_PROJECT_DIR = '.broker'
export const PRIMARY_WORKTREE_ROOT = 'worktree-worktrees'
export const LEGACY_WORKTREE_ROOT = 'broker-worktrees'
export const DEFAULT_STATE_ROOT = `${PRIMARY_PROJECT_DIR}/state`
export const DEFAULT_RUNTIME_CONFIG: BrokerConfig['runtime'] = {
  commandTimeoutMs: 120_000,
  verificationCommandTimeoutMs: 300_000,
  maxCommandOutputBytes: 128_000,
  taskLeaseTtlMs: 60_000,
  maxArtifactPreviewBytes: 48_000,
}

const PROVIDER_KINDS = new Set<ProviderKind>([
  'mock',
  'openai',
  'openai-compatible',
  'ollama',
  'anthropic',
  'gemini',
  'claude-code',
])

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function projectConfigCandidates(repoRoot: string, relativePath: string) {
  return [
    path.join(repoRoot, PRIMARY_PROJECT_DIR, relativePath),
    path.join(repoRoot, LEGACY_PROJECT_DIR, relativePath),
  ]
}

export function nowIso() {
  return new Date().toISOString()
}

export function createId(prefix: string) {
  return `${prefix}_${Bun.randomUUIDv7()}`
}

export function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback
  }

  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function serializeJson(value: unknown) {
  return JSON.stringify(value)
}

export function makeBudgetState(capCents: number): BudgetState {
  return {
    currency: 'USD',
    capCents,
    reservedCents: 0,
    spentCents: 0,
    estimatedRemainingCents: capCents,
    byProvider: {},
    byModel: {},
    hardStop: false,
  }
}

export function resolveRepoPath(repoRoot: string, inputPath: string) {
  return path.isAbsolute(inputPath) ? inputPath : path.join(repoRoot, inputPath)
}

export function resolveProjectConfigDir(repoRoot: string) {
  const primaryConfigPath = path.join(repoRoot, PRIMARY_PROJECT_DIR, 'config.yaml')
  if (existsSync(primaryConfigPath) || existsSync(path.join(repoRoot, PRIMARY_PROJECT_DIR))) {
    return PRIMARY_PROJECT_DIR
  }

  const legacyConfigPath = path.join(repoRoot, LEGACY_PROJECT_DIR, 'config.yaml')
  if (existsSync(legacyConfigPath) || existsSync(path.join(repoRoot, LEGACY_PROJECT_DIR))) {
    return LEGACY_PROJECT_DIR
  }

  return PRIMARY_PROJECT_DIR
}

export function resolveProjectConfigPath(repoRoot: string, relativePath: string) {
  for (const candidate of projectConfigCandidates(repoRoot, relativePath)) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  return path.join(repoRoot, resolveProjectConfigDir(repoRoot), relativePath)
}

export function projectConfigPathExists(repoRoot: string, relativePath: string) {
  return projectConfigCandidates(repoRoot, relativePath).some((candidate) => existsSync(candidate))
}

export function normalizeRelPath(repoRoot: string, absolutePath: string) {
  return path.relative(repoRoot, absolutePath) || '.'
}

export function normalizeCommandName(command: string) {
  const [first] = command.split(' ')
  return first ?? command
}

export async function loadYamlFile<T>(filePath: string): Promise<T> {
  const text = await Bun.file(filePath).text()
  return Bun.YAML.parse(text) as T
}

export function validateBrokerConfig(input: Partial<BrokerConfig>): BrokerConfig {
  invariant(input.server, 'Missing Worktree server configuration')
  invariant(input.storage, 'Missing Worktree storage configuration')
  invariant(input.providers, 'Missing Worktree providers configuration')
  invariant(input.pricing, 'Missing Worktree pricing configuration')

  const runtime = {
    ...DEFAULT_RUNTIME_CONFIG,
    ...(input.runtime ?? {}),
  }

  invariant(
    typeof input.server.host === 'string' && input.server.host.length > 0,
    'Invalid server.host'
  )
  invariant(
    Number.isInteger(input.server.port) && Number(input.server.port) > 0,
    'Invalid server.port'
  )
  invariant(
    typeof input.server.dashboardOrigin === 'string' &&
      /^https?:\/\//.test(input.server.dashboardOrigin),
    'Invalid server.dashboardOrigin'
  )
  if (typeof input.server.dashboardOrigins !== 'undefined') {
    invariant(Array.isArray(input.server.dashboardOrigins), 'Invalid server.dashboardOrigins')
    for (const origin of input.server.dashboardOrigins) {
      invariant(
        typeof origin === 'string' && /^https?:\/\//.test(origin),
        'Invalid dashboard origin'
      )
    }
  }
  invariant(
    typeof input.storage.stateRoot === 'string' && input.storage.stateRoot.length > 0,
    'Invalid storage.stateRoot'
  )
  invariant(
    typeof input.storage.databasePath === 'string' && input.storage.databasePath.length > 0,
    'Invalid storage.databasePath'
  )

  for (const [provider, settings] of Object.entries(input.providers)) {
    invariant(
      typeof provider === 'string' && provider.length > 0,
      'Provider name must be non-empty'
    )
    invariant(settings && typeof settings === 'object', `Provider ${provider} is invalid`)
    invariant(
      PROVIDER_KINDS.has(settings.kind),
      `Provider ${provider} has unsupported kind ${settings.kind}`
    )
    invariant(
      typeof settings.defaultModel === 'string' && settings.defaultModel.length > 0,
      `Provider ${provider} is missing defaultModel`
    )
    if (settings.kind === 'claude-code') {
      invariant(
        typeof settings.command === 'string' ? settings.command.length > 0 : true,
        `Provider ${provider} has an invalid command`
      )
    }
  }

  for (const [provider, pricing] of Object.entries(input.pricing)) {
    invariant(pricing && typeof pricing === 'object', `Pricing for ${provider} is invalid`)
    invariant(
      typeof pricing.inputPerMillionUsd === 'number' && pricing.inputPerMillionUsd >= 0,
      `Pricing for ${provider} has invalid inputPerMillionUsd`
    )
    invariant(
      typeof pricing.outputPerMillionUsd === 'number' && pricing.outputPerMillionUsd >= 0,
      `Pricing for ${provider} has invalid outputPerMillionUsd`
    )
  }

  for (const [key, value] of Object.entries(runtime)) {
    invariant(Number.isFinite(value) && value > 0, `runtime.${key} must be a positive number`)
  }

  return {
    server: {
      host: input.server.host,
      port: Number(input.server.port),
      dashboardOrigin: input.server.dashboardOrigin,
      dashboardOrigins: input.server.dashboardOrigins,
    },
    storage: {
      stateRoot: input.storage.stateRoot,
      databasePath: input.storage.databasePath,
    },
    runtime,
    providers: input.providers,
    pricing: input.pricing,
  }
}

export function allowedDashboardOrigins(config: BrokerConfig) {
  return Array.from(
    new Set([config.server.dashboardOrigin, ...(config.server.dashboardOrigins ?? [])])
  )
}

export async function loadBrokerConfig(filePath: string): Promise<BrokerConfig> {
  return validateBrokerConfig(await loadYamlFile<Partial<BrokerConfig>>(filePath))
}

export function validatePolicy(policy: Policy): Policy {
  invariant(typeof policy.id === 'string' && policy.id.length > 0, 'Policy id is required')
  invariant(
    typeof policy.planner.provider === 'string' && policy.planner.provider.length > 0,
    'Policy planner.provider is required'
  )
  invariant(
    Number.isInteger(policy.planner.maxSpendCents) && policy.planner.maxSpendCents > 0,
    'Policy planner.maxSpendCents must be a positive integer'
  )
  invariant(
    typeof policy.editor.provider === 'string' && policy.editor.provider.length > 0,
    'Policy editor.provider is required'
  )
  invariant(
    Number.isInteger(policy.editor.maxRetries) && policy.editor.maxRetries > 0,
    'Policy editor.maxRetries must be a positive integer'
  )
  invariant(
    typeof policy.reviewer.provider === 'string' && policy.reviewer.provider.length > 0,
    'Policy reviewer.provider is required'
  )
  invariant(
    Array.isArray(policy.verify.commands) && policy.verify.commands.length > 0,
    'Policy verify.commands must contain at least one command'
  )
  invariant(
    typeof policy.workspace.branchPrefix === 'string' && policy.workspace.branchPrefix.length > 0,
    'Policy workspace.branchPrefix is required'
  )
  invariant(
    typeof policy.thresholds.minConfidence === 'number' &&
      policy.thresholds.minConfidence >= 0 &&
      policy.thresholds.minConfidence <= 1,
    'Policy thresholds.minConfidence must be between 0 and 1'
  )
  invariant(
    Array.isArray(policy.thresholds.criticalPaths),
    'Policy thresholds.criticalPaths must be an array'
  )
  invariant(Array.isArray(policy.escalation), 'Policy escalation must be an array')
  return policy
}

export async function fileExists(filePath: string) {
  return (await Bun.file(filePath).exists()) === true
}

export function calculateEstimatedCostCents(
  pricing: PriceSettings | undefined,
  inputTokens: number,
  outputTokens: number
) {
  if (!pricing) {
    return 0
  }

  const totalUsd =
    (inputTokens / 1_000_000) * pricing.inputPerMillionUsd +
    (outputTokens / 1_000_000) * pricing.outputPerMillionUsd

  return Math.round(totalUsd * 100)
}

export function updateBudget(
  budget: BudgetState,
  provider: string,
  model: string,
  deltaCents: number
) {
  budget.spentCents += deltaCents
  budget.estimatedRemainingCents = Math.max(
    0,
    budget.capCents - budget.spentCents - budget.reservedCents
  )
  budget.byProvider[provider] = (budget.byProvider[provider] ?? 0) + deltaCents
  budget.byModel[`${provider}:${model}`] =
    (budget.byModel[`${provider}:${model}`] ?? 0) + deltaCents
  budget.hardStop = budget.spentCents + budget.reservedCents >= budget.capCents
  return budget
}

export function reserveBudget(budget: BudgetState, reserveCents: number) {
  budget.reservedCents += reserveCents
  budget.estimatedRemainingCents = Math.max(
    0,
    budget.capCents - budget.spentCents - budget.reservedCents
  )
  budget.hardStop = budget.spentCents + budget.reservedCents >= budget.capCents
  return budget
}

export function releaseBudget(budget: BudgetState, reserveCents: number) {
  budget.reservedCents = Math.max(0, budget.reservedCents - reserveCents)
  budget.estimatedRemainingCents = Math.max(
    0,
    budget.capCents - budget.spentCents - budget.reservedCents
  )
  budget.hardStop = budget.spentCents + budget.reservedCents >= budget.capCents
  return budget
}

export function mergePolicy(base: Policy, override: Partial<Policy>): Policy {
  return {
    ...base,
    ...override,
    planner: { ...base.planner, ...override.planner },
    editor: { ...base.editor, ...override.editor },
    reviewer: { ...base.reviewer, ...override.reviewer },
    verify: { ...base.verify, ...override.verify },
    workspace: { ...base.workspace, ...override.workspace },
    thresholds: { ...base.thresholds, ...override.thresholds },
    escalation: override.escalation ?? base.escalation,
  }
}

export function globToRegExp(pattern: string) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*')
  return new RegExp(`^${escaped}$`)
}

export function matchesGlob(value: string, pattern: string) {
  return globToRegExp(pattern).test(value)
}

export function matchesAnyGlob(value: string, patterns: string[]) {
  return patterns.some((pattern) => matchesGlob(value, pattern))
}

export function extractJsonObject<T>(text: string): T {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')

  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model response did not contain a JSON object')
  }

  return JSON.parse(text.slice(start, end + 1)) as T
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function formatUsd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`
}

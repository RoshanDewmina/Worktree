import { realpathSync } from 'node:fs'
import path from 'node:path'
import {
  cancel,
  confirm,
  intro,
  isCancel,
  note,
  outro,
  select,
  spinner,
  text,
} from '@clack/prompts'
import type { Policy } from '@worktree/contracts'
import type { BrokerConfig, ProviderSettings } from '@worktree/shared'
import {
  APP_NAME,
  DEFAULT_STATE_ROOT,
  fileExists,
  LEGACY_APP_NAME,
  loadYamlFile,
  nowIso,
  PRIMARY_PROJECT_DIR,
  projectConfigPathExists,
} from '@worktree/shared'

export interface MachineProfile {
  version: 1
  createdAt: string
  updatedAt: string
  defaults: {
    planner: {
      provider: string
      model: string
    }
    reviewer: {
      provider: string
      model: string
    }
    editor: {
      provider: string
      model: string
    }
    defaultBudgetUsd: number
  }
  config: BrokerConfig
}

interface ChoiceOption<T extends string> {
  label: string
  value: T
  hint?: string
}

export interface SetupContext {
  nonInteractive: boolean
}

export interface LocalEnvironment {
  hasClaudeCode: boolean
  hasOllama: boolean
  ollamaModels: string[]
  hasOpenAi: boolean
  hasAnthropic: boolean
  hasGemini: boolean
}

const PREMIUM_PROVIDER_IDS = ['claude-code', 'openai', 'anthropic', 'gemini', 'mock'] as const
const EDITOR_PROVIDER_IDS = [
  'ollama',
  'openai-compatible',
  'claude-code',
  'openai',
  'anthropic',
  'gemini',
  'mock',
] as const

const GLOBAL_DASHBOARD_ORIGINS = [
  'http://127.0.0.1:3000',
  'https://broker-control-plane.vercel.app',
  'https://broker-control-plane-roshandewminas-projects.vercel.app',
  'https://broker-control-plane-roshansilva-roshandewminas-projects.vercel.app',
]

function defaultPricing(): BrokerConfig['pricing'] {
  return {
    mock: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    'claude-code': {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    openai: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    anthropic: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    gemini: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    ollama: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    'openai-compatible': {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
  }
}

function providerTemplates(editorModel: string): Record<string, ProviderSettings> {
  return {
    mock: {
      kind: 'mock',
      defaultModel: 'scripted-v1',
    },
    'claude-code': {
      kind: 'claude-code',
      command: 'claude',
      args: ['--effort', 'low'],
      defaultModel: 'claude-sonnet-4-6',
    },
    openai: {
      kind: 'openai',
      baseUrl: 'https://api.openai.com/v1/responses',
      apiKeyEnv: 'OPENAI_API_KEY',
      defaultModel: 'gpt-5.4',
    },
    anthropic: {
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1/messages',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
      defaultModel: 'claude-sonnet-4-5',
    },
    gemini: {
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKeyEnv: 'GEMINI_API_KEY',
      defaultModel: 'gemini-2.5-pro',
    },
    ollama: {
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/api/chat',
      defaultModel: editorModel,
    },
    'openai-compatible': {
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1/responses',
      apiKeyEnv: 'OPENAI_COMPATIBLE_API_KEY',
      defaultModel: 'local-model',
    },
  }
}

function packageManagerRunCommand(packageManager: string, scriptName: string) {
  if (packageManager === 'bun') {
    return `bun run ${scriptName}`
  }

  if (packageManager === 'pnpm') {
    return `pnpm run ${scriptName}`
  }

  if (packageManager === 'yarn') {
    return `yarn ${scriptName}`
  }

  return `npm run ${scriptName}`
}

async function runCapture(
  cmd: string[],
  cwd?: string
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const process = Bun.spawn({
    cmd,
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ])

  return {
    stdout: stdout.trim(),
    stderr: stderr.trim(),
    exitCode,
  }
}

export async function commandExists(command: string) {
  const result = await runCapture(['which', command])
  return result.exitCode === 0 && result.stdout.length > 0
}

export async function detectOllamaModels() {
  if (!(await commandExists('ollama'))) {
    return []
  }

  const result = await runCapture(['ollama', 'list'])
  if (result.exitCode !== 0 || result.stdout.length === 0) {
    return []
  }

  return result.stdout
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/\s{2,}/)[0] ?? '')
    .filter(Boolean)
}

export async function inspectLocalEnvironment(): Promise<LocalEnvironment> {
  const [hasClaudeCode, hasOllama, ollamaModels] = await Promise.all([
    commandExists('claude'),
    commandExists('ollama'),
    detectOllamaModels(),
  ])

  return {
    hasClaudeCode,
    hasOllama,
    ollamaModels,
    hasOpenAi: Boolean(Bun.env.OPENAI_API_KEY),
    hasAnthropic: Boolean(Bun.env.ANTHROPIC_API_KEY),
    hasGemini: Boolean(Bun.env.GEMINI_API_KEY),
  }
}

export function providerLabel(provider: string) {
  switch (provider) {
    case 'claude-code':
      return 'Claude Code'
    case 'openai':
      return 'OpenAI'
    case 'anthropic':
      return 'Anthropic API'
    case 'gemini':
      return 'Gemini API'
    case 'ollama':
      return 'Ollama'
    case 'openai-compatible':
      return 'OpenAI-compatible local endpoint'
    default:
      return 'Mock provider'
  }
}

export function selectRecommendedOllamaModel(models: string[]) {
  const preferred = ['qwen2.5-coder:3b', 'qwen2.5-coder:7b']
  for (const model of preferred) {
    if (models.includes(model)) {
      return model
    }
  }

  return models[0] ?? 'qwen2.5-coder:3b'
}

function inferPackageManager(repoRoot: string) {
  if (Bun.file(path.join(repoRoot, 'bun.lock')).size > 0) {
    return 'bun'
  }

  if (Bun.file(path.join(repoRoot, 'pnpm-lock.yaml')).size > 0) {
    return 'pnpm'
  }

  if (Bun.file(path.join(repoRoot, 'yarn.lock')).size > 0) {
    return 'yarn'
  }

  return 'npm'
}

export function detectVerifyCommandsFromScripts(
  scripts: Record<string, string>,
  packageManager: string
) {
  const orderedScripts = ['format', 'lint', 'typecheck', 'test']
  return orderedScripts
    .filter((scriptName) => typeof scripts[scriptName] === 'string')
    .map((scriptName) => packageManagerRunCommand(packageManager, scriptName))
}

async function detectVerifyCommands(repoRoot: string) {
  const packageJsonPath = path.join(repoRoot, 'package.json')
  if (!(await fileExists(packageJsonPath))) {
    return []
  }

  const packageJson = (await Bun.file(packageJsonPath).json()) as {
    scripts?: Record<string, string>
  }

  return detectVerifyCommandsFromScripts(packageJson.scripts ?? {}, inferPackageManager(repoRoot))
}

function normalizeRepoRoot(repoRoot: string) {
  try {
    return realpathSync.native(repoRoot)
  } catch {
    return path.resolve(repoRoot)
  }
}

async function probeDaemonPort(host: string, port: number) {
  try {
    const response = await fetch(`http://${host}:${port}/health`)
    if (!response.ok) {
      return { status: 'occupied' as const }
    }

    const payload = (await response.json()) as {
      ok?: boolean
      repoRoot?: string
    }

    if (payload.ok) {
      return {
        status: 'daemon' as const,
        repoRoot: typeof payload.repoRoot === 'string' ? payload.repoRoot : undefined,
      }
    }

    return { status: 'occupied' as const }
  } catch {
    return { status: 'available' as const }
  }
}

async function selectServerPort(repoRoot: string, host: string, preferredPort: number) {
  const expectedRepoRoot = normalizeRepoRoot(repoRoot)

  for (let offset = 0; offset < 20; offset += 1) {
    const port = preferredPort + offset
    const probe = await probeDaemonPort(host, port)

    if (probe.status === 'available') {
      return port
    }

    if (
      probe.status === 'daemon' &&
      probe.repoRoot &&
      normalizeRepoRoot(probe.repoRoot) === expectedRepoRoot
    ) {
      return port
    }
  }

  return preferredPort
}

function machineProfileDir() {
  const configHome = Bun.env.XDG_CONFIG_HOME ?? path.join(Bun.env.HOME ?? process.cwd(), '.config')
  return path.join(configHome, APP_NAME)
}

function legacyMachineProfilePath() {
  const configHome = Bun.env.XDG_CONFIG_HOME ?? path.join(Bun.env.HOME ?? process.cwd(), '.config')
  return path.join(configHome, LEGACY_APP_NAME, 'profile.yaml')
}

export function machineProfilePath() {
  return path.join(machineProfileDir(), 'profile.yaml')
}

async function ensureDirectory(directoryPath: string) {
  await Bun.$`mkdir -p ${directoryPath}`.quiet()
}

async function writeYaml(filePath: string, value: unknown) {
  await ensureDirectory(path.dirname(filePath))
  await Bun.write(filePath, Bun.YAML.stringify(value))
}

async function writeText(filePath: string, value: string) {
  await ensureDirectory(path.dirname(filePath))
  await Bun.write(filePath, value)
}

export async function loadMachineProfile() {
  for (const filePath of [machineProfilePath(), legacyMachineProfilePath()]) {
    if (!(await fileExists(filePath))) {
      continue
    }

    const document = await loadYamlFile<MachineProfile>(filePath)
    return document
  }

  return null
}

async function askText(label: string, defaultValue: string, nonInteractive: boolean) {
  if (nonInteractive) {
    return defaultValue
  }

  const answer = await text({
    message: label,
    defaultValue,
    placeholder: defaultValue,
  })

  if (isCancel(answer)) {
    cancel('Worktree onboarding cancelled.')
    process.exit(1)
  }

  return String(answer || defaultValue)
}

async function askConfirm(label: string, defaultValue: boolean, nonInteractive: boolean) {
  if (nonInteractive) {
    return defaultValue
  }

  const answer = await confirm({
    message: label,
    initialValue: defaultValue,
  })

  if (isCancel(answer)) {
    cancel('Worktree onboarding cancelled.')
    process.exit(1)
  }

  return Boolean(answer)
}

async function askChoice<T extends string>(
  label: string,
  options: ChoiceOption<T>[],
  defaultIndex: number,
  nonInteractive: boolean
) {
  const defaultOption = options[defaultIndex] ?? options[0]
  if (nonInteractive) {
    return defaultOption.value
  }

  const answer = await select<T>({
    message: label,
    options: options.map((option) => ({
      label: option.label,
      value: option.value,
      ...(option.hint ? { hint: option.hint } : {}),
    })) as never,
    initialValue: defaultOption.value,
  })

  if (isCancel(answer)) {
    cancel('Worktree onboarding cancelled.')
    process.exit(1)
  }

  return answer
}

function createMachineProfile(input: {
  plannerProvider: string
  plannerModel: string
  reviewerProvider: string
  reviewerModel: string
  editorProvider: string
  editorModel: string
  defaultBudgetUsd: number
}): MachineProfile {
  const providers = providerTemplates(input.editorModel)

  return {
    version: 1,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    defaults: {
      planner: {
        provider: input.plannerProvider,
        model: input.plannerModel,
      },
      reviewer: {
        provider: input.reviewerProvider,
        model: input.reviewerModel,
      },
      editor: {
        provider: input.editorProvider,
        model: input.editorModel,
      },
      defaultBudgetUsd: input.defaultBudgetUsd,
    },
    config: {
      server: {
        host: '127.0.0.1',
        port: 4318,
        dashboardOrigin: GLOBAL_DASHBOARD_ORIGINS[0],
        dashboardOrigins: GLOBAL_DASHBOARD_ORIGINS,
      },
      storage: {
        stateRoot: DEFAULT_STATE_ROOT,
        databasePath: `${DEFAULT_STATE_ROOT}/worktree.db`,
      },
      runtime: {
        commandTimeoutMs: 120_000,
        verificationCommandTimeoutMs: 300_000,
        maxCommandOutputBytes: 128_000,
        taskLeaseTtlMs: 60_000,
        maxArtifactPreviewBytes: 48_000,
      },
      providers,
      pricing: defaultPricing(),
    },
  }
}

export function createPolicyTemplate(input: {
  profile: MachineProfile
  verifyCommands: string[]
  approvalMode: 'manual' | 'auto'
}): Policy {
  return {
    id: 'default',
    planner: {
      provider: input.profile.defaults.planner.provider,
      model: input.profile.defaults.planner.model,
      maxSpendCents: 100,
    },
    editor: {
      provider: input.profile.defaults.editor.provider,
      model: input.profile.defaults.editor.model,
      maxRetries: 2,
      maxSpendCents: input.profile.defaults.editor.provider === 'ollama' ? 0 : 100,
    },
    reviewer: {
      provider: input.profile.defaults.reviewer.provider,
      model: input.profile.defaults.reviewer.model,
      approvalMode: input.approvalMode,
      maxSpendCents: 150,
    },
    escalation: [
      {
        when: 'verification_failed',
        action: 'retry-local',
      },
      {
        when: 'retries_exhausted',
        action: 'escalate',
        reserveCents: 50,
      },
      {
        when: 'scope_expanded',
        action: 'escalate',
        reserveCents: 50,
      },
      {
        when: 'critical_path',
        action: 'escalate',
        reserveCents: 75,
      },
    ],
    verify: {
      profile: 'default',
      commands:
        input.verifyCommands.length > 0
          ? input.verifyCommands
          : ['echo "No verification commands configured yet"'],
    },
    workspace: {
      strategy: 'git-worktree',
      branchPrefix: 'worktree/',
    },
    thresholds: {
      minConfidence: 0.55,
      criticalPaths: ['src/**', 'app/**', 'packages/**'],
    },
  }
}

async function chooseProviderOption(
  label: string,
  providerIds: readonly string[],
  available: Set<string>,
  defaultProvider: string,
  nonInteractive: boolean
) {
  const availableOptions = providerIds
    .filter((provider) => available.has(provider))
    .map(
      (provider): ChoiceOption<string> => ({
        label: providerLabel(provider),
        value: provider,
      })
    )

  const options = availableOptions.length
    ? availableOptions
    : [
        {
          label: providerLabel('mock'),
          value: 'mock',
          hint: 'No provider detected, using mock mode',
        },
      ]

  const defaultIndex = Math.max(
    0,
    options.findIndex((option) => option.value === defaultProvider)
  )

  return askChoice(label, options, defaultIndex, nonInteractive)
}

function printEnvironmentNote(environment: LocalEnvironment) {
  const lines = [
    `Claude Code: ${environment.hasClaudeCode ? 'detected' : 'not found'}`,
    `Ollama: ${environment.hasOllama ? `detected (${environment.ollamaModels.length} models)` : 'not found'}`,
    `OpenAI key: ${environment.hasOpenAi ? 'detected' : 'not found'}`,
    `Anthropic key: ${environment.hasAnthropic ? 'detected' : 'not found'}`,
    `Gemini key: ${environment.hasGemini ? 'detected' : 'not found'}`,
  ]
  note(lines.join('\n'), 'Detected environment')
}

export async function runSetupWizard(input: SetupContext) {
  if (!input.nonInteractive) {
    intro('Worktree setup')
  }

  const loader = spinner()
  loader.start('Detecting local providers')
  const environment = await inspectLocalEnvironment()
  loader.stop('Environment detected')

  printEnvironmentNote(environment)

  const availableProviders = new Set<string>(['mock'])
  if (environment.hasClaudeCode) {
    availableProviders.add('claude-code')
  }
  if (environment.hasOpenAi) {
    availableProviders.add('openai')
  }
  if (environment.hasAnthropic) {
    availableProviders.add('anthropic')
  }
  if (environment.hasGemini) {
    availableProviders.add('gemini')
  }
  if (environment.hasOllama && environment.ollamaModels.length > 0) {
    availableProviders.add('ollama')
  }

  const recommendedOllamaModel = selectRecommendedOllamaModel(environment.ollamaModels)
  const plannerProvider = await chooseProviderOption(
    'Planner provider',
    PREMIUM_PROVIDER_IDS,
    availableProviders,
    environment.hasClaudeCode
      ? 'claude-code'
      : environment.hasOpenAi
        ? 'openai'
        : environment.hasAnthropic
          ? 'anthropic'
          : environment.hasGemini
            ? 'gemini'
            : 'mock',
    input.nonInteractive
  )

  const reviewerProvider = await chooseProviderOption(
    'Reviewer provider',
    PREMIUM_PROVIDER_IDS,
    availableProviders,
    plannerProvider,
    input.nonInteractive
  )

  const editorProvider = await chooseProviderOption(
    'Local editor provider',
    EDITOR_PROVIDER_IDS,
    availableProviders,
    availableProviders.has('ollama') ? 'ollama' : plannerProvider,
    input.nonInteractive
  )

  let editorModel =
    providerTemplates(recommendedOllamaModel)[editorProvider]?.defaultModel ?? 'scripted-v1'
  if (editorProvider === 'ollama') {
    const modelOptions =
      environment.ollamaModels.length > 0
        ? environment.ollamaModels.map(
            (model): ChoiceOption<string> => ({
              label: model,
              value: model,
              hint:
                model === recommendedOllamaModel
                  ? 'Recommended for fast local iteration'
                  : undefined,
            })
          )
        : [
            {
              label: recommendedOllamaModel,
              value: recommendedOllamaModel,
            },
          ]

    const defaultIndex = Math.max(
      0,
      modelOptions.findIndex((option) => option.value === recommendedOllamaModel)
    )
    editorModel = await askChoice(
      'Ollama editor model',
      modelOptions,
      defaultIndex,
      input.nonInteractive
    )
  }

  const providers = providerTemplates(editorModel)
  const plannerModel = providers[plannerProvider]?.defaultModel ?? 'scripted-v1'
  const reviewerModel = providers[reviewerProvider]?.defaultModel ?? 'scripted-v1'
  const defaultBudgetUsd = Number(
    await askText('Default task budget (USD)', '1.50', input.nonInteractive)
  )

  const profile = createMachineProfile({
    plannerProvider,
    plannerModel,
    reviewerProvider,
    reviewerModel,
    editorProvider,
    editorModel,
    defaultBudgetUsd:
      Number.isFinite(defaultBudgetUsd) && defaultBudgetUsd > 0 ? defaultBudgetUsd : 1.5,
  })

  await writeYaml(machineProfilePath(), profile)

  note(
    [
      `Planner: ${providerLabel(plannerProvider)} (${plannerModel})`,
      `Reviewer: ${providerLabel(reviewerProvider)} (${reviewerModel})`,
      `Editor: ${providerLabel(editorProvider)} (${editorModel})`,
      `Budget: $${profile.defaults.defaultBudgetUsd.toFixed(2)}`,
    ].join('\n'),
    'Saved machine profile'
  )

  if (!input.nonInteractive) {
    outro(`Saved machine profile to ${machineProfilePath()}`)
  }

  return profile
}

export async function runInitWizard(repoRoot: string, input: SetupContext) {
  let profile = await loadMachineProfile()
  if (!profile) {
    profile = await runSetupWizard(input)
  }

  if (!input.nonInteractive) {
    intro('Worktree init')
  }

  const verifyCommands = await detectVerifyCommands(repoRoot)
  note(
    [
      `Repo: ${repoRoot}`,
      `Package manager: ${inferPackageManager(repoRoot)}`,
      verifyCommands.length > 0
        ? `Verification: ${verifyCommands.join(', ')}`
        : 'Verification: none detected from package.json scripts',
    ].join('\n'),
    'Repository scan'
  )

  const customVerify = await askText(
    'Custom verification commands (comma-separated, leave blank to use detected commands)',
    '',
    input.nonInteractive
  )

  const finalVerifyCommands = customVerify
    ? customVerify
        .split(',')
        .map((command) => command.trim())
        .filter(Boolean)
    : verifyCommands

  const manualApproval = await askConfirm(
    'Require manual approval before premium reviewer escalations',
    true,
    input.nonInteractive
  )

  const repoConfigPath = path.join(repoRoot, PRIMARY_PROJECT_DIR, 'config.yaml')
  const repoPolicyPath = path.join(repoRoot, PRIMARY_PROJECT_DIR, 'policies/default.yaml')
  const repoVerifyPath = path.join(repoRoot, PRIMARY_PROJECT_DIR, 'verify/default.yaml')
  const repoStateGitignorePath = path.join(repoRoot, PRIMARY_PROJECT_DIR, 'state/.gitignore')

  const configExists = projectConfigPathExists(repoRoot, 'config.yaml')
  if (configExists) {
    const overwrite = await askConfirm(
      'Repo config already exists. Overwrite it with the generated setup',
      false,
      input.nonInteractive
    )
    if (!overwrite) {
      note('Keeping the existing repo config unchanged.', 'No changes made')
      return null
    }
  }

  const policy = createPolicyTemplate({
    profile,
    verifyCommands: finalVerifyCommands,
    approvalMode: manualApproval ? 'manual' : 'auto',
  })

  const config = structuredClone(profile.config)
  const selectedPort = await selectServerPort(repoRoot, config.server.host, config.server.port)
  if (selectedPort !== config.server.port) {
    config.server.port = selectedPort
    note(
      `Selected daemon port ${selectedPort} because ${config.server.host}:${profile.config.server.port} is already in use.`,
      'Port adjusted'
    )
  }

  await writeYaml(repoConfigPath, config)
  await writeYaml(repoPolicyPath, policy)
  await writeYaml(repoVerifyPath, {
    id: 'default',
    description: 'Repository verification commands generated by Worktree init',
    commands: policy.verify.commands,
  })
  await writeText(repoStateGitignorePath, '*\n!.gitignore\n')

  note(
    [repoConfigPath, repoPolicyPath, repoVerifyPath, repoStateGitignorePath].join('\n'),
    'Initialized Worktree files'
  )

  if (!input.nonInteractive) {
    outro(`Initialized Worktree repo config in ${path.join(repoRoot, PRIMARY_PROJECT_DIR)}`)
  }

  return {
    configPath: repoConfigPath,
    policyPath: repoPolicyPath,
    verifyPath: repoVerifyPath,
  }
}

export async function runOnboard(repoRoot: string, input: SetupContext) {
  if (!input.nonInteractive) {
    intro('Worktree onboard')
  }

  const profile = await loadMachineProfile()
  if (!profile) {
    await runSetupWizard(input)
  } else {
    note(machineProfilePath(), 'Using existing machine profile')
  }

  const initResult = await runInitWizard(repoRoot, input)
  if (!input.nonInteractive) {
    outro(
      initResult
        ? 'Worktree is ready. Run `worktree` to launch the TUI, or `worktree run "task"` for scripted mode.'
        : 'Worktree onboarding completed with your existing repo config.'
    )
  }

  return initResult
}

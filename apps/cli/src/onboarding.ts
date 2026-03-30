import { realpathSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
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

interface SetupContext {
  nonInteractive: boolean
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

async function commandExists(command: string) {
  const result = await runCapture(['which', command])
  return result.exitCode === 0 && result.stdout.length > 0
}

async function detectOllamaModels() {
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

function providerLabel(provider: string) {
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

async function askText(
  readline: ReturnType<typeof createInterface> | null,
  label: string,
  defaultValue: string,
  nonInteractive: boolean
) {
  if (nonInteractive || !readline) {
    return defaultValue
  }

  const answer = (await readline.question(`${label} [${defaultValue}]: `)).trim()
  return answer || defaultValue
}

async function askConfirm(
  readline: ReturnType<typeof createInterface> | null,
  label: string,
  defaultValue: boolean,
  nonInteractive: boolean
) {
  if (nonInteractive || !readline) {
    return defaultValue
  }

  const prompt = defaultValue ? 'Y/n' : 'y/N'
  const answer = (await readline.question(`${label} [${prompt}]: `)).trim().toLowerCase()
  if (!answer) {
    return defaultValue
  }

  return ['y', 'yes'].includes(answer)
}

async function askChoice<T extends string>(
  readline: ReturnType<typeof createInterface> | null,
  label: string,
  options: ChoiceOption<T>[],
  defaultIndex: number,
  nonInteractive: boolean
) {
  const defaultOption = options[defaultIndex] ?? options[0]
  if (nonInteractive || !readline) {
    return defaultOption.value
  }

  console.log(`\n${label}`)
  options.forEach((option, index) => {
    const marker = index === defaultIndex ? ' (recommended)' : ''
    const hint = option.hint ? ` — ${option.hint}` : ''
    console.log(`  ${index + 1}. ${option.label}${marker}${hint}`)
  })

  const answer = (await readline.question(`Choose [${defaultIndex + 1}]: `)).trim()
  if (!answer) {
    return defaultOption.value
  }

  const selectedIndex = Number(answer) - 1
  return options[selectedIndex]?.value ?? defaultOption.value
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
  readline: ReturnType<typeof createInterface> | null,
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

  return askChoice(readline, label, options, defaultIndex, nonInteractive)
}

export async function runSetupWizard(input: SetupContext) {
  const hasClaudeCode = await commandExists('claude')
  const hasOllama = await commandExists('ollama')
  const ollamaModels = await detectOllamaModels()
  const hasOpenAi = Boolean(Bun.env.OPENAI_API_KEY)
  const hasAnthropic = Boolean(Bun.env.ANTHROPIC_API_KEY)
  const hasGemini = Boolean(Bun.env.GEMINI_API_KEY)
  const availableProviders = new Set<string>(['mock'])

  if (hasClaudeCode) {
    availableProviders.add('claude-code')
  }
  if (hasOpenAi) {
    availableProviders.add('openai')
  }
  if (hasAnthropic) {
    availableProviders.add('anthropic')
  }
  if (hasGemini) {
    availableProviders.add('gemini')
  }
  if (hasOllama && ollamaModels.length > 0) {
    availableProviders.add('ollama')
  }

  const recommendedOllamaModel = selectRecommendedOllamaModel(ollamaModels)
  const readline = input.nonInteractive
    ? null
    : createInterface({
        input: process.stdin,
        output: process.stdout,
      })

  try {
    console.log('Worktree setup')
    console.log(`- Claude Code: ${hasClaudeCode ? 'detected' : 'not found'}`)
    console.log(`- Ollama: ${hasOllama ? `detected (${ollamaModels.length} models)` : 'not found'}`)
    console.log(`- OpenAI key: ${hasOpenAi ? 'detected' : 'not found'}`)
    console.log(`- Anthropic key: ${hasAnthropic ? 'detected' : 'not found'}`)
    console.log(`- Gemini key: ${hasGemini ? 'detected' : 'not found'}`)

    const plannerProvider = await chooseProviderOption(
      readline,
      'Planner provider',
      PREMIUM_PROVIDER_IDS,
      availableProviders,
      hasClaudeCode
        ? 'claude-code'
        : hasOpenAi
          ? 'openai'
          : hasAnthropic
            ? 'anthropic'
            : hasGemini
              ? 'gemini'
              : 'mock',
      input.nonInteractive
    )

    const reviewerProvider = await chooseProviderOption(
      readline,
      'Reviewer provider',
      PREMIUM_PROVIDER_IDS,
      availableProviders,
      plannerProvider,
      input.nonInteractive
    )

    const editorProvider = await chooseProviderOption(
      readline,
      'Default editor provider',
      EDITOR_PROVIDER_IDS,
      availableProviders,
      availableProviders.has('ollama') ? 'ollama' : plannerProvider,
      input.nonInteractive
    )

    let editorModel =
      providerTemplates(recommendedOllamaModel)[editorProvider]?.defaultModel ?? 'scripted-v1'
    if (editorProvider === 'ollama') {
      const modelOptions =
        ollamaModels.length > 0
          ? ollamaModels.map(
              (model): ChoiceOption<string> => ({
                label: model,
                value: model,
                hint: model === recommendedOllamaModel ? 'fast default' : undefined,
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
        readline,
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
      await askText(readline, 'Default task budget (USD)', '1.50', input.nonInteractive)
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

    console.log(`\nSaved machine profile to ${machineProfilePath()}`)
    console.log(`Planner: ${providerLabel(plannerProvider)} (${plannerModel})`)
    console.log(`Reviewer: ${providerLabel(reviewerProvider)} (${reviewerModel})`)
    console.log(`Editor: ${providerLabel(editorProvider)} (${editorModel})`)
    console.log('Next step: run `worktree init` inside a repository.')
    return profile
  } finally {
    readline?.close()
  }
}

export async function runInitWizard(repoRoot: string, input: SetupContext) {
  let profile = await loadMachineProfile()
  if (!profile) {
    console.log('No machine profile found. Starting Worktree setup first.')
    profile = await runSetupWizard(input)
  }

  const verifyCommands = await detectVerifyCommands(repoRoot)
  const readline = input.nonInteractive
    ? null
    : createInterface({
        input: process.stdin,
        output: process.stdout,
      })

  try {
    console.log('Worktree init')
    console.log(`- Repo: ${repoRoot}`)
    console.log(`- Package manager: ${inferPackageManager(repoRoot)}`)

    if (verifyCommands.length > 0) {
      console.log('- Detected verification commands:')
      verifyCommands.forEach((command) => {
        console.log(`  - ${command}`)
      })
    } else {
      console.log('- No verification commands detected from package.json scripts.')
    }

    const customVerify = await askText(
      readline,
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
      readline,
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
        readline,
        'Repo config already exists. Overwrite it with the generated setup',
        false,
        input.nonInteractive
      )
      if (!overwrite) {
        console.log('Keeping the existing repo config unchanged.')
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
      console.log(
        `- Selected daemon port: ${selectedPort} (default ${config.server.port} was already in use)`
      )
      config.server.port = selectedPort
    }

    await writeYaml(repoConfigPath, config)
    await writeYaml(repoPolicyPath, policy)
    await writeYaml(repoVerifyPath, {
      id: 'default',
      description: 'Repository verification commands generated by Worktree init',
      commands: policy.verify.commands,
    })
    await writeText(repoStateGitignorePath, '*\n!.gitignore\n')

    console.log(`\nInitialized Worktree repo config in ${path.join(repoRoot, PRIMARY_PROJECT_DIR)}`)
    console.log('You can now run `worktree run "your task"` in this repository.')
    return {
      configPath: repoConfigPath,
      policyPath: repoPolicyPath,
      verifyPath: repoVerifyPath,
    }
  } finally {
    readline?.close()
  }
}

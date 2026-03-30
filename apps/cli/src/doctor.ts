import { intro, note, outro, spinner } from '@clack/prompts'
import type { ProviderSettings } from '@worktree/shared'
import {
  fileExists,
  loadBrokerConfig,
  loadYamlFile,
  projectConfigPathExists,
  resolveProjectConfigPath,
  validatePolicy,
} from '@worktree/shared'
import { loadBrokerUrl, normalizeRepoRoot, probeBroker, repoRootFromGit } from './broker-client'
import {
  commandExists,
  inspectLocalEnvironment,
  loadMachineProfile,
  machineProfilePath,
  providerLabel,
} from './onboarding'

export type DoctorStatus = 'pass' | 'warn' | 'fail'

export interface DoctorCheck {
  id: string
  label: string
  status: DoctorStatus
  summary: string
  remediation?: string
}

export interface DoctorReport {
  repoRoot: string
  checks: DoctorCheck[]
}

function summarizeChecks(checks: DoctorCheck[]) {
  return {
    pass: checks.filter((check) => check.status === 'pass').length,
    warn: checks.filter((check) => check.status === 'warn').length,
    fail: checks.filter((check) => check.status === 'fail').length,
  }
}

export function doctorOverallStatus(checks: DoctorCheck[]): DoctorStatus {
  if (checks.some((check) => check.status === 'fail')) {
    return 'fail'
  }
  if (checks.some((check) => check.status === 'warn')) {
    return 'warn'
  }
  return 'pass'
}

function renderStatus(status: DoctorStatus) {
  if (status === 'pass') {
    return 'PASS'
  }
  if (status === 'warn') {
    return 'WARN'
  }
  return 'FAIL'
}

function providerNeedsCredential(provider: ProviderSettings | undefined) {
  return Boolean(provider?.apiKeyEnv)
}

export async function gatherDoctorReport(inputRepoRoot?: string): Promise<DoctorReport> {
  const repoRoot = normalizeRepoRoot(await repoRootFromGit(inputRepoRoot ?? process.cwd()))
  const checks: DoctorCheck[] = []

  const [gitInstalled, profile, environment] = await Promise.all([
    commandExists('git'),
    loadMachineProfile(),
    inspectLocalEnvironment(),
  ])

  checks.push({
    id: 'git',
    label: 'Git',
    status: gitInstalled ? 'pass' : 'fail',
    summary: gitInstalled ? 'Git is installed.' : 'Git is not available on PATH.',
    remediation: gitInstalled ? undefined : 'Install Git and retry `worktree doctor`.',
  })

  checks.push({
    id: 'profile',
    label: 'Machine profile',
    status: profile ? 'pass' : 'warn',
    summary: profile
      ? `Machine profile loaded from ${machineProfilePath()}.`
      : 'Machine profile not found yet.',
    remediation: profile ? undefined : 'Run `worktree onboard` to create your local profile.',
  })

  checks.push({
    id: 'claude-code',
    label: 'Claude Code',
    status: environment.hasClaudeCode ? 'pass' : 'warn',
    summary: environment.hasClaudeCode ? 'Claude Code is installed.' : 'Claude Code not found.',
    remediation: environment.hasClaudeCode
      ? undefined
      : 'Install Claude Code if you want premium planning/review from the CLI.',
  })

  checks.push({
    id: 'ollama',
    label: 'Ollama',
    status: environment.hasOllama ? 'pass' : 'warn',
    summary: environment.hasOllama
      ? `Ollama is installed with ${environment.ollamaModels.length} model(s).`
      : 'Ollama not found.',
    remediation: environment.hasOllama
      ? environment.ollamaModels.length > 0
        ? undefined
        : 'Pull a local editor model such as `ollama pull qwen2.5-coder:3b`.'
      : 'Install Ollama for the default local editing path.',
  })

  const repoConfigured = projectConfigPathExists(repoRoot, 'config.yaml')
  if (!repoConfigured) {
    checks.push({
      id: 'repo-config',
      label: 'Repo config',
      status: 'warn',
      summary: `No .worktree/config.yaml found in ${repoRoot}.`,
      remediation: 'Run `worktree onboard` in this repository to generate repo config.',
    })
    return { repoRoot, checks }
  }

  try {
    const config = await loadBrokerConfig(resolveProjectConfigPath(repoRoot, 'config.yaml'))
    checks.push({
      id: 'repo-config',
      label: 'Repo config',
      status: 'pass',
      summary: `Repo config loaded from ${resolveProjectConfigPath(repoRoot, 'config.yaml')}.`,
    })

    const policyPath = resolveProjectConfigPath(repoRoot, 'policies/default.yaml')
    if (await fileExists(policyPath)) {
      validatePolicy(await loadYamlFile(policyPath))
      checks.push({
        id: 'policy',
        label: 'Policy',
        status: 'pass',
        summary: `Policy loaded from ${policyPath}.`,
      })
    } else {
      checks.push({
        id: 'policy',
        label: 'Policy',
        status: 'warn',
        summary: 'Default repo policy is missing.',
        remediation: 'Run `worktree init` or create `.worktree/policies/default.yaml`.',
      })
    }

    const configuredProviders = new Set<string>()
    if (profile) {
      configuredProviders.add(profile.defaults.planner.provider)
      configuredProviders.add(profile.defaults.reviewer.provider)
      configuredProviders.add(profile.defaults.editor.provider)
    }

    for (const providerId of configuredProviders) {
      const provider = config.providers[providerId]
      if (!provider) {
        checks.push({
          id: `provider-${providerId}`,
          label: `${providerLabel(providerId)} config`,
          status: 'fail',
          summary: `${providerLabel(providerId)} is selected in the machine profile but missing from repo config.`,
          remediation: 'Regenerate the repo config with `worktree init`.',
        })
        continue
      }

      if (provider.kind === 'claude-code') {
        checks.push({
          id: `provider-${providerId}`,
          label: `${providerLabel(providerId)} access`,
          status: environment.hasClaudeCode ? 'pass' : 'fail',
          summary: environment.hasClaudeCode
            ? 'Claude Code command is available.'
            : 'Claude Code command is missing for the selected profile.',
          remediation: environment.hasClaudeCode
            ? undefined
            : 'Install Claude Code or switch the planner/reviewer provider in `worktree setup`.',
        })
        continue
      }

      if (provider.kind === 'ollama') {
        checks.push({
          id: `provider-${providerId}`,
          label: `${providerLabel(providerId)} access`,
          status:
            environment.hasOllama && environment.ollamaModels.includes(provider.defaultModel)
              ? 'pass'
              : environment.hasOllama
                ? 'warn'
                : 'fail',
          summary:
            environment.hasOllama && environment.ollamaModels.includes(provider.defaultModel)
              ? `Configured Ollama model ${provider.defaultModel} is installed.`
              : environment.hasOllama
                ? `Configured Ollama model ${provider.defaultModel} is not installed locally.`
                : 'Ollama is not installed for the selected editor provider.',
          remediation:
            environment.hasOllama && !environment.ollamaModels.includes(provider.defaultModel)
              ? `Run \`ollama pull ${provider.defaultModel}\` or update your editor model with \`worktree setup\`.`
              : environment.hasOllama
                ? undefined
                : 'Install Ollama or switch the editor provider in `worktree setup`.',
        })
        continue
      }

      checks.push({
        id: `provider-${providerId}`,
        label: `${providerLabel(providerId)} credentials`,
        status:
          providerNeedsCredential(provider) && provider.apiKeyEnv && !Bun.env[provider.apiKeyEnv]
            ? 'fail'
            : 'pass',
        summary:
          providerNeedsCredential(provider) && provider.apiKeyEnv && !Bun.env[provider.apiKeyEnv]
            ? `${providerLabel(providerId)} expects ${provider.apiKeyEnv}, but it is not set.`
            : `${providerLabel(providerId)} configuration looks valid.`,
        remediation:
          providerNeedsCredential(provider) && provider.apiKeyEnv && !Bun.env[provider.apiKeyEnv]
            ? `Set ${provider.apiKeyEnv} before running premium model requests.`
            : undefined,
      })
    }

    const baseUrl = await loadBrokerUrl(repoRoot)
    const health = await probeBroker(baseUrl)
    if (
      health.status === 'healthy' &&
      health.repoRoot &&
      normalizeRepoRoot(health.repoRoot) === repoRoot
    ) {
      checks.push({
        id: 'broker',
        label: 'Broker daemon',
        status: 'pass',
        summary: `Daemon is running at ${baseUrl}.`,
      })
    } else if (health.status === 'available') {
      checks.push({
        id: 'broker',
        label: 'Broker daemon',
        status: 'warn',
        summary: `Daemon is not running at ${baseUrl}.`,
        remediation: 'Run `worktree` or `bun run dev:worktreed:hot` to start the daemon.',
      })
    } else {
      checks.push({
        id: 'broker',
        label: 'Broker daemon',
        status: 'fail',
        summary: `Another service is listening on ${baseUrl}.`,
        remediation:
          'Change the Worktree port in `.worktree/config.yaml` or stop the conflicting service.',
      })
    }
  } catch (error) {
    checks.push({
      id: 'repo-config-load',
      label: 'Repo config load',
      status: 'fail',
      summary: error instanceof Error ? error.message : 'Failed to load repo config.',
      remediation: 'Fix the repo config or re-run `worktree init`.',
    })
  }

  return {
    repoRoot,
    checks,
  }
}

export async function runDoctor(inputRepoRoot?: string) {
  intro('Worktree doctor')
  const loader = spinner()
  loader.start('Inspecting your local setup')
  const report = await gatherDoctorReport(inputRepoRoot)
  loader.stop('Doctor checks complete')

  note(report.repoRoot, 'Repository')
  for (const check of report.checks) {
    const body = [check.summary, check.remediation].filter(Boolean).join('\n')
    note(body, `${renderStatus(check.status)}  ${check.label}`)
  }

  const summary = summarizeChecks(report.checks)
  outro(
    `Doctor finished with ${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail (${doctorOverallStatus(report.checks).toUpperCase()}).`
  )

  return report
}

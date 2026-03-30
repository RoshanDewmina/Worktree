#!/usr/bin/env bun
import { cancel, confirm, intro, isCancel, note, outro } from '@clack/prompts'
import { loadYamlFile, projectConfigPathExists, resolveProjectConfigPath } from '@worktree/shared'
import {
  createTask,
  ensureBrokerRunning,
  fetchTaskDetail,
  listTasks,
  loadBrokerUrl,
  postTaskAction,
  repoRootFromGit,
  subscribeToTaskEvents,
} from './broker-client'
import { runDoctor } from './doctor'
import { loadMachineProfile, runInitWizard, runOnboard, runSetupWizard } from './onboarding'
import { formatEventLine, formatTaskList, formatTaskSummary } from './output'
import { createProgram } from './program'
import { runTuiApp } from './tui/app'

function isInteractiveTerminal() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

async function defaultBudgetUsd() {
  const profile = await loadMachineProfile()
  return profile?.defaults.defaultBudgetUsd ?? 1.5
}

async function ensureRepoConfigured(repoRoot: string, nonInteractive: boolean) {
  const configPath = resolveProjectConfigPath(repoRoot, 'config.yaml')
  if (projectConfigPathExists(repoRoot, 'config.yaml')) {
    return
  }

  if (!isInteractiveTerminal() && !nonInteractive) {
    throw new Error(`Missing ${configPath}. Run \`worktree init --yes\` first.`)
  }

  note(
    `No Worktree repo config found. Starting guided repo init in ${repoRoot}.`,
    'Repo config missing'
  )
  const result = await runInitWizard(repoRoot, { nonInteractive })
  if (!result && !projectConfigPathExists(repoRoot, 'config.yaml')) {
    throw new Error('Worktree init did not create a repo config.')
  }
}

async function ensureInteractiveReady(repoRoot: string, nonInteractive: boolean) {
  const profile = await loadMachineProfile()
  if (!profile || !projectConfigPathExists(repoRoot, 'config.yaml')) {
    await runOnboard(repoRoot, { nonInteractive })
  }
}

async function loadBaseUrlForRepo(repoRoot: string, nonInteractive: boolean) {
  await ensureRepoConfigured(repoRoot, nonInteractive)
  const baseUrl = await loadBrokerUrl(repoRoot)
  await ensureBrokerRunning(repoRoot, baseUrl)
  return baseUrl
}

async function maybeHandlePausedApproval(baseUrl: string, taskId: string, nonInteractive: boolean) {
  const detail = await fetchTaskDetail(baseUrl, taskId)
  if (
    detail.task.status !== 'paused' ||
    detail.task.pendingAction?.kind !== 'review-approval' ||
    nonInteractive ||
    !isInteractiveTerminal()
  ) {
    return detail
  }

  note(formatTaskSummary(detail), 'Task paused for approval')
  const answer = await confirm({
    message: `Approve premium reviewer escalation for ${taskId}?`,
    initialValue: true,
  })

  if (isCancel(answer)) {
    cancel('Leaving the task paused for manual review.')
    return detail
  }

  if (answer) {
    await postTaskAction(baseUrl, taskId, 'approve')
    return null
  }

  await postTaskAction(baseUrl, taskId, 'reject', {
    reason: 'Rejected from interactive CLI prompt',
  })
  return await fetchTaskDetail(baseUrl, taskId)
}

async function streamTask(baseUrl: string, taskId: string, nonInteractive: boolean) {
  const unsubscribe = subscribeToTaskEvents(baseUrl, taskId, {
    onEvent: (message) => {
      console.log(
        formatEventLine({
          id: 0,
          taskId,
          type: message.type,
          payload: message.payload,
          createdAt: new Date().toISOString(),
        })
      )
    },
    onError: () => {},
  })

  try {
    while (true) {
      const detail = await fetchTaskDetail(baseUrl, taskId)
      if (['completed', 'failed', 'cancelled'].includes(detail.task.status)) {
        console.log(formatTaskSummary(detail))
        return
      }

      if (detail.task.status === 'paused') {
        const decision = await maybeHandlePausedApproval(baseUrl, taskId, nonInteractive)
        if (!decision) {
          continue
        }
        console.log(formatTaskSummary(decision))
        return
      }

      await Bun.sleep(1000)
    }
  } finally {
    unsubscribe()
  }
}

async function runCommand(
  commandInput: string,
  budget: number,
  dryRun: boolean,
  baseUrl: string,
  nonInteractive: boolean
) {
  const payload = await createTask(baseUrl, {
    prompt: commandInput,
    budgetUsd: budget,
    mode: dryRun ? 'dry-run' : 'worktree',
  })

  intro(`Submitted ${payload.task.id}`)
  await streamTask(baseUrl, payload.task.id, nonInteractive)
  outro(`Task ${payload.task.id} finished`)
}

async function statusCommand(baseUrl: string, taskId?: string) {
  if (taskId) {
    const detail = await fetchTaskDetail(baseUrl, taskId)
    console.log(formatTaskSummary(detail))
    return
  }

  const payload = await listTasks(baseUrl)
  const lines = formatTaskList(payload)
  if (lines.length === 0) {
    console.log('No tasks found.')
    return
  }
  console.log(lines.join('\n'))
}

async function launchTui(repoRoot: string, nonInteractive: boolean) {
  if (!isInteractiveTerminal()) {
    throw new Error('The Worktree TUI requires an interactive terminal.')
  }

  await ensureInteractiveReady(repoRoot, nonInteractive)
  const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)
  const profile = await loadMachineProfile()
  const policyPath = projectConfigPathExists(repoRoot, 'policies/default.yaml')
    ? resolveProjectConfigPath(repoRoot, 'policies/default.yaml')
    : undefined
  const verifyPath = projectConfigPathExists(repoRoot, 'verify/default.yaml')
    ? resolveProjectConfigPath(repoRoot, 'verify/default.yaml')
    : undefined
  const verifyCommands =
    verifyPath && (await loadYamlFile<{ commands?: string[] }>(verifyPath)).commands
      ? ((await loadYamlFile<{ commands?: string[] }>(verifyPath)).commands ?? [])
      : []

  await runTuiApp({
    repoRoot,
    baseUrl,
    defaultBudgetUsd: profile?.defaults.defaultBudgetUsd ?? 1.5,
    profile,
    settingsSummary: {
      repoConfigPath: resolveProjectConfigPath(repoRoot, 'config.yaml'),
      policyPath,
      verifyCommands,
    },
  })
}

async function main() {
  const repoRoot = await repoRootFromGit(process.cwd())

  if (Bun.argv.length <= 2) {
    await launchTui(repoRoot, false)
    return
  }

  const program = createProgram({
    onboard: async (options) => {
      await runOnboard(repoRoot, {
        nonInteractive: Boolean(options.yes) || !isInteractiveTerminal(),
      })
    },
    setup: async (options) => {
      await runSetupWizard({ nonInteractive: Boolean(options.yes) || !isInteractiveTerminal() })
    },
    init: async (options) => {
      await runInitWizard(repoRoot, {
        nonInteractive: Boolean(options.yes) || !isInteractiveTerminal(),
      })
    },
    tui: async (options) => {
      await launchTui(repoRoot, Boolean(options.yes) || !isInteractiveTerminal())
    },
    run: async (prompt, options) => {
      const nonInteractive = Boolean(options.yes) || !isInteractiveTerminal()
      const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)
      const budget = Number(options.budget ?? String(await defaultBudgetUsd()))
      await runCommand(prompt, budget, Boolean(options.dryRun), baseUrl, nonInteractive)
    },
    status: async (taskId, options) => {
      const baseUrl = await loadBaseUrlForRepo(
        repoRoot,
        Boolean(options?.yes) || !isInteractiveTerminal()
      )
      await statusCommand(baseUrl, taskId)
    },
    resume: async (taskId, options) => {
      const nonInteractive = Boolean(options?.yes) || !isInteractiveTerminal()
      const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)
      await postTaskAction(baseUrl, taskId, 'resume')
      await streamTask(baseUrl, taskId, nonInteractive)
    },
    approve: async (taskId, options) => {
      const nonInteractive = Boolean(options?.yes) || !isInteractiveTerminal()
      const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)
      await postTaskAction(baseUrl, taskId, 'approve')
      await streamTask(baseUrl, taskId, nonInteractive)
    },
    reject: async (taskId, reason, options) => {
      const baseUrl = await loadBaseUrlForRepo(
        repoRoot,
        Boolean(options?.yes) || !isInteractiveTerminal()
      )
      await postTaskAction(baseUrl, taskId, 'reject', reason ? { reason } : undefined)
      console.log(formatTaskSummary(await fetchTaskDetail(baseUrl, taskId)))
    },
    cancel: async (taskId, options) => {
      const baseUrl = await loadBaseUrlForRepo(
        repoRoot,
        Boolean(options?.yes) || !isInteractiveTerminal()
      )
      await postTaskAction(baseUrl, taskId, 'cancel')
      console.log(formatTaskSummary(await fetchTaskDetail(baseUrl, taskId)))
    },
    doctor: async () => {
      await runDoctor(repoRoot)
    },
  })

  await program.parseAsync(Bun.argv)
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})

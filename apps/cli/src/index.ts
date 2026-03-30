#!/usr/bin/env bun
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import type { TaskDetailResponse, TaskListResponse } from '@worktree/contracts'
import {
  formatUsd,
  loadBrokerConfig,
  projectConfigPathExists,
  resolveProjectConfigPath,
} from '@worktree/shared'
import { loadMachineProfile, runInitWizard, runSetupWizard } from './onboarding'

const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..')
const BROKER_ENTRYPOINT = path.join(WORKSPACE_ROOT, 'apps/brokerd/src/index.ts')
const BUN_EXECUTABLE = process.execPath || Bun.argv[0] || 'bun'
const DAEMON_EXECUTABLE = process.platform === 'win32' ? 'worktreed.exe' : 'worktreed'

async function repoRootFromGit(cwd: string) {
  const process = Bun.spawn({
    cmd: ['git', 'rev-parse', '--show-toplevel'],
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    process.exited,
  ])
  if (exitCode !== 0) {
    return cwd
  }
  return stdout.trim() || cwd
}

async function loadBrokerUrl(repoRoot: string) {
  const config = await loadBrokerConfig(resolveProjectConfigPath(repoRoot, 'config.yaml'))
  return `http://${config.server.host}:${config.server.port}`
}

function normalizeRepoRoot(repoRoot: string) {
  try {
    return realpathSync.native(repoRoot)
  } catch {
    return path.resolve(repoRoot)
  }
}

async function probeBroker(baseUrl: string) {
  try {
    const response = await fetch(`${baseUrl}/health`)
    if (!response.ok) {
      return { status: 'occupied' as const }
    }

    const payload = (await response.json()) as {
      ok?: boolean
      repoRoot?: string
    }

    if (payload.ok) {
      return {
        status: 'healthy' as const,
        repoRoot: typeof payload.repoRoot === 'string' ? payload.repoRoot : undefined,
      }
    }

    return { status: 'occupied' as const }
  } catch {
    return { status: 'available' as const }
  }
}

function resolveBrokerCommand() {
  if (process.env.WORKTREE_DAEMON_BIN) {
    return [process.env.WORKTREE_DAEMON_BIN]
  }

  const siblingDaemon = path.join(path.dirname(process.execPath), DAEMON_EXECUTABLE)
  if (existsSync(siblingDaemon)) {
    return [siblingDaemon]
  }

  return [BUN_EXECUTABLE, BROKER_ENTRYPOINT]
}

async function ensureBrokerRunning(repoRoot: string, baseUrl: string) {
  const expectedRepoRoot = normalizeRepoRoot(repoRoot)
  const initialProbe = await probeBroker(baseUrl)
  if (
    initialProbe.status === 'healthy' &&
    initialProbe.repoRoot &&
    normalizeRepoRoot(initialProbe.repoRoot) === expectedRepoRoot
  ) {
    return
  }

  if (initialProbe.status === 'healthy' || initialProbe.status === 'occupied') {
    const targetRepo =
      initialProbe.status === 'healthy' && initialProbe.repoRoot
        ? ` (serving ${initialProbe.repoRoot})`
        : ''
    throw new Error(
      `A different service is already running at ${baseUrl}${targetRepo}. Update this repo's Worktree port or stop the other daemon first.`
    )
  }

  Bun.spawn({
    cmd: resolveBrokerCommand(),
    cwd: repoRoot,
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  })

  for (let index = 0; index < 25; index += 1) {
    await Bun.sleep(250)
    const probe = await probeBroker(baseUrl)
    if (
      probe.status === 'healthy' &&
      probe.repoRoot &&
      normalizeRepoRoot(probe.repoRoot) === expectedRepoRoot
    ) {
      return
    }
  }

  throw new Error('Worktree daemon did not start in time')
}

function parseArgs(argv: string[]) {
  const [, , command = '', ...rest] = argv
  const options = new Map<string, string | boolean>()
  const positionals: string[] = []

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]
    if (token.startsWith('--')) {
      const next = rest[index + 1]
      if (!next || next.startsWith('--')) {
        options.set(token, true)
      } else {
        options.set(token, next)
        index += 1
      }
      continue
    }

    positionals.push(token)
  }

  return { command, positionals, options }
}

async function fetchTaskDetail(baseUrl: string, taskId: string) {
  const response = await fetch(`${baseUrl}/api/tasks/${taskId}`)
  if (!response.ok) {
    throw new Error(`Task ${taskId} not found`)
  }
  return (await response.json()) as TaskDetailResponse
}

async function postTaskAction(
  baseUrl: string,
  taskId: string,
  action: 'resume' | 'approve' | 'reject' | 'cancel',
  body?: Record<string, unknown>
) {
  const response = await fetch(`${baseUrl}/api/tasks/${taskId}/${action}`, {
    method: 'POST',
    headers: body
      ? {
          'content-type': 'application/json',
        }
      : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })

  if (!response.ok) {
    throw new Error(await response.text())
  }

  return (await response.json()) as { task: { id: string } }
}

function printHelp() {
  console.log('worktree onboard [--yes]')
  console.log('worktree setup [--yes]')
  console.log('worktree init [--yes]')
  console.log('worktree run "task" [--budget 1.50] [--dry-run]')
  console.log('worktree status [task-id]')
  console.log('worktree resume <task-id>')
  console.log('worktree approve <task-id>')
  console.log('worktree reject <task-id> [reason]')
  console.log('worktree cancel <task-id>')
  console.log('worktree console')
}

function printTaskDetail(detail: TaskDetailResponse) {
  const { task } = detail
  console.log(
    `${task.id}  ${task.status}  ${formatUsd(task.budget.spentCents)} / ${formatUsd(task.budget.capCents)}`
  )
  console.log(task.prompt)
  if (task.report?.summary) {
    console.log(`\n${task.report.summary}`)
  }

  if (detail.verificationResults.length > 0) {
    console.log('\nVerification')
    for (const result of detail.verificationResults) {
      console.log(`- ${result.status}  ${result.profile}  ${result.failureSummary ?? 'ok'}`)
    }
  }

  if (detail.escalationRecords.length > 0) {
    console.log('\nEscalations')
    for (const record of detail.escalationRecords) {
      console.log(`- ${record.reasonCode}  reviewer  +${formatUsd(record.additionalBudgetCents)}`)
    }
  }

  if (detail.artifacts.length > 0) {
    const summary = detail.artifacts
      .slice(-5)
      .map((artifact) => `- ${artifact.kind}  ${path.relative(process.cwd(), artifact.path)}`)
      .join('\n')
    console.log(`\nArtifacts\n${summary}`)
  }

  if (detail.task.status === 'paused') {
    console.log('\nNext actions')
    console.log(`- worktree approve ${task.id}`)
    console.log(`- worktree reject ${task.id} "reason"`)
    console.log(`- worktree resume ${task.id}`)
    console.log(`- worktree cancel ${task.id}`)
  }
}

async function streamTask(baseUrl: string, taskId: string) {
  const socket = new WebSocket(
    `${baseUrl.replace('http', 'ws')}/ws?taskId=${encodeURIComponent(taskId)}`
  )
  socket.addEventListener('message', (event) => {
    try {
      const payload = JSON.parse(String(event.data)) as {
        type: string
        payload: Record<string, unknown>
      }
      console.log(`[${payload.type}] ${JSON.stringify(payload.payload)}`)
    } catch {
      console.log(String(event.data))
    }
  })

  return new Promise<void>((resolve, reject) => {
    const poll = async () => {
      try {
        const detail = await fetchTaskDetail(baseUrl, taskId)
        if (['completed', 'failed', 'paused', 'cancelled'].includes(detail.task.status)) {
          socket.close()
          printTaskDetail(detail)
          resolve()
          return
        }
      } catch (error) {
        reject(error)
        return
      }

      setTimeout(poll, 1000)
    }

    socket.addEventListener('open', () => {
      void poll()
    })
    socket.addEventListener('error', (error) => reject(error))
  })
}

async function runCommand(commandInput: string, budget: number, dryRun: boolean, baseUrl: string) {
  const response = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      prompt: commandInput,
      budgetUsd: budget,
      mode: dryRun ? 'dry-run' : 'worktree',
    }),
  })

  if (!response.ok) {
    throw new Error(await response.text())
  }

  const payload = (await response.json()) as { task: { id: string } }
  console.log(`Submitted ${payload.task.id}`)
  await streamTask(baseUrl, payload.task.id)
}

async function statusCommand(baseUrl: string, taskId?: string) {
  if (taskId) {
    const detail = await fetchTaskDetail(baseUrl, taskId)
    printTaskDetail(detail)
    return
  }

  const response = await fetch(`${baseUrl}/api/tasks`)
  const payload = (await response.json()) as TaskListResponse
  for (const task of payload.tasks) {
    console.log(`${task.id}  ${task.status}  ${formatUsd(task.budget.spentCents)}  ${task.prompt}`)
  }
}

async function resumeCommand(baseUrl: string, taskId: string) {
  await postTaskAction(baseUrl, taskId, 'resume')
  await streamTask(baseUrl, taskId)
}

async function approveCommand(baseUrl: string, taskId: string) {
  await postTaskAction(baseUrl, taskId, 'approve')
  await streamTask(baseUrl, taskId)
}

async function rejectCommand(baseUrl: string, taskId: string, reason?: string) {
  await postTaskAction(baseUrl, taskId, 'reject', reason ? { reason } : undefined)
  const detail = await fetchTaskDetail(baseUrl, taskId)
  printTaskDetail(detail)
}

async function cancelCommand(baseUrl: string, taskId: string) {
  await postTaskAction(baseUrl, taskId, 'cancel')
  const detail = await fetchTaskDetail(baseUrl, taskId)
  printTaskDetail(detail)
}

async function interactiveConsole(baseUrl: string, defaultBudget: number) {
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  console.log('Worktree console')
  console.log('Type a prompt to submit work, or use /help for commands.')

  try {
    while (true) {
      const line = (await readline.question('worktree> ')).trim()
      if (!line) {
        continue
      }

      if (!line.startsWith('/')) {
        await runCommand(line, defaultBudget, false, baseUrl)
        continue
      }

      const [command, ...rest] = line.slice(1).split(' ')
      if (command === 'quit' || command === 'exit') {
        break
      }
      if (command === 'help') {
        console.log('/run <prompt>')
        console.log('/run --dry-run <prompt>')
        console.log(`/run --budget ${defaultBudget.toFixed(2)} <prompt>`)
        console.log('/status [task-id]')
        console.log('/resume <task-id>')
        console.log('/approve <task-id>')
        console.log('/reject <task-id> [reason]')
        console.log('/cancel <task-id>')
        console.log('/quit')
        continue
      }
      if (command === 'run') {
        let budget = defaultBudget
        let dryRun = false
        const promptParts: string[] = []
        for (let index = 0; index < rest.length; index += 1) {
          const token = rest[index]
          if (token === '--dry-run') {
            dryRun = true
            continue
          }
          if (token === '--budget') {
            budget = Number(rest[index + 1] ?? String(defaultBudget))
            index += 1
            continue
          }
          promptParts.push(token)
        }
        await runCommand(promptParts.join(' ').trim(), budget, dryRun, baseUrl)
        continue
      }
      if (command === 'status') {
        await statusCommand(baseUrl, rest[0])
        continue
      }
      if (command === 'resume') {
        await resumeCommand(baseUrl, rest[0])
        continue
      }
      if (command === 'approve') {
        await approveCommand(baseUrl, rest[0])
        continue
      }
      if (command === 'reject') {
        await rejectCommand(baseUrl, rest[0], rest.slice(1).join(' ').trim() || undefined)
        continue
      }
      if (command === 'cancel') {
        await cancelCommand(baseUrl, rest[0])
        continue
      }

      console.log(`Unknown command: /${command}`)
    }
  } finally {
    readline.close()
  }
}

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
    throw new Error(
      `Missing ${path.relative(process.cwd(), configPath)}. Run \`worktree init --yes\` first.`
    )
  }

  console.log('No Worktree repo config found. Starting guided Worktree init.')
  const result = await runInitWizard(repoRoot, { nonInteractive })
  if (!result && !projectConfigPathExists(repoRoot, 'config.yaml')) {
    throw new Error('Worktree init did not create a repo config.')
  }
}

async function loadBaseUrlForRepo(repoRoot: string, nonInteractive: boolean) {
  await ensureRepoConfigured(repoRoot, nonInteractive)
  const baseUrl = await loadBrokerUrl(repoRoot)
  await ensureBrokerRunning(repoRoot, baseUrl)
  return baseUrl
}

async function main() {
  const parsed = parseArgs(Bun.argv)
  const repoRoot = await repoRootFromGit(process.cwd())
  const nonInteractive =
    parsed.options.has('--yes') ||
    parsed.options.has('--non-interactive') ||
    !isInteractiveTerminal()
  const defaultBudget = await defaultBudgetUsd()

  if (!parsed.command) {
    const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)
    await interactiveConsole(baseUrl, defaultBudget)
    return
  }

  if (parsed.command === 'setup') {
    await runSetupWizard({ nonInteractive })
    return
  }

  if (parsed.command === 'onboard') {
    await runInitWizard(repoRoot, { nonInteractive })
    return
  }

  if (parsed.command === 'init') {
    await runInitWizard(repoRoot, { nonInteractive })
    return
  }

  if (parsed.command === 'help') {
    printHelp()
    return
  }

  const baseUrl = await loadBaseUrlForRepo(repoRoot, nonInteractive)

  if (parsed.command === 'run') {
    const prompt = parsed.positionals.join(' ').trim()
    const budget = Number(parsed.options.get('--budget') ?? String(defaultBudget))
    const dryRun = parsed.options.has('--dry-run')

    if (!prompt) {
      throw new Error('Usage: worktree run "task" [--budget 1.50] [--dry-run]')
    }

    await runCommand(prompt, budget, dryRun, baseUrl)
    return
  }

  if (parsed.command === 'status') {
    await statusCommand(baseUrl, parsed.positionals[0])
    return
  }

  if (parsed.command === 'resume') {
    const taskId = parsed.positionals[0]
    if (!taskId) {
      throw new Error('Usage: worktree resume <task-id>')
    }
    await resumeCommand(baseUrl, taskId)
    return
  }

  if (parsed.command === 'approve') {
    const taskId = parsed.positionals[0]
    if (!taskId) {
      throw new Error('Usage: worktree approve <task-id>')
    }
    await approveCommand(baseUrl, taskId)
    return
  }

  if (parsed.command === 'reject') {
    const taskId = parsed.positionals[0]
    if (!taskId) {
      throw new Error('Usage: worktree reject <task-id> [reason]')
    }
    await rejectCommand(baseUrl, taskId, parsed.positionals.slice(1).join(' ').trim() || undefined)
    return
  }

  if (parsed.command === 'cancel') {
    const taskId = parsed.positionals[0]
    if (!taskId) {
      throw new Error('Usage: worktree cancel <task-id>')
    }
    await cancelCommand(baseUrl, taskId)
    return
  }

  if (parsed.command === 'console' || parsed.command === 'interactive') {
    await interactiveConsole(baseUrl, defaultBudget)
    return
  }

  printHelp()
}

void main()

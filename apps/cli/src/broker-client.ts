import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type {
  CreateTaskResponse,
  TaskDetailResponse,
  TaskEvent,
  TaskListResponse,
} from '@worktree/contracts'
import { loadBrokerConfig, resolveProjectConfigPath } from '@worktree/shared'

const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..')
const BROKER_ENTRYPOINT = path.join(WORKSPACE_ROOT, 'apps/brokerd/src/index.ts')
const BUN_EXECUTABLE = process.execPath || Bun.argv[0] || 'bun'
const DAEMON_EXECUTABLE = process.platform === 'win32' ? 'worktreed.exe' : 'worktreed'

export interface BrokerHealth {
  status: 'healthy' | 'occupied' | 'available'
  repoRoot?: string
}

export interface BrokerEventMessage {
  type: string
  payload: Record<string, unknown>
}

export async function repoRootFromGit(cwd: string) {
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

export async function loadBrokerUrl(repoRoot: string) {
  const config = await loadBrokerConfig(resolveProjectConfigPath(repoRoot, 'config.yaml'))
  return `http://${config.server.host}:${config.server.port}`
}

export function normalizeRepoRoot(repoRoot: string) {
  try {
    return realpathSync.native(repoRoot)
  } catch {
    return path.resolve(repoRoot)
  }
}

export async function probeBroker(baseUrl: string): Promise<BrokerHealth> {
  try {
    const response = await fetch(`${baseUrl}/health`)
    if (!response.ok) {
      return { status: 'occupied' }
    }

    const payload = (await response.json()) as {
      ok?: boolean
      repoRoot?: string
    }

    if (payload.ok) {
      return {
        status: 'healthy',
        repoRoot: typeof payload.repoRoot === 'string' ? payload.repoRoot : undefined,
      }
    }

    return { status: 'occupied' }
  } catch {
    return { status: 'available' }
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

export async function ensureBrokerRunning(repoRoot: string, baseUrl: string) {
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

export async function fetchTaskDetail(baseUrl: string, taskId: string) {
  const response = await fetch(`${baseUrl}/api/tasks/${taskId}`)
  if (!response.ok) {
    throw new Error(`Task ${taskId} not found`)
  }
  return (await response.json()) as TaskDetailResponse
}

export async function listTasks(baseUrl: string) {
  const response = await fetch(`${baseUrl}/api/tasks`)
  if (!response.ok) {
    throw new Error(await response.text())
  }
  return (await response.json()) as TaskListResponse
}

export async function createTask(
  baseUrl: string,
  input: {
    prompt: string
    budgetUsd: number
    mode: 'dry-run' | 'worktree'
  }
) {
  const response = await fetch(`${baseUrl}/api/tasks`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
  })

  if (!response.ok) {
    throw new Error(await response.text())
  }

  return (await response.json()) as CreateTaskResponse
}

export async function postTaskAction(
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

export function parseBrokerEvent(data: string): BrokerEventMessage {
  return JSON.parse(data) as BrokerEventMessage
}

export function subscribeToTaskEvents(
  baseUrl: string,
  taskId: string,
  input: {
    onEvent: (event: BrokerEventMessage) => void
    onError?: (error: unknown) => void
  }
) {
  const socket = new WebSocket(
    `${baseUrl.replace('http', 'ws')}/ws?taskId=${encodeURIComponent(taskId)}`
  )

  socket.addEventListener('message', (event) => {
    try {
      input.onEvent(parseBrokerEvent(String(event.data)))
    } catch (error) {
      input.onError?.(error)
    }
  })
  socket.addEventListener('error', (error) => {
    input.onError?.(error)
  })

  return () => {
    if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
      socket.close()
    }
  }
}

export function taskEventFromRealtime(
  taskId: string,
  message: BrokerEventMessage,
  nextId: number
): TaskEvent {
  return {
    id: nextId,
    taskId,
    type: message.type,
    payload: message.payload,
    createdAt: new Date().toISOString(),
  }
}

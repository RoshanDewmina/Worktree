import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  createId,
  loadBrokerConfig,
  nowIso,
  resolveProjectConfigPath,
  resolveRepoPath,
} from '@worktree/shared'
import { ArtifactStore } from './artifacts/store'
import { createDatabase } from './db/database'
import { runMigrations } from './db/migrate'
import { BrokerRepository } from './db/repository'
import { ProviderRegistry } from './providers'
import { RealtimeHub } from './server/realtime'
import { createRouter } from './server/router'
import { TaskScheduler } from './tasks/scheduler'
import { TaskService } from './tasks/service'

async function bootstrap() {
  const repoRoot = process.cwd()
  const config = await loadBrokerConfig(resolveProjectConfigPath(repoRoot, 'config.yaml'))
  const stateRoot = resolveRepoPath(repoRoot, config.storage.stateRoot)
  const databasePath = resolveRepoPath(repoRoot, config.storage.databasePath)
  await mkdir(stateRoot, { recursive: true })
  await mkdir(path.dirname(databasePath), { recursive: true })
  const db = createDatabase(databasePath)
  await runMigrations(db)

  const repository = new BrokerRepository(db)
  const artifacts = new ArtifactStore(repoRoot, config.storage.stateRoot)
  const realtime = new RealtimeHub()
  const providers = new ProviderRegistry(config)
  const service = new TaskService(repoRoot, config, repository, artifacts, providers, realtime)
  const scheduler = new TaskScheduler(async (taskId) => {
    try {
      await service.runTask(taskId)
    } catch (error) {
      await service.handleUnexpectedTaskError(taskId, error)
      console.error(error)
    }
  })

  for (const task of service.recoverTasks()) {
    scheduler.schedule(task.id)
  }

  const router = createRouter({
    config,
    service,
    scheduler,
  })

  const server = Bun.serve<{ taskId?: string }>({
    hostname: config.server.host,
    port: config.server.port,
    fetch(request, server) {
      const url = new URL(request.url)
      if (url.pathname === '/ws') {
        const taskId = url.searchParams.get('taskId') ?? undefined
        if (server.upgrade(request, { data: { taskId } })) {
          return undefined
        }
      }

      return router(request)
    },
    websocket: {
      open(socket) {
        realtime.subscribe(socket, socket.data?.taskId)
      },
      message() {},
    },
  })

  realtime.setServer(server)

  const session = repository.getSession(repoRoot) ?? {
    id: createId('session'),
    repoRoot,
    openTaskIds: [],
    lastSeenAt: nowIso(),
  }
  repository.saveSession(session)

  console.log(
    JSON.stringify(
      {
        service: 'worktreed',
        repoRoot,
        port: config.server.port,
        pid: process.pid,
        cwd: path.relative(repoRoot, process.cwd()) || '.',
      },
      null,
      2
    )
  )
}

void bootstrap()

import type { CreateTaskRequest } from '@worktree/contracts'
import { allowedDashboardOrigins, type BrokerConfig } from '@worktree/shared'
import type { TaskScheduler } from '../tasks/scheduler'
import type { TaskService } from '../tasks/service'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
    },
  })
}

function withCors(response: Response, config: BrokerConfig, requestOrigin?: string | null) {
  const allowedOrigins = allowedDashboardOrigins(config)
  const responseOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : (allowedOrigins[0] ?? config.server.dashboardOrigin)

  response.headers.set('access-control-allow-origin', responseOrigin)
  response.headers.set('access-control-allow-methods', 'GET,POST,OPTIONS')
  response.headers.set('access-control-allow-headers', 'content-type')
  response.headers.set('vary', 'origin')
  return response
}

export function createRouter(input: {
  config: BrokerConfig
  service: TaskService
  scheduler: TaskScheduler
}) {
  return async function handleRequest(request: Request) {
    const requestOrigin = request.headers.get('origin')

    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }), input.config, requestOrigin)
    }

    const url = new URL(request.url)
    const segments = url.pathname.split('/').filter(Boolean)

    try {
      if (url.pathname === '/health') {
        return withCors(
          json({
            ok: true,
            repoRoot: input.service.getRepoRoot(),
          }),
          input.config,
          requestOrigin
        )
      }

      if (request.method === 'GET' && url.pathname === '/api/tasks') {
        return withCors(json({ tasks: input.service.listTasks() }), input.config, requestOrigin)
      }

      if (request.method === 'POST' && url.pathname === '/api/tasks') {
        const payload = (await request.json()) as CreateTaskRequest
        const task = await input.service.createTask(payload)
        input.scheduler.schedule(task.id)
        return withCors(json({ task }, 202), input.config, requestOrigin)
      }

      if (segments[0] === 'api' && segments[1] === 'tasks' && segments[2]) {
        const taskId = segments[2]

        if (request.method === 'GET' && segments.length === 3) {
          const detail = await input.service.getTaskDetail(taskId)
          return detail
            ? withCors(json(detail), input.config, requestOrigin)
            : withCors(json({ error: 'Task not found' }, 404), input.config, requestOrigin)
        }

        if (request.method === 'GET' && segments[3] === 'events') {
          const detail = await input.service.getTaskDetail(taskId)
          return detail
            ? withCors(json({ events: detail.events }), input.config, requestOrigin)
            : withCors(json({ error: 'Task not found' }, 404), input.config, requestOrigin)
        }

        if (request.method === 'POST' && segments[3] === 'resume') {
          const task = await input.service.resumeTask(taskId)
          input.scheduler.schedule(task.id)
          return withCors(json({ task }), input.config, requestOrigin)
        }

        if (request.method === 'POST' && segments[3] === 'approve') {
          const task = await input.service.approveTask(taskId)
          input.scheduler.schedule(task.id)
          return withCors(json({ task }), input.config, requestOrigin)
        }

        if (request.method === 'POST' && segments[3] === 'reject') {
          const payload = request.headers.get('content-type')?.includes('application/json')
            ? ((await request.json()) as { reason?: string })
            : undefined
          const task = await input.service.rejectTask(taskId, payload?.reason)
          return withCors(json({ task }), input.config, requestOrigin)
        }

        if (request.method === 'POST' && segments[3] === 'cancel') {
          const task = await input.service.cancelTask(taskId)
          return withCors(json({ task }), input.config, requestOrigin)
        }

        if (
          request.method === 'GET' &&
          segments[3] === 'artifacts' &&
          segments[4] &&
          segments[5] === 'content'
        ) {
          const artifact = await input.service.readArtifactText(taskId, segments[4])
          return artifact
            ? withCors(json(artifact), input.config, requestOrigin)
            : withCors(json({ error: 'Artifact not found' }, 404), input.config, requestOrigin)
        }
      }
    } catch (error) {
      return withCors(
        json(
          {
            error: error instanceof Error ? error.message : 'Unexpected error',
          },
          500
        ),
        input.config,
        requestOrigin
      )
    }

    return withCors(json({ error: 'Not found' }, 404), input.config, requestOrigin)
  }
}

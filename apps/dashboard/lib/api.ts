import type { TaskDetailResponse, TaskListResponse } from '@broker/contracts'

export function brokerBaseUrl() {
  return process.env.NEXT_PUBLIC_BROKER_URL ?? 'http://127.0.0.1:4318'
}

async function brokerFetch<T>(pathname: string) {
  const response = await fetch(`${brokerBaseUrl()}${pathname}`, {
    cache: 'no-store',
  })

  if (!response.ok) {
    throw new Error(`Broker request failed: ${response.status}`)
  }

  return (await response.json()) as T
}

export function listTasks() {
  return brokerFetch<TaskListResponse>('/api/tasks')
}

export function getTaskDetail(taskId: string) {
  return brokerFetch<TaskDetailResponse>(`/api/tasks/${taskId}`)
}

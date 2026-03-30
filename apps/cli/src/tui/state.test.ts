import { describe, expect, test } from 'bun:test'
import type { Task, TaskDetailResponse } from '@worktree/contracts'
import {
  createInitialTuiState,
  normalizeRealtimeTaskEvent,
  pendingApprovalTasks,
  tuiReducer,
} from './state'

function makeTask(id: string, status: Task['status']): Task {
  return {
    id,
    sessionId: 'session_1',
    repoRoot: '/repo',
    prompt: `task ${id}`,
    status,
    mode: 'worktree',
    policyId: 'default',
    budget: {
      currency: 'USD',
      capCents: 150,
      reservedCents: 0,
      spentCents: 0,
      estimatedRemainingCents: 150,
      byProvider: {},
      byModel: {},
      hardStop: false,
    },
    finalArtifactIds: [],
    createdAt: '2026-03-30T00:00:00.000Z',
    updatedAt: '2026-03-30T00:00:00.000Z',
  }
}

function makeDetail(task: Task): TaskDetailResponse {
  return {
    task,
    packets: [],
    verificationResults: [],
    escalationRecords: [],
    artifacts: [],
    costLedger: [],
    events: [],
  }
}

describe('tui state', () => {
  test('tracks task selection and detail loading', () => {
    const queued = makeTask('task_1', 'queued')
    const completed = makeTask('task_2', 'completed')
    let state = createInitialTuiState(1.5)

    state = tuiReducer(state, { type: 'tasks-loaded', tasks: [queued, completed] })
    expect(state.tasks).toHaveLength(2)

    state = tuiReducer(state, { type: 'select-task', index: 1 })
    expect(state.selectedTaskId).toBe('task_2')

    state = tuiReducer(state, { type: 'task-detail-loaded', detail: makeDetail(completed) })
    expect(state.taskDetails.task_2?.task.id).toBe('task_2')
  })

  test('collects pending approval tasks', () => {
    const paused = {
      ...makeTask('task_3', 'paused'),
      pendingAction: {
        kind: 'review-approval' as const,
      },
    }
    const completed = makeTask('task_4', 'completed')
    expect(pendingApprovalTasks([paused, completed]).map((task) => task.id)).toEqual(['task_3'])
  })

  test('normalizes realtime broker events for reducer use', () => {
    const event = normalizeRealtimeTaskEvent(
      'task_5',
      {
        type: 'task.updated',
        payload: {
          status: 'verifying',
        },
      },
      42
    )

    expect(event).toMatchObject({
      id: 42,
      taskId: 'task_5',
      type: 'task.updated',
      payload: {
        status: 'verifying',
      },
    })
  })
})

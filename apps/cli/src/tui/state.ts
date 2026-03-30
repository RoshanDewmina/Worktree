import type { Task, TaskDetailResponse, TaskEvent } from '@worktree/contracts'
import type { BrokerEventMessage } from '../broker-client'

export const TUI_VIEWS = [
  'home',
  'new-task',
  'active-task',
  'task-detail',
  'approvals',
  'settings',
] as const

export type TUIView = (typeof TUI_VIEWS)[number]
export type ComposerField = 'prompt' | 'budget'

export interface ComposerState {
  prompt: string
  budgetInput: string
  dryRun: boolean
  focusedField: ComposerField
}

export interface TUIState {
  view: TUIView
  tasks: Task[]
  selectedTaskIndex: number
  selectedApprovalIndex: number
  selectedTaskId?: string
  taskDetails: Record<string, TaskDetailResponse>
  brokerStatus: 'checking' | 'healthy' | 'error'
  brokerMessage: string
  composer: ComposerState
  statusMessage?: string
  isSubmitting: boolean
}

export type TUIAction =
  | { type: 'set-view'; view: TUIView }
  | { type: 'tasks-loaded'; tasks: Task[] }
  | { type: 'task-detail-loaded'; detail: TaskDetailResponse }
  | { type: 'select-task'; index: number }
  | { type: 'move-task-selection'; delta: number }
  | { type: 'move-approval-selection'; delta: number }
  | { type: 'set-broker-status'; status: TUIState['brokerStatus']; message: string }
  | { type: 'composer-focus'; field: ComposerField }
  | { type: 'composer-insert'; value: string }
  | { type: 'composer-backspace' }
  | { type: 'composer-toggle-dry-run' }
  | { type: 'composer-set-budget'; value: string }
  | { type: 'submit-start' }
  | { type: 'submit-finish'; taskId?: string; message: string }
  | { type: 'set-status-message'; message?: string }
  | { type: 'event-received'; taskId: string; event: TaskEvent }

export function createInitialTuiState(defaultBudgetUsd: number): TUIState {
  return {
    view: 'home',
    tasks: [],
    selectedTaskIndex: 0,
    selectedApprovalIndex: 0,
    taskDetails: {},
    brokerStatus: 'checking',
    brokerMessage: 'Checking daemon',
    composer: {
      prompt: '',
      budgetInput: defaultBudgetUsd.toFixed(2),
      dryRun: false,
      focusedField: 'prompt',
    },
    isSubmitting: false,
  }
}

function clampIndex(index: number, length: number) {
  if (length <= 0) {
    return 0
  }
  return Math.max(0, Math.min(length - 1, index))
}

export function pendingApprovalTasks(tasks: Task[]) {
  return tasks.filter(
    (task) => task.status === 'paused' && task.pendingAction?.kind === 'review-approval'
  )
}

export function selectedTaskFromState(state: TUIState) {
  const fromExplicit = state.selectedTaskId
    ? state.tasks.find((task) => task.id === state.selectedTaskId)
    : undefined
  if (fromExplicit) {
    return fromExplicit
  }
  return state.tasks[state.selectedTaskIndex]
}

export function taskEventsForDetail(detail: TaskDetailResponse) {
  return detail.events
}

export function normalizeRealtimeTaskEvent(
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

export function tuiReducer(state: TUIState, action: TUIAction): TUIState {
  switch (action.type) {
    case 'set-view':
      return {
        ...state,
        view: action.view,
        statusMessage:
          action.view === 'new-task'
            ? 'Compose a task and press Enter to submit.'
            : state.statusMessage,
      }
    case 'tasks-loaded': {
      const selectedTaskId = state.selectedTaskId
      const selectedTaskIndex = selectedTaskId
        ? Math.max(
            0,
            action.tasks.findIndex((task) => task.id === selectedTaskId)
          )
        : clampIndex(state.selectedTaskIndex, action.tasks.length)
      const approvalCount = pendingApprovalTasks(action.tasks).length
      return {
        ...state,
        tasks: action.tasks,
        selectedTaskIndex,
        selectedApprovalIndex: clampIndex(state.selectedApprovalIndex, approvalCount),
      }
    }
    case 'task-detail-loaded':
      return {
        ...state,
        selectedTaskId: action.detail.task.id,
        taskDetails: {
          ...state.taskDetails,
          [action.detail.task.id]: action.detail,
        },
      }
    case 'select-task': {
      const task = state.tasks[action.index]
      return {
        ...state,
        selectedTaskIndex: clampIndex(action.index, state.tasks.length),
        selectedTaskId: task?.id,
      }
    }
    case 'move-task-selection':
      return {
        ...state,
        selectedTaskIndex: clampIndex(state.selectedTaskIndex + action.delta, state.tasks.length),
        selectedTaskId:
          state.tasks[clampIndex(state.selectedTaskIndex + action.delta, state.tasks.length)]?.id,
      }
    case 'move-approval-selection': {
      const approvals = pendingApprovalTasks(state.tasks)
      return {
        ...state,
        selectedApprovalIndex: clampIndex(
          state.selectedApprovalIndex + action.delta,
          approvals.length
        ),
      }
    }
    case 'set-broker-status':
      return {
        ...state,
        brokerStatus: action.status,
        brokerMessage: action.message,
      }
    case 'composer-focus':
      return {
        ...state,
        composer: {
          ...state.composer,
          focusedField: action.field,
        },
      }
    case 'composer-insert':
      return {
        ...state,
        composer: {
          ...state.composer,
          [state.composer.focusedField === 'prompt' ? 'prompt' : 'budgetInput']:
            state.composer.focusedField === 'prompt'
              ? `${state.composer.prompt}${action.value}`
              : `${state.composer.budgetInput}${action.value}`,
        },
      }
    case 'composer-backspace':
      return {
        ...state,
        composer: {
          ...state.composer,
          prompt:
            state.composer.focusedField === 'prompt'
              ? state.composer.prompt.slice(0, -1)
              : state.composer.prompt,
          budgetInput:
            state.composer.focusedField === 'budget'
              ? state.composer.budgetInput.slice(0, -1)
              : state.composer.budgetInput,
        },
      }
    case 'composer-toggle-dry-run':
      return {
        ...state,
        composer: {
          ...state.composer,
          dryRun: !state.composer.dryRun,
        },
      }
    case 'composer-set-budget':
      return {
        ...state,
        composer: {
          ...state.composer,
          budgetInput: action.value,
        },
      }
    case 'submit-start':
      return {
        ...state,
        isSubmitting: true,
        statusMessage: 'Submitting task…',
      }
    case 'submit-finish':
      return {
        ...state,
        isSubmitting: false,
        view: action.taskId ? 'active-task' : state.view,
        selectedTaskId: action.taskId ?? state.selectedTaskId,
        statusMessage: action.message,
        composer: action.taskId
          ? {
              ...state.composer,
              prompt: '',
            }
          : state.composer,
      }
    case 'set-status-message':
      return {
        ...state,
        statusMessage: action.message,
      }
    case 'event-received': {
      const current = state.taskDetails[action.taskId]
      if (!current) {
        return state
      }
      return {
        ...state,
        taskDetails: {
          ...state.taskDetails,
          [action.taskId]: {
            ...current,
            events: [...current.events, action.event],
          },
        },
      }
    }
    default:
      return state
  }
}

import type { Task } from '@worktree/contracts'
import { formatUsd } from '@worktree/shared'
import { Box, Newline, render, Text, useApp, useInput } from 'ink'
import { type ReactNode, useEffect, useEffectEvent, useMemo, useReducer } from 'react'
import {
  createTask,
  fetchTaskDetail,
  listTasks,
  postTaskAction,
  probeBroker,
  subscribeToTaskEvents,
} from '../broker-client'
import type { MachineProfile } from '../onboarding'
import { formatEventLine } from '../output'
import {
  createInitialTuiState,
  normalizeRealtimeTaskEvent,
  pendingApprovalTasks,
  selectedTaskFromState,
  type TUIView,
  tuiReducer,
} from './state'

interface TuiOptions {
  repoRoot: string
  baseUrl: string
  defaultBudgetUsd: number
  profile: MachineProfile | null
  settingsSummary: {
    repoConfigPath: string
    policyPath?: string
    verifyCommands: string[]
  }
}

const NAV_ITEMS: Array<{ id: TUIView; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'new-task', label: 'New Task' },
  { id: 'active-task', label: 'Active Task' },
  { id: 'task-detail', label: 'Task Detail' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'settings', label: 'Settings' },
]

function countByStatus(tasks: Task[]) {
  return tasks.reduce(
    (accumulator, task) => {
      accumulator[task.status] = (accumulator[task.status] ?? 0) + 1
      return accumulator
    },
    {} as Record<string, number>
  )
}

function sortedTasks(tasks: Task[]) {
  return [...tasks].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function FieldLabel(props: { label: string; focused?: boolean }) {
  return (
    <Text color={props.focused ? 'cyan' : 'gray'}>
      {props.focused ? '› ' : '  '}
      {props.label}
    </Text>
  )
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" padding={1} marginBottom={1}>
      <Text bold>{props.title}</Text>
      <Box marginTop={1} flexDirection="column">
        {props.children}
      </Box>
    </Box>
  )
}

function TaskList(props: { tasks: Task[]; selectedTaskId?: string; emptyLabel: string }) {
  if (props.tasks.length === 0) {
    return <Text color="gray">{props.emptyLabel}</Text>
  }

  return (
    <>
      {props.tasks.map((task) => (
        <Text key={task.id} color={props.selectedTaskId === task.id ? 'cyan' : undefined}>
          {props.selectedTaskId === task.id ? '› ' : '  '}
          {task.status.padEnd(10)} {formatUsd(task.budget.spentCents).padEnd(6)} {task.prompt}
        </Text>
      ))}
    </>
  )
}

function ApprovalHotkeys() {
  return <Text color="gray">Hotkeys: y approve, n reject, Enter inspect, q back</Text>
}

function WorktreeTui(props: TuiOptions & { onExit: () => void }) {
  const { exit } = useApp()
  const [state, dispatch] = useReducer(tuiReducer, createInitialTuiState(props.defaultBudgetUsd))

  const selectedTask = selectedTaskFromState(state)
  const selectedDetail = selectedTask ? state.taskDetails[selectedTask.id] : undefined
  const approvals = pendingApprovalTasks(state.tasks)
  const selectedApproval = approvals[state.selectedApprovalIndex]

  const refreshAll = useEffectEvent(async () => {
    try {
      const [health, payload] = await Promise.all([
        probeBroker(props.baseUrl),
        listTasks(props.baseUrl),
      ])
      dispatch({
        type: 'set-broker-status',
        status:
          health.status === 'healthy'
            ? 'healthy'
            : health.status === 'available'
              ? 'error'
              : 'error',
        message:
          health.status === 'healthy'
            ? `Connected to ${props.baseUrl}`
            : health.status === 'available'
              ? `Daemon unavailable at ${props.baseUrl}`
              : `Conflicting service on ${props.baseUrl}`,
      })
      dispatch({ type: 'tasks-loaded', tasks: sortedTasks(payload.tasks) })
    } catch (error) {
      dispatch({
        type: 'set-broker-status',
        status: 'error',
        message: error instanceof Error ? error.message : 'Unable to load broker state',
      })
    }
  })

  const refreshDetail = useEffectEvent(async (taskId: string) => {
    try {
      const detail = await fetchTaskDetail(props.baseUrl, taskId)
      dispatch({ type: 'task-detail-loaded', detail })
    } catch (error) {
      dispatch({
        type: 'set-status-message',
        message: error instanceof Error ? error.message : 'Unable to refresh task detail',
      })
    }
  })

  useEffect(() => {
    void refreshAll()
    const interval = setInterval(() => {
      void refreshAll()
    }, 2_500)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    if (!selectedTask?.id) {
      return
    }
    void refreshDetail(selectedTask.id)
    const interval = setInterval(() => {
      void refreshDetail(selectedTask.id)
    }, 2_000)
    return () => clearInterval(interval)
  }, [selectedTask?.id])

  useEffect(() => {
    if (!selectedTask?.id) {
      return
    }
    let nextId = (selectedDetail?.events.at(-1)?.id ?? 0) + 1
    return subscribeToTaskEvents(props.baseUrl, selectedTask.id, {
      onEvent: (message) => {
        const event = normalizeRealtimeTaskEvent(selectedTask.id, message, nextId++)
        dispatch({ type: 'event-received', taskId: selectedTask.id, event })
        dispatch({ type: 'set-status-message', message: `Live event: ${message.type}` })
      },
      onError: () => {},
    })
  }, [props.baseUrl, selectedTask?.id, selectedDetail?.events])

  const submitTask = async () => {
    const budget = Number(state.composer.budgetInput)
    if (!state.composer.prompt.trim()) {
      dispatch({ type: 'set-status-message', message: 'Add a prompt before submitting.' })
      return
    }
    if (!Number.isFinite(budget) || budget <= 0) {
      dispatch({ type: 'set-status-message', message: 'Budget must be a positive number.' })
      return
    }

    dispatch({ type: 'submit-start' })
    try {
      const response = await createTask(props.baseUrl, {
        prompt: state.composer.prompt.trim(),
        budgetUsd: budget,
        mode: state.composer.dryRun ? 'dry-run' : 'worktree',
      })
      dispatch({
        type: 'submit-finish',
        taskId: response.task.id,
        message: `Submitted ${response.task.id}`,
      })
      await refreshAll()
      await refreshDetail(response.task.id)
    } catch (error) {
      dispatch({
        type: 'submit-finish',
        message: error instanceof Error ? error.message : 'Failed to submit task',
      })
    }
  }

  const approveTask = async (taskId: string) => {
    await postTaskAction(props.baseUrl, taskId, 'approve')
    dispatch({ type: 'set-status-message', message: `Approved ${taskId}` })
    await refreshAll()
    await refreshDetail(taskId)
  }

  const rejectTask = async (taskId: string) => {
    await postTaskAction(props.baseUrl, taskId, 'reject', {
      reason: 'Rejected from Worktree TUI',
    })
    dispatch({ type: 'set-status-message', message: `Rejected ${taskId}` })
    await refreshAll()
    await refreshDetail(taskId)
  }

  const nextView = (delta: number) => {
    const currentIndex = NAV_ITEMS.findIndex((item) => item.id === state.view)
    const nextIndex = (currentIndex + delta + NAV_ITEMS.length) % NAV_ITEMS.length
    dispatch({ type: 'set-view', view: NAV_ITEMS[nextIndex]?.id ?? 'home' })
  }

  useInput((input, key) => {
    if (input === 'q') {
      if (state.view === 'home') {
        props.onExit()
        exit()
        return
      }
      dispatch({ type: 'set-view', view: 'home' })
      return
    }

    if (input === 'r') {
      dispatch({ type: 'set-status-message', message: 'Refreshing data…' })
      void refreshAll()
      return
    }

    if (key.leftArrow || input === 'h') {
      nextView(-1)
      return
    }

    if (key.rightArrow || input === 'l') {
      nextView(1)
      return
    }

    if (state.view === 'new-task') {
      if (key.upArrow || input === 'k') {
        dispatch({ type: 'composer-focus', field: 'prompt' })
        return
      }
      if (key.downArrow || input === 'j' || key.tab) {
        dispatch({
          type: 'composer-focus',
          field: state.composer.focusedField === 'prompt' ? 'budget' : 'prompt',
        })
        return
      }
      if (key.return) {
        if (state.composer.focusedField === 'prompt') {
          dispatch({ type: 'composer-focus', field: 'budget' })
          return
        }
        void submitTask()
        return
      }
      if (key.backspace || key.delete) {
        dispatch({ type: 'composer-backspace' })
        return
      }
      if (key.ctrl && input === 'd') {
        dispatch({ type: 'composer-toggle-dry-run' })
        return
      }
      if (input.length > 0 && !key.ctrl && !key.meta) {
        if (state.composer.focusedField === 'budget' && !/[0-9.]/.test(input)) {
          return
        }
        dispatch({ type: 'composer-insert', value: input })
      }
      return
    }

    if (state.view === 'approvals') {
      if (key.upArrow || input === 'k') {
        dispatch({ type: 'move-approval-selection', delta: -1 })
        return
      }
      if (key.downArrow || input === 'j') {
        dispatch({ type: 'move-approval-selection', delta: 1 })
        return
      }
      if (key.return && selectedApproval) {
        dispatch({
          type: 'select-task',
          index: state.tasks.findIndex((task) => task.id === selectedApproval.id),
        })
        dispatch({ type: 'set-view', view: 'task-detail' })
        return
      }
      if (input === 'y' && selectedApproval) {
        void approveTask(selectedApproval.id)
        return
      }
      if (input === 'n' && selectedApproval) {
        void rejectTask(selectedApproval.id)
      }
      return
    }

    if (key.upArrow || input === 'k') {
      dispatch({ type: 'move-task-selection', delta: -1 })
      return
    }

    if (key.downArrow || input === 'j') {
      dispatch({ type: 'move-task-selection', delta: 1 })
      return
    }

    if (input === 'n' && state.view === 'home') {
      dispatch({ type: 'set-view', view: 'new-task' })
      return
    }

    if (key.return && selectedTask) {
      dispatch({ type: 'set-view', view: 'task-detail' })
      return
    }

    if (
      input === 'y' &&
      selectedTask?.status === 'paused' &&
      selectedTask.pendingAction?.kind === 'review-approval'
    ) {
      void approveTask(selectedTask.id)
      return
    }

    if (
      input === 'n' &&
      selectedTask?.status === 'paused' &&
      selectedTask.pendingAction?.kind === 'review-approval'
    ) {
      void rejectTask(selectedTask.id)
    }
  })

  const taskCounts = useMemo(() => countByStatus(state.tasks), [state.tasks])
  const recentEvents = selectedDetail?.events.slice(-8) ?? []

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" marginBottom={1}>
        <Text bold color="cyan">
          Worktree
        </Text>
        <Text color={state.brokerStatus === 'healthy' ? 'green' : 'yellow'}>
          {state.brokerMessage}
        </Text>
      </Box>

      <Box>
        <Box width={24} flexDirection="column" marginRight={2}>
          <Section title="Navigation">
            {NAV_ITEMS.map((item) => (
              <Text key={item.id} color={state.view === item.id ? 'cyan' : undefined}>
                {state.view === item.id ? '› ' : '  '}
                {item.label}
              </Text>
            ))}
          </Section>
          <Section title="Repo">
            <Text>{props.repoRoot}</Text>
          </Section>
          <Section title="Hotkeys">
            <Text>←/→ or h/l switch views</Text>
            <Text>↑/↓ or j/k move selection</Text>
            <Text>Enter open or submit</Text>
            <Text>q back or quit</Text>
            <Text>r refresh</Text>
          </Section>
        </Box>

        <Box flexGrow={1} flexDirection="column">
          {state.view === 'home' ? (
            <>
              <Section title="Overview">
                <Text>{state.tasks.length} tracked tasks</Text>
                <Text>{taskCounts.completed ?? 0} completed</Text>
                <Text>{taskCounts.paused ?? 0} paused</Text>
                <Text>{approvals.length} pending approvals</Text>
                <Text color="gray">Press n to start a new task.</Text>
              </Section>
              <Section title="Recent Tasks">
                <TaskList
                  tasks={state.tasks.slice(0, 8)}
                  selectedTaskId={selectedTask?.id}
                  emptyLabel="No tasks yet. Use the New Task view to create one."
                />
              </Section>
            </>
          ) : null}

          {state.view === 'new-task' ? (
            <>
              <Section title="Compose Task">
                <FieldLabel label="Prompt" focused={state.composer.focusedField === 'prompt'} />
                <Text>{state.composer.prompt || 'Type the task prompt here'}</Text>
                <Newline />
                <FieldLabel
                  label="Budget (USD)"
                  focused={state.composer.focusedField === 'budget'}
                />
                <Text>{state.composer.budgetInput}</Text>
                <Newline />
                <Text>Dry run: {state.composer.dryRun ? 'Yes' : 'No'} (Ctrl+D to toggle)</Text>
                <Text color="gray">Enter moves to budget, then submits. q returns home.</Text>
              </Section>
              <Section title="Routing Preview">
                <Text>
                  Planner: {props.profile?.defaults.planner.provider ?? 'unconfigured'} /{' '}
                  {props.profile?.defaults.planner.model ?? 'n/a'}
                </Text>
                <Text>
                  Editor: {props.profile?.defaults.editor.provider ?? 'unconfigured'} /{' '}
                  {props.profile?.defaults.editor.model ?? 'n/a'}
                </Text>
                <Text>
                  Reviewer: {props.profile?.defaults.reviewer.provider ?? 'unconfigured'} /{' '}
                  {props.profile?.defaults.reviewer.model ?? 'n/a'}
                </Text>
              </Section>
            </>
          ) : null}

          {state.view === 'active-task' ? (
            <>
              <Section title="Current Task">
                {selectedTask ? (
                  <>
                    <Text>{selectedTask.prompt}</Text>
                    <Text>Status: {selectedTask.status}</Text>
                    <Text>
                      Budget: {formatUsd(selectedTask.budget.spentCents)} /{' '}
                      {formatUsd(selectedTask.budget.capCents)}
                    </Text>
                    <Text>Mode: {selectedTask.mode}</Text>
                  </>
                ) : (
                  <Text color="gray">Select or create a task first.</Text>
                )}
              </Section>
              <Section title="Live Timeline">
                {recentEvents.length > 0 ? (
                  recentEvents.map((event) => (
                    <Text key={`${event.id}-${event.type}`}>{formatEventLine(event)}</Text>
                  ))
                ) : (
                  <Text color="gray">No live events yet.</Text>
                )}
              </Section>
            </>
          ) : null}

          {state.view === 'task-detail' ? (
            <>
              <Section title="Task Detail">
                {selectedDetail ? (
                  <>
                    <Text>{selectedDetail.task.prompt}</Text>
                    <Text>Status: {selectedDetail.task.status}</Text>
                    <Text>Current step: {selectedDetail.task.currentStep ?? 'n/a'}</Text>
                    <Text>Artifacts: {selectedDetail.artifacts.length}</Text>
                    <Text>Verification runs: {selectedDetail.verificationResults.length}</Text>
                    <Text>Escalations: {selectedDetail.escalationRecords.length}</Text>
                  </>
                ) : (
                  <Text color="gray">Select a task to inspect its plan and artifacts.</Text>
                )}
              </Section>
              <Section title="Plan / Packets">
                {selectedDetail?.task.plan ? (
                  <>
                    <Text>{selectedDetail.task.plan.summary}</Text>
                    {selectedDetail.task.plan.packets.slice(0, 4).map((packet) => (
                      <Text
                        key={`${packet.goal}-${packet.fileScope.include.join(',')}-${packet.fileScope.maxFiles}`}
                      >
                        - {packet.goal}
                      </Text>
                    ))}
                  </>
                ) : (
                  <Text color="gray">No plan available yet.</Text>
                )}
              </Section>
              <Section title="Verification / Artifacts">
                {selectedDetail ? (
                  <>
                    {selectedDetail.verificationResults.slice(-3).map((result) => (
                      <Text key={result.id}>
                        {result.status} {result.profile} {result.failureSummary ?? 'ok'}
                      </Text>
                    ))}
                    {selectedDetail.artifacts.slice(-4).map((artifact) => (
                      <Text key={artifact.id}>
                        {artifact.kind} {artifact.path}
                      </Text>
                    ))}
                  </>
                ) : (
                  <Text color="gray">No verification detail loaded.</Text>
                )}
              </Section>
            </>
          ) : null}

          {state.view === 'approvals' ? (
            <>
              <Section title="Pending Approvals">
                {approvals.length > 0 ? (
                  approvals.map((task, index) => (
                    <Text
                      key={task.id}
                      color={index === state.selectedApprovalIndex ? 'cyan' : undefined}
                    >
                      {index === state.selectedApprovalIndex ? '› ' : '  '}
                      {task.id} {task.prompt}
                    </Text>
                  ))
                ) : (
                  <Text color="gray">No pending approvals right now.</Text>
                )}
              </Section>
              <Section title="Approval Detail">
                {selectedApproval ? (
                  <>
                    <Text>{selectedApproval.prompt}</Text>
                    <Text>
                      Budget: {formatUsd(selectedApproval.budget.spentCents)} /{' '}
                      {formatUsd(selectedApproval.budget.capCents)}
                    </Text>
                    <Text>Current step: {selectedApproval.currentStep ?? 'paused'}</Text>
                    <ApprovalHotkeys />
                  </>
                ) : (
                  <Text color="gray">All clear.</Text>
                )}
              </Section>
            </>
          ) : null}

          {state.view === 'settings' ? (
            <>
              <Section title="Machine Defaults">
                <Text>
                  Planner: {props.profile?.defaults.planner.provider ?? 'n/a'} /{' '}
                  {props.profile?.defaults.planner.model ?? 'n/a'}
                </Text>
                <Text>
                  Editor: {props.profile?.defaults.editor.provider ?? 'n/a'} /{' '}
                  {props.profile?.defaults.editor.model ?? 'n/a'}
                </Text>
                <Text>
                  Reviewer: {props.profile?.defaults.reviewer.provider ?? 'n/a'} /{' '}
                  {props.profile?.defaults.reviewer.model ?? 'n/a'}
                </Text>
                <Text>
                  Default budget: ${props.profile?.defaults.defaultBudgetUsd.toFixed(2) ?? 'n/a'}
                </Text>
              </Section>
              <Section title="Repo Settings">
                <Text>Broker URL: {props.baseUrl}</Text>
                <Text>Repo config: {props.settingsSummary.repoConfigPath}</Text>
                <Text>Policy: {props.settingsSummary.policyPath ?? 'Not found'}</Text>
                <Text>Verify commands: {props.settingsSummary.verifyCommands.length}</Text>
              </Section>
            </>
          ) : null}
        </Box>
      </Box>

      {state.statusMessage ? (
        <Box marginTop={1}>
          <Text color="gray">{state.statusMessage}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

export async function runTuiApp(options: TuiOptions) {
  return new Promise<void>((resolve) => {
    render(<WorktreeTui {...options} onExit={resolve} />)
  })
}

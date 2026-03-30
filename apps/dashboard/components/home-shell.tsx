'use client'

import type { Task, TaskListResponse } from '@worktree/contracts'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition, useDeferredValue, useEffect, useEffectEvent, useState } from 'react'
import { useBrokerUrl } from '../lib/broker-url'

interface HomeShellProps {
  defaultBrokerUrl: string
}

type FilterValue = 'all' | 'active' | 'paused' | 'completed' | 'failed'

const terminalStatuses = new Set(['completed', 'failed', 'cancelled'])
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function formatUsd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`
}

function matchesFilter(task: Task, filter: FilterValue) {
  if (filter === 'all') {
    return true
  }

  if (filter === 'active') {
    return !terminalStatuses.has(task.status) && task.status !== 'paused'
  }

  return task.status === filter
}

export function HomeShell({ defaultBrokerUrl }: HomeShellProps) {
  const router = useRouter()
  const [tasks, setTasks] = useState<Task[]>([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterValue>('all')
  const [draftPrompt, setDraftPrompt] = useState('')
  const [budgetUsd, setBudgetUsd] = useState('1.50')
  const [dryRun, setDryRun] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [connectionState, setConnectionState] = useState<'live' | 'degraded'>('live')
  const [brokerUrlError, setBrokerUrlError] = useState<string | null>(null)
  const deferredQuery = useDeferredValue(query)
  const {
    brokerUrl,
    draftBrokerUrl,
    setDraftBrokerUrl,
    saveBrokerUrl,
    resetBrokerUrl,
    usingCustomBrokerUrl,
    defaultBrokerUrl: resolvedDefaultBrokerUrl,
  } = useBrokerUrl(defaultBrokerUrl)

  const refresh = useEffectEvent(async () => {
    try {
      const response = await fetch(`${brokerUrl}/api/tasks`, {
        cache: 'no-store',
      })
      if (!response.ok) {
        throw new Error('Worktree refresh failed')
      }
      const payload = (await response.json()) as TaskListResponse
      startTransition(() => {
        setTasks(payload.tasks)
        setConnectionState('live')
      })
    } catch {
      startTransition(() => {
        setConnectionState('degraded')
      })
    }
  })

  const submitTask = useEffectEvent(async () => {
    const prompt = draftPrompt.trim()
    if (!prompt) {
      setSubmitError('Enter a task prompt before starting a run.')
      return
    }

    const parsedBudget = Number(budgetUsd)
    if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
      setSubmitError('Budget must be a positive USD amount.')
      return
    }

    setSubmitting(true)
    setSubmitError(null)

    try {
      const response = await fetch(`${brokerUrl}/api/tasks`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          prompt,
          budgetUsd: parsedBudget,
          mode: dryRun ? 'dry-run' : 'worktree',
        }),
      })

      if (!response.ok) {
        throw new Error(await response.text())
      }

      const payload = (await response.json()) as { task: { id: string } }
      startTransition(() => {
        setDraftPrompt('')
      })
      void refresh()
      router.push(`/tasks/${payload.task.id}`)
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Task submission failed')
    } finally {
      setSubmitting(false)
    }
  })

  const updateBrokerUrl = useEffectEvent(() => {
    try {
      new URL(draftBrokerUrl)
      setBrokerUrlError(null)
      saveBrokerUrl()
    } catch {
      setBrokerUrlError('Enter a valid Worktree URL, for example http://127.0.0.1:4318.')
    }
  })

  useEffect(() => {
    void refresh()
    const socket = new WebSocket(`${brokerUrl.replace('http', 'ws')}/ws`)
    socket.addEventListener('message', () => {
      void refresh()
    })
    socket.addEventListener('open', () => {
      setConnectionState('live')
    })
    socket.addEventListener('close', () => {
      setConnectionState('degraded')
    })

    const interval = window.setInterval(() => {
      void refresh()
    }, 5000)

    return () => {
      window.clearInterval(interval)
      socket.close()
    }
  }, [brokerUrl])

  const normalizedQuery = deferredQuery.trim().toLowerCase()
  const visibleTasks = tasks.filter((task) => {
    if (!matchesFilter(task, filter)) {
      return false
    }

    if (!normalizedQuery) {
      return true
    }

    return [task.prompt, task.status, task.currentStep ?? '', task.id]
      .join(' ')
      .toLowerCase()
      .includes(normalizedQuery)
  })

  const activeTasks = tasks.filter(
    (task) => !terminalStatuses.has(task.status) && task.status !== 'paused'
  )
  const pausedTasks = tasks.filter((task) => task.status === 'paused')
  const completedTasks = tasks.filter((task) => task.status === 'completed')
  const failedTasks = tasks.filter((task) => task.status === 'failed')
  const terminalTasks = tasks.filter((task) => terminalStatuses.has(task.status))
  const successRate = terminalTasks.length
    ? Math.round((completedTasks.length / terminalTasks.length) * 100)
    : 0
  const totalSpendCents = tasks.reduce((sum, task) => sum + task.budget.spentCents, 0)
  const averageSpendCents = tasks.length ? Math.round(totalSpendCents / tasks.length) : 0

  return (
    <main className="home-shell">
      <section className="hero-grid">
        <div className="hero-copy">
          <p className="eyebrow">Local Worktree</p>
          <h1>Budget-governed coding runs with explicit escalation and repo-owned evidence.</h1>
          <p className="hero-lede">
            Start tasks, watch live verifier output, inspect diffs, and approve premium recovery
            only when the local loop cannot finish safely.
          </p>
          <div className="hero-trust">
            <span>Planner decides</span>
            <span>Local editor executes</span>
            <span>Verification gates spend</span>
          </div>
        </div>

        <div className="composer-panel">
          <div className="composer-head">
            <div>
              <p className="eyebrow">Launch Task</p>
              <h2>Start from the dashboard</h2>
            </div>
            <span className={`status-pill status-pill-${connectionState}`}>
              {connectionState === 'live' ? 'worktree live' : 'refresh retrying'}
            </span>
          </div>

          <label className="field-block">
            <span>Task prompt</span>
            <textarea
              rows={5}
              value={draftPrompt}
              onChange={(event) => setDraftPrompt(event.target.value)}
              placeholder="add auth to admin dashboard"
            />
          </label>

          <div className="composer-row">
            <label className="field-block">
              <span>Budget (USD)</span>
              <input
                value={budgetUsd}
                onChange={(event) => setBudgetUsd(event.target.value)}
                inputMode="decimal"
              />
            </label>

            <div className="field-block">
              <span>Mode</span>
              <div className="segmented-control">
                <button
                  type="button"
                  className={!dryRun ? 'is-active' : ''}
                  onClick={() => setDryRun(false)}
                >
                  Worktree
                </button>
                <button
                  type="button"
                  className={dryRun ? 'is-active' : ''}
                  onClick={() => setDryRun(true)}
                >
                  Dry run
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            className="action-button action-button-primary"
            disabled={submitting}
            onClick={() => void submitTask()}
          >
            {submitting ? 'Starting…' : 'Start Worktree run'}
          </button>
          {submitError ? <p className="error-copy">{submitError}</p> : null}
        </div>
      </section>

      <section className="metrics-grid">
        <article className="metric-panel">
          <span>Active runs</span>
          <strong>{activeTasks.length}</strong>
          <p>{pausedTasks.length} paused for approval</p>
        </article>
        <article className="metric-panel">
          <span>Success rate</span>
          <strong>{successRate}%</strong>
          <p>
            {completedTasks.length} completed / {failedTasks.length} failed
          </p>
        </article>
        <article className="metric-panel">
          <span>Total spend</span>
          <strong>{formatUsd(totalSpendCents)}</strong>
          <p>{formatUsd(averageSpendCents)} average per task</p>
        </article>
        <article className="metric-panel">
          <span>Queue depth</span>
          <strong>{tasks.length}</strong>
          <p>{terminalTasks.length} terminal runs retained in memory</p>
        </article>
      </section>

      <section className="workspace-grid">
        <div className="queue-panel">
          <div className="panel-head">
            <div>
              <p className="eyebrow">Queue</p>
              <h2>Live task ledger</h2>
            </div>
            <div className="queue-controls">
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search task id, prompt, or status"
              />
              <div className="segmented-control">
                {(['all', 'active', 'paused', 'completed', 'failed'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={filter === value ? 'is-active' : ''}
                    onClick={() => setFilter(value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="task-table">
            {visibleTasks.length === 0 ? (
              <article className="empty-state">
                <strong>No tasks match this view.</strong>
                <p>Change the filter or launch a new run from the composer.</p>
              </article>
            ) : (
              visibleTasks.map((task) => (
                <Link href={`/tasks/${task.id}`} key={task.id} className="task-row">
                  <div className="task-row-main">
                    <div className="task-row-top">
                      <span className={`status-pill status-pill-${task.status}`}>
                        {task.status}
                      </span>
                      <span className="mono-copy">{task.id.slice(0, 18)}</span>
                    </div>
                    <strong>{task.prompt}</strong>
                    <p>{task.currentStep ?? 'queued'}</p>
                  </div>
                  <div className="task-row-meta">
                    <span>{formatUsd(task.budget.spentCents)}</span>
                    <span>{dateFormatter.format(new Date(task.updatedAt))}</span>
                  </div>
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="support-rail">
          <section className="rail-panel">
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Worktree endpoint</p>
                <h2>Connection target</h2>
              </div>
            </div>
            <label className="field-block">
              <span>Worktree URL</span>
              <input
                value={draftBrokerUrl}
                onChange={(event) => setDraftBrokerUrl(event.target.value)}
                placeholder={resolvedDefaultBrokerUrl}
                inputMode="url"
              />
            </label>
            <div className="action-row">
              <button
                type="button"
                className="action-button action-button-primary"
                onClick={() => updateBrokerUrl()}
              >
                Save endpoint
              </button>
              <button type="button" className="action-button" onClick={() => resetBrokerUrl()}>
                Reset default
              </button>
            </div>
            <p className="helper-copy">
              {usingCustomBrokerUrl
                ? `Using saved override: ${brokerUrl}`
                : `Using default endpoint: ${resolvedDefaultBrokerUrl}`}
            </p>
            {brokerUrlError ? <p className="error-copy">{brokerUrlError}</p> : null}
          </section>

          <section className="rail-panel">
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Approvals</p>
                <h2>Needs attention</h2>
              </div>
            </div>
            <div className="rail-list">
              {pausedTasks.length === 0 ? (
                <p className="helper-copy">No review gates are waiting on approval.</p>
              ) : (
                pausedTasks.slice(0, 6).map((task) => (
                  <Link href={`/tasks/${task.id}`} key={task.id} className="rail-link">
                    <strong>{task.prompt}</strong>
                    <span>{task.pendingAction?.reason ?? 'manual action required'}</span>
                  </Link>
                ))
              )}
            </div>
          </section>

          <section className="rail-panel">
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Recent completions</p>
                <h2>Recovery worked</h2>
              </div>
            </div>
            <div className="rail-list">
              {completedTasks.length === 0 ? (
                <p className="helper-copy">
                  Completed runs will appear here with their spend totals.
                </p>
              ) : (
                completedTasks.slice(0, 4).map((task) => (
                  <Link href={`/tasks/${task.id}`} key={task.id} className="rail-link">
                    <strong>{task.prompt}</strong>
                    <span>{formatUsd(task.budget.spentCents)} total spend</span>
                  </Link>
                ))
              )}
            </div>
          </section>

          <section className="rail-panel">
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Guardrails</p>
                <h2>Operator expectations</h2>
              </div>
            </div>
            <ul className="policy-list">
              <li>Every premium invocation is tied to a visible escalation reason.</li>
              <li>
                Diffs, verification runs, and summaries are preserved per task under
                `.worktree/state/runs`.
              </li>
              <li>Worktree execution remains isolated until a developer accepts the result.</li>
            </ul>
          </section>
        </div>
      </section>
    </main>
  )
}

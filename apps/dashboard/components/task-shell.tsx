'use client'

import type { TaskDetailResponse } from '@worktree/contracts'
import Link from 'next/link'
import { startTransition, useEffect, useEffectEvent, useState } from 'react'
import { useBrokerUrl } from '../lib/broker-url'

interface TaskShellProps {
  defaultBrokerUrl: string
  taskId: string
}

type TaskAction = 'approve' | 'reject' | 'resume' | 'cancel'

const terminalStatuses = new Set(['completed', 'failed', 'cancelled'])
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function formatUsd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`
}

function summarizeEventPayload(payload: Record<string, unknown>) {
  const entries = Object.entries(payload)
  if (entries.length === 0) {
    return 'No additional payload'
  }

  return entries
    .slice(0, 3)
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`
    )
    .join(' | ')
}

function buildDiffRows(diffText: string) {
  const seen = new Map<string, number>()

  return diffText.split('\n').map((line) => {
    const count = seen.get(line) ?? 0
    seen.set(line, count + 1)

    return {
      key: `${line}:${count}`,
      line,
    }
  })
}

export function TaskShell({ defaultBrokerUrl, taskId }: TaskShellProps) {
  const [detail, setDetail] = useState<TaskDetailResponse | null>(null)
  const [diffText, setDiffText] = useState<string>('')
  const [actionPending, setActionPending] = useState<TaskAction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [brokerUrlError, setBrokerUrlError] = useState<string | null>(null)
  const [connectionState, setConnectionState] = useState<'live' | 'degraded'>('live')
  const {
    brokerUrl,
    draftBrokerUrl,
    setDraftBrokerUrl,
    saveBrokerUrl,
    resetBrokerUrl,
    usingCustomBrokerUrl,
    defaultBrokerUrl: resolvedDefaultBrokerUrl,
  } = useBrokerUrl(defaultBrokerUrl)

  const refresh = useEffectEvent(async (nextBrokerUrl: string, nextTaskId: string) => {
    try {
      const response = await fetch(`${nextBrokerUrl}/api/tasks/${nextTaskId}`, {
        cache: 'no-store',
      })
      if (!response.ok) {
        throw new Error(await response.text())
      }
      const nextDetail = (await response.json()) as TaskDetailResponse
      startTransition(() => {
        setDetail(nextDetail)
        setPageError(null)
        setConnectionState('live')
      })
    } catch (error) {
      startTransition(() => {
        setPageError(error instanceof Error ? error.message : 'Task lookup failed')
        setConnectionState('degraded')
      })
    }
  })

  const loadDiff = useEffectEvent(async (artifactId?: string) => {
    if (!artifactId) {
      startTransition(() => {
        setDiffText('')
      })
      return
    }

    const response = await fetch(
      `${brokerUrl}/api/tasks/${taskId}/artifacts/${artifactId}/content`,
      {
        cache: 'no-store',
      }
    )
    if (!response.ok) {
      return
    }

    const payload = (await response.json()) as { text: string }
    startTransition(() => {
      setDiffText(payload.text)
    })
  })

  const runAction = useEffectEvent(async (action: TaskAction, body?: Record<string, unknown>) => {
    setActionError(null)
    setActionPending(action)

    try {
      const response = await fetch(`${brokerUrl}/api/tasks/${taskId}/${action}`, {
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

      await refresh(brokerUrl, taskId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Action failed')
    } finally {
      setActionPending(null)
    }
  })

  useEffect(() => {
    void refresh(brokerUrl, taskId)
  }, [brokerUrl, taskId])

  const updateBrokerUrl = useEffectEvent(() => {
    try {
      new URL(draftBrokerUrl)
      setBrokerUrlError(null)
      saveBrokerUrl()
    } catch {
      setBrokerUrlError('Enter a valid Worktree URL, for example http://127.0.0.1:4318.')
    }
  })

  const diffArtifact = detail
    ? [...detail.artifacts].reverse().find((artifact) => artifact.kind === 'diff')
    : undefined

  useEffect(() => {
    if (!detail) {
      return
    }

    void loadDiff(diffArtifact?.id)
  }, [detail, diffArtifact?.id])

  useEffect(() => {
    if (!detail) {
      return
    }

    const socket = new WebSocket(
      `${brokerUrl.replace('http', 'ws')}/ws?taskId=${encodeURIComponent(taskId)}`
    )
    socket.addEventListener('message', () => {
      void refresh(brokerUrl, taskId)
    })
    socket.addEventListener('open', () => {
      setConnectionState('live')
    })
    socket.addEventListener('close', () => {
      setConnectionState('degraded')
    })
    const interval = window.setInterval(() => {
      void refresh(brokerUrl, taskId)
    }, 4000)

    return () => {
      window.clearInterval(interval)
      socket.close()
    }
  }, [brokerUrl, detail, taskId])

  if (!detail) {
    return (
      <div className="task-shell">
        <header className="task-header">
          <div className="task-heading">
            <p className="eyebrow">Task</p>
            <h1>Task lookup</h1>
            <p className="task-subcopy">{taskId}</p>
          </div>
          <div className="task-meta">
            <span className={`status-pill status-pill-${connectionState}`}>
              {connectionState === 'live' ? 'connecting' : 'retrying'}
            </span>
          </div>
        </header>

        <div className="workspace-grid task-layout">
          <aside className="task-aside">
            <Link href="/">Back to queue</Link>
            <section>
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
          </aside>

          <main className="task-main">
            <article className="empty-state">
              <strong>{pageError ? 'Task unavailable' : 'Loading task'}</strong>
              <p>
                {pageError ??
                  'Waiting for Worktree to return task state. If you are using a hosted dashboard, point it at the local Worktree daemon running on this machine.'}
              </p>
              <button
                type="button"
                className="action-button action-button-primary"
                onClick={() => void refresh(brokerUrl, taskId)}
              >
                Retry lookup
              </button>
            </article>
          </main>
        </div>
      </div>
    )
  }

  const planSummary = detail.task.plan?.summary ?? 'Planning has not completed yet.'
  const latestVerification = detail.verificationResults.at(-1)
  const totalReserved = detail.escalationRecords.reduce(
    (sum, record) => sum + record.additionalBudgetCents,
    0
  )
  const taskSummary = detail.task.report?.summary
  const isPausedForReview =
    detail.task.status === 'paused' && detail.task.pendingAction?.kind === 'review-approval'
  const isTerminal = terminalStatuses.has(detail.task.status)
  const diffRows = buildDiffRows(diffText)

  return (
    <div className="task-shell">
      <header className="task-header">
        <div className="task-heading">
          <p className="eyebrow">Task</p>
          <h1>{detail.task.prompt}</h1>
          <p className="task-subcopy">
            {detail.task.currentStep ?? 'queued'} · {detail.task.id}
          </p>
        </div>
        <div className="task-meta">
          <span className={`status-pill status-pill-${detail.task.status}`}>
            {detail.task.status}
          </span>
          <span className={`status-pill status-pill-${connectionState}`}>
            {connectionState === 'live' ? 'live sync' : 'retrying'}
          </span>
        </div>
      </header>

      <section className="metrics-grid task-metrics">
        <article className="metric-panel">
          <span>Spend</span>
          <strong>{formatUsd(detail.task.budget.spentCents)}</strong>
          <p>of {formatUsd(detail.task.budget.capCents)} budget</p>
        </article>
        <article className="metric-panel">
          <span>Reserved</span>
          <strong>{formatUsd(totalReserved)}</strong>
          <p>{detail.escalationRecords.length} escalations recorded</p>
        </article>
        <article className="metric-panel">
          <span>Verification</span>
          <strong>{detail.verificationResults.length}</strong>
          <p>{latestVerification?.status ?? 'pending'} latest run</p>
        </article>
        <article className="metric-panel">
          <span>Artifacts</span>
          <strong>{detail.artifacts.length}</strong>
          <p>{detail.costLedger.length} cost ledger entries</p>
        </article>
      </section>

      <div className="workspace-grid task-layout">
        <aside className="task-aside">
          <Link href="/">Back to queue</Link>
          <section>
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
          <section>
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Plan</p>
                <h2>Execution intent</h2>
              </div>
            </div>
            <p>{planSummary}</p>
            {detail.task.plan?.approach?.length ? (
              <ul className="policy-list">
                {detail.task.plan.approach.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </section>
          <section>
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Controls</p>
                <h2>Operator actions</h2>
              </div>
            </div>
            <div className="control-stack">
              {isPausedForReview ? (
                <>
                  <button
                    type="button"
                    className="action-button action-button-primary"
                    disabled={actionPending !== null}
                    onClick={() => void runAction('approve')}
                  >
                    {actionPending === 'approve' ? 'Approving…' : 'Approve escalation'}
                  </button>
                  <button
                    type="button"
                    className="action-button"
                    disabled={actionPending !== null}
                    onClick={() => {
                      const reason = window.prompt('Reject reason (optional)') ?? ''
                      void runAction('reject', reason.trim() ? { reason } : undefined)
                    }}
                  >
                    {actionPending === 'reject' ? 'Rejecting…' : 'Reject escalation'}
                  </button>
                </>
              ) : null}

              {!isTerminal ? (
                <>
                  <button
                    type="button"
                    className="action-button"
                    disabled={actionPending !== null}
                    onClick={() => void runAction('resume')}
                  >
                    {actionPending === 'resume' ? 'Resuming…' : 'Resume task'}
                  </button>
                  <button
                    type="button"
                    className="action-button action-button-danger"
                    disabled={actionPending !== null}
                    onClick={() => void runAction('cancel')}
                  >
                    {actionPending === 'cancel' ? 'Cancelling…' : 'Cancel task'}
                  </button>
                </>
              ) : null}
            </div>
            {actionError ? <p className="error-copy">{actionError}</p> : null}
          </section>
          <section>
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Packets</p>
                <h2>Scoped work units</h2>
              </div>
            </div>
            <ul>
              {detail.packets.map((packet) => (
                <li key={packet.id}>
                  <div className="packet-card">
                    <div className="task-row-top">
                      <strong>{packet.status}</strong>
                      <span>
                        {packet.assignedModel.provider}:{packet.assignedModel.model}
                      </span>
                    </div>
                    <p>{packet.goal}</p>
                    <span className="hint">
                      {packet.fileScope.include.join(', ') || '[any file]'} · max{' '}
                      {packet.fileScope.maxFiles}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <div className="panel-head compact">
              <div>
                <p className="eyebrow">Escalations</p>
                <h2>Premium decisions</h2>
              </div>
            </div>
            <ul>
              {detail.escalationRecords.length === 0 ? (
                <li>No escalations</li>
              ) : (
                detail.escalationRecords.map((record) => (
                  <li key={record.id}>
                    <div className="packet-card">
                      <div className="task-row-top">
                        <strong>{record.reasonCode}</strong>
                        <span>{formatUsd(record.additionalBudgetCents)} reserved</span>
                      </div>
                      <p>
                        {record.fromRole} → {record.toRole}
                      </p>
                      <span className="hint">{summarizeEventPayload(record.triggerSnapshot)}</span>
                    </div>
                  </li>
                ))
              )}
            </ul>
          </section>
        </aside>

        <main className="task-main">
          {taskSummary ? (
            <section className="summary-banner">
              <div className="panel-head">
                <div>
                  <p className="eyebrow">Summary</p>
                  <h2>Run outcome</h2>
                </div>
              </div>
              <p>{taskSummary}</p>
            </section>
          ) : null}

          <section>
            <div className="panel-head">
              <h2>Diff</h2>
              <span>{diffArtifact ? 'Latest worktree patch' : 'No diff yet'}</span>
            </div>
            {diffArtifact ? (
              <div className="diff-panel">
                <p className="hint">{diffArtifact.path}</p>
                <div className="diff-code">
                  {diffText ? (
                    diffRows.map((row, index) => {
                      const line = row.line
                      const tone =
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'add'
                          : line.startsWith('-') && !line.startsWith('---')
                            ? 'remove'
                            : line.startsWith('@@')
                              ? 'meta'
                              : 'plain'
                      return (
                        <div key={row.key} className={`diff-line diff-line-${tone}`}>
                          <span className="diff-number">{index + 1}</span>
                          <code>{line || ' '}</code>
                        </div>
                      )
                    })
                  ) : (
                    <div className="diff-line diff-line-plain">
                      <span className="diff-number">…</span>
                      <code>Loading diff…</code>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <article className="empty-state">
                <header>
                  <strong>No diff available</strong>
                </header>
                <p>Worktree will publish a diff once it has material output.</p>
              </article>
            )}
          </section>

          <section>
            <div className="panel-head">
              <h2>Verification</h2>
              <span>{detail.verificationResults.length} runs</span>
            </div>
            <div className="stack">
              {detail.verificationResults.map((result) => (
                <article key={result.id} className="verification-card">
                  <header>
                    <strong>{result.status}</strong>
                    <span>{result.profile}</span>
                  </header>
                  <p>{result.failureSummary ?? 'All checks passed.'}</p>
                  <ul className="check-list">
                    {result.checks.map((check) => (
                      <li key={`${result.id}-${check.name}`}>
                        <div>
                          <strong>{check.command}</strong>
                          <p>{check.summary}</p>
                        </div>
                        <span
                          className={`status-pill status-pill-${check.exitCode === 0 ? 'completed' : 'failed'}`}
                        >
                          {check.exitCode}
                        </span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>

          <section>
            <div className="panel-head">
              <h2>Cost ledger</h2>
              <span>{detail.costLedger.length} entries</span>
            </div>
            <div className="stack">
              {detail.costLedger.map((entry) => (
                <article key={entry.id} className="artifact-row">
                  <div>
                    <strong>{entry.stage}</strong>
                    <p>
                      {entry.provider}:{entry.model}
                    </p>
                  </div>
                  <div className="task-row-meta">
                    <span>{formatUsd(entry.estimatedCostCents)}</span>
                    <span>
                      {entry.inputTokens} in / {entry.outputTokens} out
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section>
            <div className="panel-head">
              <h2>Artifacts</h2>
              <span>{detail.artifacts.length} files</span>
            </div>
            <div className="stack">
              {detail.artifacts.map((artifact) => (
                <article key={artifact.id} className="artifact-row">
                  <div>
                    <strong>{artifact.kind}</strong>
                    <p>{artifact.path}</p>
                  </div>
                  <span className="hint">{artifact.mimeType}</span>
                </article>
              ))}
            </div>
          </section>

          <section>
            <div className="panel-head">
              <h2>Timeline</h2>
              <span>{detail.events.length} events</span>
            </div>
            <div className="stack">
              {detail.events.map((event) => (
                <article key={event.id} className="timeline-row">
                  <div>
                    <strong>{event.type}</strong>
                    <p>{timeFormatter.format(new Date(event.createdAt))}</p>
                  </div>
                  <p>{summarizeEventPayload(event.payload)}</p>
                </article>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  )
}

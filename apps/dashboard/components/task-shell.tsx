'use client'

import type { TaskDetailResponse } from '@broker/contracts'
import Link from 'next/link'
import { startTransition, useEffect, useEffectEvent, useState } from 'react'

interface TaskShellProps {
  brokerUrl: string
  initialDetail: TaskDetailResponse
}

type TaskAction = 'approve' | 'reject' | 'resume' | 'cancel'

export function TaskShell({ brokerUrl, initialDetail }: TaskShellProps) {
  const [detail, setDetail] = useState(initialDetail)
  const [diffText, setDiffText] = useState<string>('')
  const [actionPending, setActionPending] = useState<TaskAction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const diffArtifact = [...detail.artifacts].reverse().find((artifact) => artifact.kind === 'diff')
  const planSummary = detail.task.plan?.summary ?? 'Planning has not completed yet.'

  const refresh = useEffectEvent(async () => {
    const response = await fetch(`${brokerUrl}/api/tasks/${detail.task.id}`, {
      cache: 'no-store',
    })
    if (!response.ok) {
      return
    }
    const nextDetail = (await response.json()) as TaskDetailResponse
    startTransition(() => {
      setDetail(nextDetail)
    })
  })

  const loadDiff = useEffectEvent(async (artifactId?: string) => {
    if (!artifactId) {
      startTransition(() => {
        setDiffText('')
      })
      return
    }

    const response = await fetch(
      `${brokerUrl}/api/tasks/${detail.task.id}/artifacts/${artifactId}/content`,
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
      const response = await fetch(`${brokerUrl}/api/tasks/${detail.task.id}/${action}`, {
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

      await refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Action failed')
    } finally {
      setActionPending(null)
    }
  })

  useEffect(() => {
    void loadDiff(diffArtifact?.id)
  }, [diffArtifact?.id])

  useEffect(() => {
    const socket = new WebSocket(
      `${brokerUrl.replace('http', 'ws')}/ws?taskId=${encodeURIComponent(detail.task.id)}`
    )
    socket.addEventListener('message', () => {
      void refresh()
    })
    const interval = window.setInterval(() => {
      void refresh()
    }, 4000)

    return () => {
      window.clearInterval(interval)
      socket.close()
    }
  }, [brokerUrl, detail.task.id])

  const isPausedForReview =
    detail.task.status === 'paused' && detail.task.pendingAction?.kind === 'review-approval'
  const isTerminal = ['completed', 'failed', 'cancelled'].includes(detail.task.status)

  return (
    <div className="task-shell">
      <header className="task-header">
        <div>
          <p className="eyebrow">Task</p>
          <h1>{detail.task.prompt}</h1>
        </div>
        <div className="task-meta">
          <span>{detail.task.status}</span>
          <span>{(detail.task.budget.spentCents / 100).toFixed(2)} USD spent</span>
        </div>
      </header>

      <div className="task-layout">
        <aside className="task-aside">
          <Link href="/">Back to queue</Link>
          <section>
            <h2>Plan</h2>
            <p>{planSummary}</p>
          </section>
          <section>
            <h2>Controls</h2>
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
            <h2>Packets</h2>
            <ul>
              {detail.packets.map((packet) => (
                <li key={packet.id}>
                  <strong>{packet.status}</strong>
                  <span>{packet.goal}</span>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h2>Escalations</h2>
            <ul>
              {detail.escalationRecords.length === 0 ? (
                <li>No escalations</li>
              ) : (
                detail.escalationRecords.map((record) => (
                  <li key={record.id}>
                    <strong>{record.reasonCode}</strong>
                    <span>{record.additionalBudgetCents / 100} USD reserved</span>
                  </li>
                ))
              )}
            </ul>
          </section>
        </aside>

        <main className="task-main">
          <section>
            <div className="section-head">
              <h2>Diff</h2>
              <span>{diffArtifact ? 'Latest worktree patch' : 'No diff yet'}</span>
            </div>
            {diffArtifact ? (
              <div className="diff-panel">
                <p className="hint">{diffArtifact.path}</p>
                <pre>{diffText || 'Loading diff…'}</pre>
              </div>
            ) : (
              <article className="line-block">
                <header>
                  <strong>No diff available</strong>
                </header>
                <p>The broker will publish a worktree diff once it has material output.</p>
              </article>
            )}
          </section>

          <section>
            <div className="section-head">
              <h2>Verification</h2>
              <span>{detail.verificationResults.length} runs</span>
            </div>
            <div className="stack">
              {detail.verificationResults.map((result) => (
                <article key={result.id} className="line-block">
                  <header>
                    <strong>{result.status}</strong>
                    <span>{result.profile}</span>
                  </header>
                  <p>{result.failureSummary ?? 'All checks passed.'}</p>
                  <ul>
                    {result.checks.map((check) => (
                      <li key={`${result.id}-${check.name}`}>
                        <span>{check.command}</span>
                        <span>{check.exitCode}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>

          <section>
            <div className="section-head">
              <h2>Timeline</h2>
              <span>{detail.events.length} events</span>
            </div>
            <div className="stack">
              {detail.events.map((event) => (
                <article key={event.id} className="timeline-row">
                  <div>
                    <strong>{event.type}</strong>
                    <p>{new Date(event.createdAt).toLocaleString()}</p>
                  </div>
                  <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                </article>
              ))}
            </div>
          </section>

          <section>
            <div className="section-head">
              <h2>Artifacts</h2>
              <span>{detail.artifacts.length} files</span>
            </div>
            <div className="stack">
              {detail.artifacts.map((artifact) => (
                <article key={artifact.id} className="artifact-row">
                  <strong>{artifact.kind}</strong>
                  <p>{artifact.path}</p>
                </article>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  )
}

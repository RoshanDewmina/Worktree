import path from 'node:path'
import type { TaskDetailResponse, TaskEvent, TaskListResponse } from '@worktree/contracts'
import { formatUsd } from '@worktree/shared'

export function formatEventLine(event: TaskEvent) {
  const payload = Object.keys(event.payload ?? {}).length ? ` ${JSON.stringify(event.payload)}` : ''
  return `[${event.type}]${payload}`
}

export function formatTaskSummary(detail: TaskDetailResponse) {
  const { task } = detail
  const lines = [
    `${task.id}  ${task.status}  ${formatUsd(task.budget.spentCents)} / ${formatUsd(task.budget.capCents)}`,
    task.prompt,
  ]

  if (task.report?.summary) {
    lines.push('', task.report.summary)
  }

  if (detail.verificationResults.length > 0) {
    lines.push('', 'Verification')
    for (const result of detail.verificationResults) {
      lines.push(`- ${result.status}  ${result.profile}  ${result.failureSummary ?? 'ok'}`)
    }
  }

  if (detail.escalationRecords.length > 0) {
    lines.push('', 'Escalations')
    for (const record of detail.escalationRecords) {
      lines.push(`- ${record.reasonCode}  reviewer  +${formatUsd(record.additionalBudgetCents)}`)
    }
  }

  if (detail.artifacts.length > 0) {
    lines.push('', 'Artifacts')
    for (const artifact of detail.artifacts.slice(-5)) {
      lines.push(`- ${artifact.kind}  ${path.relative(process.cwd(), artifact.path)}`)
    }
  }

  if (detail.task.status === 'paused') {
    lines.push('', 'Next actions')
    lines.push(`- worktree approve ${task.id}`)
    lines.push(`- worktree reject ${task.id} "reason"`)
    lines.push(`- worktree resume ${task.id}`)
    lines.push(`- worktree cancel ${task.id}`)
  }

  return lines.join('\n')
}

export function formatTaskList(payload: TaskListResponse) {
  return payload.tasks.map(
    (task) => `${task.id}  ${task.status}  ${formatUsd(task.budget.spentCents)}  ${task.prompt}`
  )
}

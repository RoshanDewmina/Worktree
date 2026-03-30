import type { VerificationCheck, VerificationResult } from '@worktree/contracts'
import { createId, nowIso } from '@worktree/shared'
import { runShellCommand } from '../repo/command'

function summarizeOutput(stdout: string, stderr: string) {
  const merged = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n').trim()
  return merged ? merged.slice(0, 800) : 'ok'
}

export async function runVerification(input: {
  taskId: string
  packetId: string
  profile: string
  commands: string[]
  cwd: string
  timeoutMs?: number
  maxOutputBytes?: number
  onCheckStarted?: (command: string) => void | Promise<void>
  onCheckCompleted?: (check: VerificationCheck) => void | Promise<void>
}): Promise<VerificationResult> {
  const checks: VerificationCheck[] = []
  let overall: VerificationResult['status'] = 'pass'
  let failureSummary = ''

  for (const command of input.commands) {
    await input.onCheckStarted?.(command)
    const startedAt = performance.now()
    const result = await runShellCommand(command, input.cwd, {
      timeoutMs: input.timeoutMs,
      maxOutputBytes: input.maxOutputBytes,
    })
    const check: VerificationCheck = {
      name: command,
      command,
      exitCode: result.exitCode,
      durationMs: Math.round(performance.now() - startedAt),
      summary: [
        summarizeOutput(result.stdout, result.stderr),
        result.timedOut ? 'Command timed out.' : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }

    checks.push(check)
    await input.onCheckCompleted?.(check)

    if (result.exitCode !== 0 && overall !== 'fail') {
      overall = 'fail'
      failureSummary = check.summary
    }
  }

  return {
    id: createId('vrf'),
    taskId: input.taskId,
    packetId: input.packetId,
    profile: input.profile,
    status: overall,
    checks,
    failureSummary: failureSummary || undefined,
    createdAt: nowIso(),
  }
}

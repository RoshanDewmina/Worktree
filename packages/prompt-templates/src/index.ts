import type { PlanArtifact, Policy, RepoScanSummary, Task, TaskPacket } from '@worktree/contracts'

export function buildPlannerPrompt(input: { task: Task; policy: Policy; repo: RepoScanSummary }) {
  return [
    'You are the planner for a Worktree coding orchestration run.',
    'Return strict JSON only with keys: summary, approach, packets.',
    'Each packet must include: goal, fileScope { include, exclude, maxFiles }, constraints, inputs.',
    'The editor executes packets directly and expects each packet to end in a concrete code diff.',
    'Do not emit research-only, read-only, audit, or inspection packets.',
    'Prefer 1 packet unless later packets depend on earlier code changes.',
    'Use repository-relative paths that already exist when possible. Do not invent /src paths if the repo uses app/ or components/ directly.',
    'Keep packets narrow and verification-friendly.',
    `Task prompt: ${input.task.prompt}`,
    `Budget cap cents: ${input.task.budget.capCents}`,
    `Branch: ${input.repo.branch}`,
    `Tracked file count: ${input.repo.trackedFileCount}`,
    `Top directories: ${input.repo.topDirectories.map((item) => `${item.path} (${item.count})`).join(', ')}`,
    `Key files: ${(input.repo.sampleFiles ?? []).slice(0, 24).join(', ')}`,
    `Editor default: ${input.policy.editor.provider}:${input.policy.editor.model}`,
    `Reviewer default: ${input.policy.reviewer.provider}:${input.policy.reviewer.model}`,
    `Verification commands: ${input.policy.verify.commands.join(' | ')}`,
    `Critical paths: ${input.policy.thresholds.criticalPaths.join(', ')}`,
  ].join('\n')
}

export function buildEditorPrompt(input: {
  task: Task
  policy: Policy
  packet: TaskPacket
  repo: RepoScanSummary
  failureContext?: string
}) {
  return [
    'You are the editor for a Worktree coding orchestration run.',
    'Return strict JSON only with keys: summary, confidence, touchedFiles, patch, fileEdits.',
    'If you can produce a correct unified diff, put it in patch.',
    'If diff formatting is risky, set patch to an empty string and use fileEdits with full final file contents for each changed file.',
    'Each fileEdits entry must contain path and content.',
    'Do not include markdown fences.',
    'If no code change is needed, explain why in summary and leave patch empty.',
    `Task prompt: ${input.task.prompt}`,
    `Packet goal: ${input.packet.goal}`,
    `File scope include: ${input.packet.fileScope.include.join(', ') || '[any]'}`,
    `File scope exclude: ${input.packet.fileScope.exclude.join(', ') || '[none]'}`,
    `Maximum files: ${input.packet.fileScope.maxFiles}`,
    `Constraints: ${input.packet.constraints.join(' | ') || '[none]'}`,
    `Verifier commands: ${input.policy.verify.commands.join(' | ')}`,
    `Critical paths: ${input.policy.thresholds.criticalPaths.join(', ') || '[none]'}`,
    `Branch: ${input.repo.branch}`,
    input.failureContext ? `Verification failures to address: ${input.failureContext}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildReviewerPrompt(input: {
  task: Task
  policy: Policy
  packet: TaskPacket
  repo: RepoScanSummary
  failureContext: string
}) {
  return [
    'You are the reviewer and recovery model for a Worktree coding orchestration run.',
    'Return strict JSON only with keys: summary, confidence, touchedFiles, patch, fileEdits.',
    'Default to fileEdits with full final file contents when recovering from parse errors, malformed local edits, or single-file tasks.',
    'Only use patch when a unified diff is unquestionably safe and necessary.',
    'If you use fileEdits, set patch to an empty string.',
    'Each fileEdits entry must contain path and content.',
    'Focus on fixing the failing verification or the reason for escalation.',
    `Task prompt: ${input.task.prompt}`,
    `Packet goal: ${input.packet.goal}`,
    `File scope include: ${input.packet.fileScope.include.join(', ') || '[any]'}`,
    `File scope exclude: ${input.packet.fileScope.exclude.join(', ') || '[none]'}`,
    `Maximum files: ${input.packet.fileScope.maxFiles}`,
    `Constraints: ${input.packet.constraints.join(' | ') || '[none]'}`,
    `Verifier commands: ${input.policy.verify.commands.join(' | ')}`,
    `Critical paths: ${input.policy.thresholds.criticalPaths.join(', ') || '[none]'}`,
    `Branch: ${input.repo.branch}`,
    `Escalation context: ${input.failureContext}`,
  ].join('\n')
}

export function mockPlanFromPrompt(task: Task): PlanArtifact {
  return {
    summary: `Plan the task: ${task.prompt}`,
    approach: [
      'Inspect the relevant repo surface and identify likely files.',
      'Make the smallest coherent change set that satisfies the prompt.',
      'Run formatter, lint, typecheck, and tests after edits.',
    ],
    packets: [
      {
        goal: task.prompt,
        fileScope: {
          include: [],
          exclude: ['.worktree/state/**', '.broker/state/**', 'node_modules/**', '.git/**'],
          maxFiles: 8,
        },
        constraints: [
          'Keep the change set narrow.',
          'Preserve existing conventions.',
          'Do not edit generated or state files.',
        ],
        inputs: ['repo-summary', 'policy'],
      },
    ],
  }
}

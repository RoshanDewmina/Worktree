import { existsSync } from 'node:fs'
import path from 'node:path'
import type { PlanPacketDraft, RepoScanSummary } from '@worktree/contracts'
import { matchesAnyGlob } from '@worktree/shared'

const READ_ONLY_HINTS = [/\bread-?only\b/i, /\bdo not edit\b/i, /\bno code changes?\b/i]

const ACTION_HINTS = [
  /^(add|create|implement|wire|build|fix|update|edit|remove|refactor|rename|replace|render|expose|persist|write)\b/i,
  /\b(unified diff|patch|verification|typecheck|lint|test|format)\b/i,
]

function hasGlob(pattern: string) {
  return /[*?[]/.test(pattern) || pattern.includes('{')
}

function isResolvablePattern(repoRoot: string, pattern: string, repo: RepoScanSummary) {
  if (hasGlob(pattern)) {
    const sampleFiles = repo.sampleFiles ?? []
    return sampleFiles.some((candidate) => matchesAnyGlob(candidate, [pattern]))
  }

  const absolutePath = path.join(repoRoot, pattern)
  return existsSync(absolutePath) || existsSync(path.dirname(absolutePath))
}

function normalizePattern(repoRoot: string, pattern: string, repo: RepoScanSummary) {
  if (!pattern.includes('/src/')) {
    return pattern
  }

  if (isResolvablePattern(repoRoot, pattern, repo)) {
    return pattern
  }

  const rewritten = pattern.replace('/src/', '/')
  return isResolvablePattern(repoRoot, rewritten, repo) ? rewritten : pattern
}

export function packetIsReadOnly(packet: Pick<PlanPacketDraft, 'goal' | 'constraints'>) {
  const text = [packet.goal, ...packet.constraints].join('\n')
  return READ_ONLY_HINTS.some((pattern) => pattern.test(text))
}

export function packetLooksActionable(packet: PlanPacketDraft) {
  if (packetIsReadOnly(packet)) {
    return false
  }

  if (ACTION_HINTS.some((pattern) => pattern.test(packet.goal))) {
    return true
  }

  return packet.fileScope.include.some((pattern) =>
    /\.(c|m)?[jt]sx?$|\.css$|\.json$|\.ya?ml$/i.test(pattern)
  )
}

function normalizePacket(repoRoot: string, packet: PlanPacketDraft, repo: RepoScanSummary) {
  return {
    ...packet,
    fileScope: {
      include: packet.fileScope.include.map((pattern) => normalizePattern(repoRoot, pattern, repo)),
      exclude: packet.fileScope.exclude.map((pattern) => normalizePattern(repoRoot, pattern, repo)),
      maxFiles: Math.max(1, packet.fileScope.maxFiles),
    },
  }
}

export function normalizePlanPackets(
  repoRoot: string,
  packets: PlanPacketDraft[],
  repo: RepoScanSummary
) {
  const normalized = packets.map((packet) => normalizePacket(repoRoot, packet, repo))
  const actionable = normalized.filter((packet) => packetLooksActionable(packet))
  return actionable
}

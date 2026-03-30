import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PlanPacketDraft, RepoScanSummary } from '@worktree/contracts'
import { normalizePlanPackets, packetIsReadOnly, packetLooksActionable } from './planning'

function makeRepoRoot() {
  const repoRoot = mkdtempSync(path.join(tmpdir(), 'broker-plan-'))
  mkdirSync(path.join(repoRoot, 'apps/dashboard/app'), { recursive: true })
  mkdirSync(path.join(repoRoot, 'apps/dashboard/components'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, 'apps/dashboard/app/page.tsx'),
    'export default function Page() {}'
  )
  writeFileSync(
    path.join(repoRoot, 'apps/dashboard/components/task-shell.tsx'),
    'export function TaskShell() { return null }'
  )
  return repoRoot
}

function makeRepoSummary(repoRoot: string): RepoScanSummary {
  return {
    repoRoot,
    branch: 'main',
    trackedFileCount: 2,
    topDirectories: [{ path: 'apps/dashboard', count: 2 }],
    extensionCounts: [{ extension: '.tsx', count: 2 }],
    sampleFiles: ['apps/dashboard/app/page.tsx', 'apps/dashboard/components/task-shell.tsx'],
  }
}

describe('planning normalization', () => {
  const repoRoots: string[] = []

  afterEach(() => {
    while (repoRoots.length > 0) {
      const repoRoot = repoRoots.pop()
      if (repoRoot) {
        rmSync(repoRoot, { recursive: true, force: true })
      }
    }
  })

  test('detects read-only packets', () => {
    expect(
      packetIsReadOnly({
        goal: 'Inspect dashboard layout',
        constraints: ['Read-only', 'Record styling conventions'],
      })
    ).toBe(true)

    expect(
      packetLooksActionable({
        goal: 'Implement a compact footer',
        fileScope: {
          include: ['apps/dashboard/app/page.tsx'],
          exclude: [],
          maxFiles: 3,
        },
        constraints: ['Return a unified diff'],
        inputs: ['repo-summary'],
      })
    ).toBe(true)
  })

  test('keeps actionable packets and rewrites hallucinated src paths', () => {
    const repoRoot = makeRepoRoot()
    repoRoots.push(repoRoot)
    const repo = makeRepoSummary(repoRoot)
    const packets: PlanPacketDraft[] = [
      {
        goal: 'Read homepage styling conventions',
        fileScope: {
          include: ['apps/dashboard/**/*.tsx'],
          exclude: [],
          maxFiles: 10,
        },
        constraints: ['Read-only'],
        inputs: ['repo-summary'],
      },
      {
        goal: 'Implement a compact Worktree footer',
        fileScope: {
          include: [
            'apps/dashboard/src/components/WorktreeStatusFooter.tsx',
            'apps/dashboard/src/app/page.tsx',
          ],
          exclude: [],
          maxFiles: 4,
        },
        constraints: ['Return a unified diff', 'Preserve existing conventions'],
        inputs: ['repo-summary'],
      },
    ]

    const normalized = normalizePlanPackets(repoRoot, packets, repo)

    expect(normalized).toHaveLength(1)
    expect(normalized[0]?.goal).toContain('Implement')
    expect(normalized[0]?.fileScope.include).toEqual([
      'apps/dashboard/components/WorktreeStatusFooter.tsx',
      'apps/dashboard/app/page.tsx',
    ])
  })
})

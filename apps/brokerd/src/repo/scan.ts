import path from 'node:path'
import type { RepoScanSummary } from '@worktree/contracts'
import { fileExists } from '@worktree/shared'
import { assertCommand, runCommand } from './command'

function topEntries(map: Map<string, number>, limit: number) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ path: key, count }))
}

export async function scanRepository(repoRoot: string): Promise<RepoScanSummary> {
  const tracked = await assertCommand(
    ['git', 'ls-files', '--cached', '--others', '--exclude-standard'],
    repoRoot,
    'git ls-files'
  )
  const branchResult = await runCommand(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: repoRoot,
  })
  const symbolicRefResult =
    branchResult.exitCode === 0
      ? null
      : await runCommand(['git', 'symbolic-ref', '--short', 'HEAD'], { cwd: repoRoot })
  const branchName =
    branchResult.exitCode === 0
      ? branchResult.stdout.trim()
      : symbolicRefResult?.exitCode === 0
        ? symbolicRefResult.stdout.trim()
        : 'unborn'
  const files = tracked.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const topDirectories = new Map<string, number>()
  const extensionCounts = new Map<string, number>()

  for (const file of files) {
    const dir = path.dirname(file)
    if (dir !== '.') {
      const top = dir.split(path.sep).slice(0, 2).join(path.sep)
      topDirectories.set(top, (topDirectories.get(top) ?? 0) + 1)
    }

    const extension = path.extname(file) || '[none]'
    extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1)
  }

  const readmePath = path.join(repoRoot, 'README.md')
  const readmePreview =
    (await fileExists(readmePath)) === true
      ? (await Bun.file(readmePath).text()).slice(0, 1200)
      : undefined

  return {
    repoRoot,
    branch: branchName,
    trackedFileCount: files.length,
    topDirectories: topEntries(topDirectories, 8),
    extensionCounts: topEntries(extensionCounts, 10).map(({ path, count }) => ({
      extension: path,
      count,
    })),
    readmePreview,
    sampleFiles: files.slice(0, 200),
  }
}

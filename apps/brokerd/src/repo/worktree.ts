import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import type { FileEdit } from '@worktree/contracts'
import {
  createId,
  LEGACY_WORKTREE_ROOT,
  PRIMARY_WORKTREE_ROOT,
  resolveRepoPath,
} from '@worktree/shared'
import { assertCommand, runCommand } from './command'

async function ensureParentDir(filePath: string) {
  const parentDir = path.dirname(filePath)
  await runCommand(['mkdir', '-p', parentDir], { cwd: process.cwd() })
}

async function syncTree(sourcePath: string, targetPath: string) {
  await runCommand(['mkdir', '-p', targetPath], { cwd: process.cwd() })
  return runCommand(
    [
      'rsync',
      '-a',
      '--delete',
      '--exclude',
      '.git',
      '--exclude',
      '.worktree/state',
      '--exclude',
      '.broker/state',
      '--exclude',
      'node_modules',
      '--exclude',
      '.next',
      '--exclude',
      'coverage',
      '--exclude',
      'dist',
      `${sourcePath}/`,
      `${targetPath}/`,
    ],
    { cwd: process.cwd() }
  )
}

async function readFilesystemDiff(basePath: string, targetPath: string) {
  const result = await runCommand(
    [
      'diff',
      '-ruN',
      '--exclude',
      '.git',
      '--exclude',
      '.worktree',
      '--exclude',
      '.broker',
      '--exclude',
      'node_modules',
      '--exclude',
      '.next',
      '--exclude',
      'coverage',
      '--exclude',
      'dist',
      '--exclude',
      '.turbo',
      '--exclude',
      '.worktree-worktrees',
      '--exclude',
      '.broker-worktrees',
      '--exclude',
      'worktree-worktrees',
      '--exclude',
      'broker-worktrees',
      '--exclude',
      'playwright-report',
      '--exclude',
      'test-results',
      basePath,
      targetPath,
    ],
    {
      cwd: process.cwd(),
      maxOutputBytes: 512_000,
    }
  )

  if (result.exitCode === 0) {
    return ''
  }

  if (result.exitCode === 1 || result.stdout.trim()) {
    return result.stdout
  }

  throw new Error(`Failed to generate filesystem diff: ${result.stderr || result.stdout}`)
}

async function overlayDirtyWorkingTree(repoRoot: string, worktreePath: string) {
  const status = await runCommand(['git', 'status', '--porcelain', '--untracked-files=all'], {
    cwd: repoRoot,
  })
  const changedEntries = status.stdout
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)

  for (const entry of changedEntries) {
    const statusCode = entry.slice(0, 2)
    const rawPath = entry.slice(3)
    const destinationPath = rawPath.includes(' -> ') ? rawPath.split(' -> ')[1] : rawPath
    if (!destinationPath || destinationPath.endsWith('/')) {
      continue
    }
    const sourcePath = path.join(repoRoot, destinationPath)
    const targetPath = path.join(worktreePath, destinationPath)

    if (statusCode.includes('D')) {
      await runCommand(['rm', '-rf', targetPath], { cwd: repoRoot })
      continue
    }

    await ensureParentDir(targetPath)
    await Bun.write(targetPath, Bun.file(sourcePath))
  }
}

async function ensureSharedDependencyLinks(repoRoot: string, worktreePath: string) {
  const linkTargets: string[] = ['node_modules']

  for (const group of ['apps', 'packages']) {
    const groupPath = path.join(repoRoot, group)
    if (!existsSync(groupPath)) {
      continue
    }

    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }

      linkTargets.push(path.join(group, entry.name, 'node_modules'))
    }
  }

  for (const relativeTarget of linkTargets) {
    const sourcePath = path.join(repoRoot, relativeTarget)
    const targetPath = path.join(worktreePath, relativeTarget)

    if (!existsSync(sourcePath) || existsSync(targetPath)) {
      continue
    }

    await runCommand(['mkdir', '-p', path.dirname(targetPath)], { cwd: repoRoot })
    await assertCommand(['ln', '-s', sourcePath, targetPath], repoRoot, `ln -s ${relativeTarget}`)
  }
}

async function repoHasHead(repoRoot: string) {
  const result = await runCommand(['git', 'rev-parse', '--verify', 'HEAD'], { cwd: repoRoot })
  return result.exitCode === 0
}

async function createCopiedWorkspace(input: {
  repoRoot: string
  worktreePath: string
  branchPrefix: string
  taskId: string
}) {
  const branch = `${input.branchPrefix}${input.taskId.slice(0, 8)}`
  const result = await syncTree(input.repoRoot, input.worktreePath)
  if (result.exitCode !== 0) {
    throw new Error(`Failed to create copied workspace: ${result.stderr || result.stdout}`)
  }
  await ensureSharedDependencyLinks(input.repoRoot, input.worktreePath)

  return {
    worktreePath: input.worktreePath,
    branch,
    strategy: 'copy',
    fallbackReason: 'repo_has_no_commits',
  }
}

export async function createTaskWorktree(input: {
  repoRoot: string
  stateRoot: string
  taskId: string
  branchPrefix: string
}) {
  const preferredRoot = path.join(input.repoRoot, PRIMARY_WORKTREE_ROOT)
  const legacyRoot = path.join(input.repoRoot, LEGACY_WORKTREE_ROOT)
  const worktreeRoot = existsSync(preferredRoot)
    ? preferredRoot
    : existsSync(legacyRoot)
      ? legacyRoot
      : preferredRoot
  await runCommand(['mkdir', '-p', worktreeRoot], { cwd: input.repoRoot })
  await Bun.write(path.join(worktreeRoot, '.gitkeep'), '')
  const worktreePath = path.join(worktreeRoot, input.taskId)

  if (await Bun.file(worktreePath).exists()) {
    return {
      worktreePath,
      branch: `${input.branchPrefix}${input.taskId.slice(0, 8)}`,
    }
  }

  const branch = `${input.branchPrefix}${input.taskId.slice(0, 8)}-${createId('wt').slice(-6)}`
  if (!(await repoHasHead(input.repoRoot))) {
    return createCopiedWorkspace({
      repoRoot: input.repoRoot,
      worktreePath,
      branchPrefix: input.branchPrefix,
      taskId: input.taskId,
    })
  }

  const addResult = await runCommand(
    ['git', 'worktree', 'add', '-b', branch, worktreePath, 'HEAD'],
    { cwd: input.repoRoot }
  )
  if (addResult.exitCode !== 0) {
    const failure = `${addResult.stderr || addResult.stdout}`.toLowerCase()
    if (failure.includes('head') && failure.includes('unknown revision')) {
      return createCopiedWorkspace({
        repoRoot: input.repoRoot,
        worktreePath,
        branchPrefix: input.branchPrefix,
        taskId: input.taskId,
      })
    }

    throw new Error(
      `git worktree add failed (${addResult.exitCode}): ${addResult.stderr || addResult.stdout}`
    )
  }
  await overlayDirtyWorkingTree(input.repoRoot, worktreePath)
  await ensureSharedDependencyLinks(input.repoRoot, worktreePath)

  return { worktreePath, branch, strategy: 'git-worktree' }
}

export async function readWorktreeDiff(worktreePath: string, basePath?: string) {
  const result = await runCommand(['git', 'diff', '--no-ext-diff'], { cwd: worktreePath })
  if (result.stdout.trim()) {
    return result.stdout
  }

  if (basePath) {
    return readFilesystemDiff(basePath, worktreePath)
  }

  return result.stdout
}

export async function readWorktreeStatus(worktreePath: string) {
  const result = await runCommand(['git', 'status', '--short'], { cwd: worktreePath })
  return result.stdout
}

export async function applyUnifiedDiff(worktreePath: string, diffPath: string) {
  const check = await runCommand(['git', 'apply', '--check', diffPath], { cwd: worktreePath })
  if (check.exitCode !== 0) {
    return check
  }

  return runCommand(['git', 'apply', '--whitespace=nowarn', diffPath], { cwd: worktreePath })
}

export async function applyFileEdits(worktreePath: string, fileEdits: FileEdit[]) {
  for (const edit of fileEdits) {
    const targetPath = path.resolve(worktreePath, edit.path)
    if (!targetPath.startsWith(`${path.resolve(worktreePath)}${path.sep}`)) {
      return {
        ok: false,
        error: `Refused to write outside the worktree: ${edit.path}`,
      }
    }

    await ensureParentDir(targetPath)
    await Bun.write(targetPath, edit.content)
  }

  return { ok: true as const }
}

export async function createWorktreeSnapshot(input: {
  repoRoot: string
  stateRoot: string
  taskId: string
  worktreePath: string
  packetId: string
  attempt: number
}) {
  const snapshotRoot = resolveRepoPath(
    input.repoRoot,
    path.join(input.stateRoot, 'snapshots', input.taskId)
  )
  await runCommand(['mkdir', '-p', snapshotRoot], { cwd: input.repoRoot })
  const snapshotPath = path.join(snapshotRoot, `${input.packetId}-attempt-${input.attempt}`)
  const result = await syncTree(input.worktreePath, snapshotPath)
  if (result.exitCode !== 0) {
    throw new Error(`Failed to create worktree snapshot: ${result.stderr || result.stdout}`)
  }
  return snapshotPath
}

export async function restoreWorktreeSnapshot(snapshotPath: string, worktreePath: string) {
  const result = await syncTree(snapshotPath, worktreePath)
  if (result.exitCode !== 0) {
    throw new Error(`Failed to restore worktree snapshot: ${result.stderr || result.stdout}`)
  }
}

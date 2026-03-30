#!/usr/bin/env bun
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dir, '..')
const DEFAULT_TARGETS = ['bun-darwin-arm64', 'bun-darwin-x64', 'bun-linux-arm64', 'bun-linux-x64']

type Options = {
  outdir: string
  targets: string[]
  version: string
}

function parseArgs(argv: string[]): Partial<Options> {
  const options: Partial<Options> = {}

  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index]
    const next = argv[index + 1]

    if (token === '--outdir' && next) {
      options.outdir = next
      index += 1
      continue
    }

    if (token === '--targets' && next) {
      options.targets = next
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
      index += 1
      continue
    }

    if (token === '--version' && next) {
      options.version = next
      index += 1
    }
  }

  return options
}

async function runCommand(cmd: string[]) {
  const process = Bun.spawn({
    cmd,
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ])

  if (exitCode !== 0) {
    throw new Error(`Command failed (${cmd.join(' ')}):\n${stdout}${stderr}`)
  }
}

function binaryName(baseName: string, target: string) {
  return target.includes('windows') ? `${baseName}.exe` : baseName
}

async function sha256(filePath: string) {
  const buffer = await Bun.file(filePath).arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
}

async function compileExecutable(entrypoint: string, target: string, outfile: string) {
  await runCommand([
    'bun',
    'build',
    '--compile',
    `--target=${target}`,
    `--outfile=${outfile}`,
    path.join(REPO_ROOT, entrypoint),
  ])
}

async function packageTarget(target: string, version: string, outdir: string) {
  const stageName = `worktree-${version}-${target}`
  const stageDir = path.join(outdir, stageName)
  const binDir = path.join(stageDir, 'bin')
  const archivePath = path.join(outdir, `${stageName}.tar.gz`)

  await rm(stageDir, { recursive: true, force: true })
  await rm(archivePath, { force: true })
  await rm(`${archivePath}.sha256`, { force: true })
  await mkdir(binDir, { recursive: true })

  await compileExecutable(
    'apps/cli/src/index.ts',
    target,
    path.join(binDir, binaryName('worktree', target))
  )
  await compileExecutable(
    'apps/brokerd/src/index.ts',
    target,
    path.join(binDir, binaryName('worktreed', target))
  )

  await copyFile(path.join(REPO_ROOT, 'README.md'), path.join(stageDir, 'README.md'))
  await copyFile(path.join(REPO_ROOT, 'LICENSE'), path.join(stageDir, 'LICENSE'))
  await Bun.write(
    path.join(stageDir, 'INSTALL.txt'),
    [
      `Worktree ${version}`,
      '',
      'Install by copying the binaries in ./bin into a directory on your PATH.',
      'Then run `worktree` inside a repository to launch the terminal UI and guided setup.',
      '',
      'The worktree CLI expects the companion `worktreed` binary to be installed beside it.',
      '',
    ].join('\n')
  )

  await runCommand(['tar', '-czf', archivePath, '-C', outdir, stageName])
  const digest = await sha256(archivePath)
  await Bun.write(`${archivePath}.sha256`, `${digest}  ${path.basename(archivePath)}\n`)
}

async function resolveVersion(explicitVersion?: string) {
  if (explicitVersion) {
    return explicitVersion
  }

  const packageJson = (await Bun.file(path.join(REPO_ROOT, 'package.json')).json()) as {
    version?: string
  }

  return `v${packageJson.version ?? '0.1.0'}`
}

async function main() {
  const parsed = parseArgs(Bun.argv)
  const outdir = path.resolve(REPO_ROOT, parsed.outdir ?? 'dist/release')
  const version = await resolveVersion(parsed.version)
  const targets = parsed.targets?.length ? parsed.targets : DEFAULT_TARGETS

  await rm(outdir, { recursive: true, force: true })
  await mkdir(outdir, { recursive: true })

  for (const target of targets) {
    console.log(`Building ${target}`)
    await packageTarget(target, version, outdir)
  }

  console.log(`Release artifacts written to ${outdir}`)
}

void main()

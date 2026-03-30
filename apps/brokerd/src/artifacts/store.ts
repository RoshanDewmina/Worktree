import path from 'node:path'
import type { Artifact } from '@worktree/contracts'
import { createId, nowIso, resolveRepoPath } from '@worktree/shared'
import { runCommand } from '../repo/command'

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return hex(digest)
}

export class ArtifactStore {
  constructor(
    private readonly repoRoot: string,
    private readonly stateRoot: string
  ) {}

  private taskRunDir(taskId: string) {
    return resolveRepoPath(this.repoRoot, path.join(this.stateRoot, 'runs', taskId))
  }

  async ensureTaskRunDir(taskId: string) {
    const runDir = this.taskRunDir(taskId)
    await runCommand(['mkdir', '-p', runDir], { cwd: this.repoRoot })
    await Bun.write(path.join(runDir, '.gitkeep'), '')
    return runDir
  }

  async writeArtifact(input: {
    taskId: string
    packetId?: string
    kind: Artifact['kind']
    fileName: string
    mimeType: string
    content: string
  }): Promise<Artifact> {
    const runDir = await this.ensureTaskRunDir(input.taskId)
    const filePath = path.join(runDir, input.fileName)
    await Bun.write(filePath, input.content)
    const sizeBytes = input.content.length

    return {
      id: createId('art'),
      taskId: input.taskId,
      packetId: input.packetId,
      kind: input.kind,
      path: filePath,
      sha256: await sha256(input.content),
      mimeType: input.mimeType,
      sizeBytes,
      createdAt: nowIso(),
    }
  }

  async writeJsonArtifact(input: {
    taskId: string
    packetId?: string
    kind: Artifact['kind']
    fileName: string
    payload: unknown
  }) {
    return this.writeArtifact({
      ...input,
      mimeType: 'application/json',
      content: JSON.stringify(input.payload, null, 2),
    })
  }
}

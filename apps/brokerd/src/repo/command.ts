export interface CommandResult {
  stdout: string
  stderr: string
  exitCode: number
  timedOut?: boolean
  truncated?: boolean
}

async function readStream(stream: ReadableStream<Uint8Array> | null | undefined, maxBytes: number) {
  if (!stream) {
    return { text: '', truncated: false }
  }

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  let truncated = false

  while (true) {
    const { done, value } = await reader.read()
    if (done || !value) {
      break
    }

    if (totalBytes + value.byteLength > maxBytes) {
      const remaining = Math.max(0, maxBytes - totalBytes)
      if (remaining > 0) {
        chunks.push(value.slice(0, remaining))
      }
      truncated = true
      await reader.cancel()
      break
    }

    chunks.push(value)
    totalBytes += value.byteLength
  }

  const merged = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }

  const text = new TextDecoder().decode(merged)
  return {
    text: truncated ? `${text}\n[output truncated]` : text,
    truncated,
  }
}

export async function runCommand(
  cmd: string[],
  options: {
    cwd: string
    stdin?: string
    env?: Record<string, string | undefined>
    timeoutMs?: number
    maxOutputBytes?: number
  }
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxOutputBytes = options.maxOutputBytes ?? 128_000
  const subprocess = Bun.spawn({
    cmd,
    cwd: options.cwd,
    env: {
      ...process.env,
      ...options.env,
    },
    stdin: options.stdin ? 'pipe' : null,
    stdout: 'pipe',
    stderr: 'pipe',
  })

  if (options.stdin) {
    subprocess.stdin?.write(options.stdin)
    subprocess.stdin?.end()
  }

  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    subprocess.kill()
  }, timeoutMs)

  const [stdout, stderr, exitCode] = await Promise.all([
    readStream(subprocess.stdout, maxOutputBytes),
    readStream(subprocess.stderr, maxOutputBytes),
    subprocess.exited,
  ]).finally(() => {
    clearTimeout(timeout)
  })

  return {
    stdout: stdout.text,
    stderr: stderr.text,
    exitCode,
    timedOut,
    truncated: stdout.truncated || stderr.truncated,
  }
}

export async function runShellCommand(
  command: string,
  cwd: string,
  options?: {
    timeoutMs?: number
    maxOutputBytes?: number
    env?: Record<string, string | undefined>
  }
) {
  return runCommand(['/bin/zsh', '-lc', command], {
    cwd,
    timeoutMs: options?.timeoutMs,
    maxOutputBytes: options?.maxOutputBytes,
    env: options?.env,
  })
}

export async function assertCommand(cmd: string[], cwd: string, label: string) {
  const result = await runCommand(cmd, { cwd })

  if (result.exitCode !== 0) {
    throw new Error(`${label} failed (${result.exitCode}): ${result.stderr || result.stdout}`)
  }

  return result
}

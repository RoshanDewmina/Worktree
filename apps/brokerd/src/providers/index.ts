import path from 'node:path'
import type {
  EditorResult,
  FileEdit,
  PlannerResult,
  Policy,
  RepoScanSummary,
  Task,
  TaskPacket,
} from '@worktree/contracts'
import {
  buildEditorPrompt,
  buildPlannerPrompt,
  buildReviewerPrompt,
  mockPlanFromPrompt,
} from '@worktree/prompt-templates'
import type { BrokerConfig } from '@worktree/shared'
import {
  calculateEstimatedCostCents,
  clamp,
  createId,
  extractJsonObject,
  matchesAnyGlob,
  nowIso,
} from '@worktree/shared'
import { runCommand } from '../repo/command'

interface TextInvocation {
  provider: string
  model: string
  prompt: string
  system?: string
  maxOutputTokens?: number
  cwd?: string
  maxBudgetUsd?: number
  jsonSchema?: string
}

interface RawUsage {
  inputTokens: number
  outputTokens: number
  exactCostCents?: number
  raw?: Record<string, unknown>
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string
): Promise<T> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!response.ok) {
      throw new Error(`${label} failed: ${response.status} ${await response.text()}`)
    }

    return (await response.json()) as T
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`${label} timed out after ${timeoutMs}ms`)
    }

    throw error
  }
}

function asRecord(value: unknown) {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

function asTextParts(value: unknown) {
  return Array.isArray(value)
    ? value
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Record<string, unknown> => !!entry)
    : []
}

function safeUsage(value: Partial<RawUsage> | undefined): RawUsage {
  return {
    inputTokens: value?.inputTokens ?? 0,
    outputTokens: value?.outputTokens ?? 0,
    exactCostCents: value?.exactCostCents,
    raw: value?.raw,
  }
}

function extractOpenAIUsage(payload: Record<string, unknown>): RawUsage {
  const usage = asRecord(payload.usage)
  return safeUsage({
    inputTokens: Number(usage?.input_tokens ?? 0),
    outputTokens: Number(usage?.output_tokens ?? 0),
    raw: usage,
  })
}

function extractAnthropicUsage(payload: Record<string, unknown>): RawUsage {
  const usage = asRecord(payload.usage)
  return safeUsage({
    inputTokens: Number(usage?.input_tokens ?? 0),
    outputTokens: Number(usage?.output_tokens ?? 0),
    raw: usage,
  })
}

function extractGeminiUsage(payload: Record<string, unknown>): RawUsage {
  const usage = asRecord(payload.usageMetadata)
  return safeUsage({
    inputTokens: Number(usage?.promptTokenCount ?? 0),
    outputTokens: Number(usage?.candidatesTokenCount ?? 0),
    raw: usage,
  })
}

function extractClaudeCodeUsage(payload: Record<string, unknown>): RawUsage {
  const usage = asRecord(payload.usage)
  return safeUsage({
    inputTokens:
      Number(usage?.input_tokens ?? 0) +
      Number(usage?.cache_creation_input_tokens ?? 0) +
      Number(usage?.cache_read_input_tokens ?? 0),
    outputTokens: Number(usage?.output_tokens ?? 0),
    exactCostCents: Math.round(Number(payload.total_cost_usd ?? 0) * 100),
    raw: payload,
  })
}

function extractOllamaUsage(payload: Record<string, unknown>): RawUsage {
  return safeUsage({
    inputTokens: Number(payload.prompt_eval_count ?? 0),
    outputTokens: Number(payload.eval_count ?? 0),
    raw: payload,
  })
}

function parseEditorJson(
  text: string
): Pick<EditorResult, 'patch' | 'fileEdits' | 'summary' | 'confidence' | 'touchedFiles'> {
  const json = extractJsonObject<Record<string, unknown>>(text)
  const summary =
    typeof json.summary === 'string'
      ? json.summary
      : typeof json.response === 'string'
        ? json.response
        : typeof json.message === 'string'
          ? json.message
          : text.trim() || 'Model completed'
  const fileEdits = Array.isArray(json.fileEdits)
    ? json.fileEdits
        .map((value) => asRecord(value))
        .filter((value): value is Record<string, unknown> => !!value)
        .map(
          (value): FileEdit => ({
            path: typeof value.path === 'string' ? value.path : '',
            content: typeof value.content === 'string' ? value.content : '',
          })
        )
        .filter((value) => value.path.length > 0)
    : []

  return {
    patch: typeof json.patch === 'string' ? json.patch : '',
    fileEdits,
    summary,
    confidence: clamp(
      typeof json.confidence === 'number' ? json.confidence : Number(json.confidence ?? 0.5),
      0,
      1
    ),
    touchedFiles: Array.isArray(json.touchedFiles)
      ? json.touchedFiles.filter((value): value is string => typeof value === 'string')
      : [],
  }
}

function isProbablyTextFile(filePath: string) {
  return !/\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|tar|mov|mp4|mp3|wav|lockb)$/i.test(filePath)
}

async function collectPacketContext(rootPath: string, packet: TaskPacket, repo: RepoScanSummary) {
  const result = await runCommand(
    ['git', 'ls-files', '--cached', '--others', '--exclude-standard'],
    {
      cwd: rootPath,
      timeoutMs: 30_000,
      maxOutputBytes: 256_000,
    }
  )

  const allFiles = result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((file) => isProbablyTextFile(file))
    .filter((file) =>
      packet.fileScope.exclude.length > 0 ? !matchesAnyGlob(file, packet.fileScope.exclude) : true
    )

  const matchingFiles =
    packet.fileScope.include.length > 0
      ? allFiles.filter((file) => matchesAnyGlob(file, packet.fileScope.include))
      : allFiles

  const prioritized = [...matchingFiles].sort((left, right) => {
    const leftScore = (repo.sampleFiles?.includes(left) ? -10 : 0) + left.length
    const rightScore = (repo.sampleFiles?.includes(right) ? -10 : 0) + right.length
    return leftScore - rightScore
  })

  const selected = prioritized.slice(0, Math.min(Math.max(packet.fileScope.maxFiles, 1), 8))
  const sections: string[] = []
  let totalBytes = 0
  const maxBytes = 24_000

  for (const file of selected) {
    const absolutePath = path.join(rootPath, file)
    const candidate = Bun.file(absolutePath)
    if (!(await candidate.exists())) {
      continue
    }

    let content = await candidate.text()
    if (!content.trim()) {
      continue
    }

    if (content.length > 4_000) {
      content = `${content.slice(0, 4_000)}\n...[truncated]`
    }

    if (totalBytes + content.length > maxBytes) {
      break
    }

    totalBytes += content.length
    sections.push(`FILE: ${file}\n${content}`)
  }

  if (sections.length === 0) {
    return 'Relevant file contents: none available.'
  }

  return `Relevant file contents:\n\n${sections.join('\n\n---\n\n')}`
}

const plannerSchema = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'approach', 'packets'],
  properties: {
    summary: { type: 'string' },
    approach: {
      type: 'array',
      items: { type: 'string' },
    },
    packets: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['goal', 'fileScope', 'constraints', 'inputs'],
        properties: {
          goal: { type: 'string' },
          fileScope: {
            type: 'object',
            additionalProperties: false,
            required: ['include', 'exclude', 'maxFiles'],
            properties: {
              include: { type: 'array', items: { type: 'string' } },
              exclude: { type: 'array', items: { type: 'string' } },
              maxFiles: { type: 'integer', minimum: 1 },
            },
          },
          constraints: { type: 'array', items: { type: 'string' } },
          inputs: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
})

const editorSchema = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'confidence', 'touchedFiles', 'patch'],
  properties: {
    summary: { type: 'string' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    touchedFiles: { type: 'array', items: { type: 'string' } },
    patch: { type: 'string' },
    fileEdits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'content'],
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
      },
    },
  },
})

export class ProviderRegistry {
  constructor(private readonly config: BrokerConfig) {}

  private getProviderSettings(provider: string) {
    const settings = this.config.providers[provider]
    if (!settings) {
      throw new Error(`Unknown provider: ${provider}`)
    }
    return settings
  }

  private async invokeText(input: TextInvocation) {
    const settings = this.getProviderSettings(input.provider)
    const requestTimeoutMs = this.config.runtime.commandTimeoutMs

    if (settings.kind === 'mock') {
      return {
        text: JSON.stringify(
          {
            summary: `Mock provider response for ${input.model}`,
            confidence: 0.85,
            touchedFiles: [],
            patch: '',
            packets: [],
            approach: [],
          },
          null,
          2
        ),
        usage: { inputTokens: 0, outputTokens: 0, raw: { kind: 'mock' } },
        raw: { kind: 'mock', createdAt: nowIso() },
      }
    }

    if (settings.kind === 'claude-code') {
      const command = settings.command ?? 'claude'
      const args = [
        command,
        '-p',
        input.prompt,
        '--output-format',
        'json',
        '--tools',
        '',
        '--permission-mode',
        'plan',
        '--model',
        input.model,
      ]

      if (input.system) {
        args.push('--system-prompt', input.system)
      }

      if (input.jsonSchema) {
        args.push('--json-schema', input.jsonSchema)
      }

      if (input.maxBudgetUsd && input.maxBudgetUsd > 0) {
        args.push('--max-budget-usd', input.maxBudgetUsd.toFixed(2))
      }

      if (Array.isArray(settings.args) && settings.args.length > 0) {
        args.push(...settings.args)
      }

      const result = await runCommand(args, {
        cwd: input.cwd ?? process.cwd(),
        timeoutMs: 300_000,
        maxOutputBytes: 256_000,
      })

      if (result.exitCode !== 0) {
        throw new Error(`Claude Code provider failed: ${result.stderr || result.stdout}`)
      }

      const payload = JSON.parse(result.stdout) as Record<string, unknown>
      const structuredOutput = asRecord(payload.structured_output)
      return {
        text: structuredOutput ? JSON.stringify(structuredOutput) : String(payload.result ?? ''),
        usage: extractClaudeCodeUsage(payload),
        raw: payload,
      }
    }

    if (settings.kind === 'ollama') {
      const payload = await fetchJson<Record<string, unknown>>(
        settings.baseUrl ?? 'http://127.0.0.1:11434/api/chat',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: input.model,
            stream: false,
            format: 'json',
            keep_alive: '30m',
            options: {
              temperature: 0.1,
              num_ctx: 4096,
              num_predict: 512,
            },
            messages: [
              ...(input.system
                ? [
                    {
                      role: 'system',
                      content: input.system,
                    },
                  ]
                : []),
              {
                role: 'user',
                content: input.prompt,
              },
            ],
          }),
        },
        requestTimeoutMs,
        'Ollama provider'
      )
      const message = asRecord(payload.message)
      return {
        text: String(message?.content ?? ''),
        usage: extractOllamaUsage(payload),
        raw: payload,
      }
    }

    if (settings.kind === 'openai' || settings.kind === 'openai-compatible') {
      const apiKey = settings.apiKeyEnv ? process.env[settings.apiKeyEnv] : undefined
      const payload = await fetchJson<Record<string, unknown>>(
        settings.baseUrl ?? '',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: input.model,
            input: input.prompt,
            instructions: input.system,
            max_output_tokens: input.maxOutputTokens ?? 3000,
          }),
        },
        requestTimeoutMs,
        'OpenAI-compatible provider'
      )
      return {
        text: String(payload.output_text ?? ''),
        usage: extractOpenAIUsage(payload),
        raw: payload,
      }
    }

    if (settings.kind === 'anthropic') {
      const apiKey = settings.apiKeyEnv ? process.env[settings.apiKeyEnv] : undefined
      const payload = await fetchJson<Record<string, unknown>>(
        settings.baseUrl ?? '',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey ?? '',
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: input.maxOutputTokens ?? 3000,
            system: input.system,
            messages: [{ role: 'user', content: input.prompt }],
          }),
        },
        requestTimeoutMs,
        'Anthropic provider'
      )
      const parts = asTextParts(payload.content)
      return {
        text: parts
          .map((part) => part?.text ?? '')
          .join('\n')
          .trim(),
        usage: extractAnthropicUsage(payload),
        raw: payload,
      }
    }

    if (settings.kind === 'gemini') {
      const apiKey = settings.apiKeyEnv ? process.env[settings.apiKeyEnv] : undefined
      const payload = await fetchJson<Record<string, unknown>>(
        `${settings.baseUrl ?? ''}/models/${encodeURIComponent(input.model)}:generateContent?key=${encodeURIComponent(apiKey ?? '')}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            systemInstruction: input.system
              ? {
                  parts: [{ text: input.system }],
                }
              : undefined,
            contents: [
              {
                role: 'user',
                parts: [{ text: input.prompt }],
              },
            ],
            generationConfig: {
              responseMimeType: 'application/json',
            },
          }),
        },
        requestTimeoutMs,
        'Gemini provider'
      )
      const candidates = Array.isArray(payload.candidates) ? payload.candidates : []
      const firstCandidate = asRecord(candidates[0])
      const content = asRecord(firstCandidate?.content)
      const text = asTextParts(content?.parts)
        .map((part) => String(part.text ?? ''))
        .join('\n')
      return {
        text,
        usage: extractGeminiUsage(payload),
        raw: payload,
      }
    }

    throw new Error(`Unsupported provider kind: ${settings.kind}`)
  }

  private buildCost(
    taskId: string,
    stage: 'planner' | 'editor' | 'reviewer',
    provider: string,
    model: string,
    usage: RawUsage
  ) {
    return {
      id: createId('cost'),
      taskId,
      stage,
      provider,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      estimatedCostCents:
        usage.exactCostCents ??
        calculateEstimatedCostCents(
          this.config.pricing[provider],
          usage.inputTokens,
          usage.outputTokens
        ),
      createdAt: nowIso(),
      metadata: usage.raw,
    }
  }

  async plan(input: { task: Task; policy: Policy; repo: RepoScanSummary }): Promise<{
    result: PlannerResult
    costEntry: ReturnType<ProviderRegistry['buildCost']>
  }> {
    const assigned = input.policy.planner

    if (assigned.provider === 'mock') {
      const plan = mockPlanFromPrompt(input.task)
      return {
        result: {
          text: JSON.stringify(plan, null, 2),
          usage: { inputTokens: 0, outputTokens: 0 },
          raw: { kind: 'mock' },
          plan,
        },
        costEntry: this.buildCost(input.task.id, 'planner', assigned.provider, assigned.model, {
          inputTokens: 0,
          outputTokens: 0,
          raw: { kind: 'mock' },
        }),
      }
    }

    const model = await this.invokeText({
      provider: assigned.provider,
      model: assigned.model,
      prompt: buildPlannerPrompt(input),
      system: 'Plan software tasks in precise JSON.',
      jsonSchema: plannerSchema,
      maxOutputTokens: 3500,
      cwd: input.task.repoRoot,
      maxBudgetUsd: Math.max(
        0.01,
        Math.min(input.policy.planner.maxSpendCents, input.task.budget.estimatedRemainingCents) /
          100
      ),
    })

    const plan = extractJsonObject<PlannerResult['plan']>(model.text)

    return {
      result: {
        ...model,
        plan,
      },
      costEntry: this.buildCost(
        input.task.id,
        'planner',
        assigned.provider,
        assigned.model,
        model.usage
      ),
    }
  }

  async edit(input: {
    task: Task
    policy: Policy
    packet: TaskPacket
    repo: RepoScanSummary
    failureContext?: string
  }): Promise<{
    result: EditorResult
    costEntry: ReturnType<ProviderRegistry['buildCost']>
  }> {
    const assigned = input.packet.assignedModel

    if (assigned.provider === 'mock') {
      return {
        result: {
          text: '',
          raw: { kind: 'mock' },
          usage: { inputTokens: 0, outputTokens: 0 },
          summary:
            'Mock editor produced no patch. Configure a real editor provider or use dry-run.',
          confidence: 0.8,
          touchedFiles: [],
          patch: '',
          fileEdits: [],
        },
        costEntry: this.buildCost(input.task.id, 'editor', assigned.provider, assigned.model, {
          inputTokens: 0,
          outputTokens: 0,
          raw: { kind: 'mock' },
        }),
      }
    }

    const prompt = [
      buildEditorPrompt(input),
      await collectPacketContext(
        input.task.worktreePath ?? input.task.repoRoot,
        input.packet,
        input.repo
      ),
    ].join('\n\n')

    const model = await this.invokeText({
      provider: assigned.provider,
      model: assigned.model,
      prompt,
      system: 'Generate minimal code patches in strict JSON.',
      jsonSchema: editorSchema,
      maxOutputTokens: 6000,
      cwd: input.task.worktreePath ?? input.task.repoRoot,
      maxBudgetUsd:
        input.policy.editor.maxSpendCents && input.policy.editor.maxSpendCents > 0
          ? Math.max(
              0.01,
              Math.min(
                input.policy.editor.maxSpendCents,
                input.task.budget.estimatedRemainingCents
              ) / 100
            )
          : undefined,
    })

    return {
      result: {
        ...model,
        ...parseEditorJson(model.text),
      },
      costEntry: this.buildCost(
        input.task.id,
        'editor',
        assigned.provider,
        assigned.model,
        model.usage
      ),
    }
  }

  async review(input: {
    task: Task
    policy: Policy
    packet: TaskPacket
    repo: RepoScanSummary
    failureContext: string
  }): Promise<{
    result: EditorResult
    costEntry: ReturnType<ProviderRegistry['buildCost']>
  }> {
    const assigned = input.policy.reviewer

    if (assigned.provider === 'mock') {
      return {
        result: {
          text: '',
          raw: { kind: 'mock' },
          usage: { inputTokens: 0, outputTokens: 0 },
          summary: 'Mock reviewer produced no patch. Configure a real reviewer provider.',
          confidence: 0.9,
          touchedFiles: [],
          patch: '',
          fileEdits: [],
        },
        costEntry: this.buildCost(input.task.id, 'reviewer', assigned.provider, assigned.model, {
          inputTokens: 0,
          outputTokens: 0,
          raw: { kind: 'mock' },
        }),
      }
    }

    const prompt = [
      buildReviewerPrompt(input),
      await collectPacketContext(
        input.task.worktreePath ?? input.task.repoRoot,
        input.packet,
        input.repo
      ),
    ].join('\n\n')

    const model = await this.invokeText({
      provider: assigned.provider,
      model: assigned.model,
      prompt,
      system:
        'Recover failing coding tasks in strict JSON. Prefer fileEdits with full final file contents over patch unless a unified diff is unquestionably safe.',
      jsonSchema: editorSchema,
      maxOutputTokens: 6000,
      cwd: input.task.worktreePath ?? input.task.repoRoot,
      maxBudgetUsd:
        input.policy.reviewer.maxSpendCents && input.policy.reviewer.maxSpendCents > 0
          ? Math.max(
              0.01,
              Math.min(
                input.policy.reviewer.maxSpendCents,
                input.task.budget.estimatedRemainingCents
              ) / 100
            )
          : Math.max(0.01, input.task.budget.estimatedRemainingCents / 100),
    })

    return {
      result: {
        ...model,
        ...parseEditorJson(model.text),
      },
      costEntry: this.buildCost(
        input.task.id,
        'reviewer',
        assigned.provider,
        assigned.model,
        model.usage
      ),
    }
  }
}

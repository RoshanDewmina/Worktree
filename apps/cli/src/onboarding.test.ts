import { describe, expect, test } from 'bun:test'
import type { BrokerConfig } from '@worktree/shared'
import {
  createPolicyTemplate,
  detectVerifyCommandsFromScripts,
  selectRecommendedOllamaModel,
} from './onboarding'

const baseConfig: BrokerConfig = {
  server: {
    host: '127.0.0.1',
    port: 4318,
    dashboardOrigin: 'http://127.0.0.1:3000',
    dashboardOrigins: ['http://127.0.0.1:3000'],
  },
  storage: {
    stateRoot: '.worktree/state',
    databasePath: '.worktree/state/worktree.db',
  },
  runtime: {
    commandTimeoutMs: 120_000,
    verificationCommandTimeoutMs: 300_000,
    maxCommandOutputBytes: 128_000,
    taskLeaseTtlMs: 60_000,
    maxArtifactPreviewBytes: 48_000,
  },
  providers: {
    'claude-code': {
      kind: 'claude-code',
      defaultModel: 'claude-sonnet-4-6',
      command: 'claude',
      args: ['--effort', 'low'],
    },
    ollama: {
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/api/chat',
      defaultModel: 'qwen2.5-coder:3b',
    },
  },
  pricing: {
    'claude-code': {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    ollama: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
  },
}

describe('onboarding helpers', () => {
  test('prefers the fast qwen coder model when available', () => {
    const model = selectRecommendedOllamaModel([
      'deepseek-r1:8b',
      'qwen2.5-coder:7b',
      'qwen2.5-coder:3b',
    ])

    expect(model).toBe('qwen2.5-coder:3b')
  })

  test('maps common repo scripts into verify commands', () => {
    expect(
      detectVerifyCommandsFromScripts(
        {
          lint: 'biome check .',
          test: 'bun test',
          typecheck: 'tsc --noEmit',
        },
        'bun'
      )
    ).toEqual(['bun run lint', 'bun run typecheck', 'bun run test'])
  })

  test('builds an Ollama-friendly default policy', () => {
    const policy = createPolicyTemplate({
      profile: {
        version: 1,
        createdAt: '2026-03-30T00:00:00.000Z',
        updatedAt: '2026-03-30T00:00:00.000Z',
        defaults: {
          planner: {
            provider: 'claude-code',
            model: 'claude-sonnet-4-6',
          },
          reviewer: {
            provider: 'claude-code',
            model: 'claude-sonnet-4-6',
          },
          editor: {
            provider: 'ollama',
            model: 'qwen2.5-coder:3b',
          },
          defaultBudgetUsd: 1.5,
        },
        config: baseConfig,
      },
      verifyCommands: ['bun run lint', 'bun run test'],
      approvalMode: 'manual',
    })

    expect(policy.editor.maxSpendCents).toBe(0)
    expect(policy.reviewer.approvalMode).toBe('manual')
    expect(policy.verify.commands).toEqual(['bun run lint', 'bun run test'])
    expect(policy.thresholds.criticalPaths).toContain('packages/**')
    expect(policy.workspace.branchPrefix).toBe('worktree/')
  })
})

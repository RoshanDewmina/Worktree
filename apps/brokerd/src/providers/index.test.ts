import { describe, expect, test } from 'bun:test'
import type { Policy, Task } from '@worktree/contracts'
import type { BrokerConfig } from '@worktree/shared'
import { DEFAULT_RUNTIME_CONFIG, makeBudgetState } from '@worktree/shared'
import { ProviderRegistry } from './index'

const mockConfig = {
  server: {
    host: '127.0.0.1',
    port: 4318,
    dashboardOrigin: 'http://127.0.0.1:3000',
  },
  storage: {
    stateRoot: '.worktree/state',
    databasePath: '.worktree/state/worktree.db',
  },
  runtime: DEFAULT_RUNTIME_CONFIG,
  providers: {
    mock: {
      kind: 'mock',
      defaultModel: 'scripted-v1',
    },
  },
  pricing: {
    mock: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
  },
} satisfies BrokerConfig

const baseTask: Task = {
  id: 'task_test',
  sessionId: 'session_test',
  repoRoot: '/tmp/repo',
  prompt: 'Add a login page',
  status: 'queued',
  mode: 'dry-run',
  policyId: 'default',
  budget: makeBudgetState(150),
  finalArtifactIds: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

const basePolicy: Policy = {
  id: 'default',
  planner: {
    provider: 'mock',
    model: 'scripted-v1',
    maxSpendCents: 50,
  },
  editor: {
    provider: 'mock',
    model: 'scripted-v1',
    maxRetries: 2,
  },
  reviewer: {
    provider: 'mock',
    model: 'scripted-v1',
    approvalMode: 'manual',
  },
  escalation: [],
  verify: {
    profile: 'default',
    commands: ['bun test'],
  },
  workspace: {
    strategy: 'git-worktree',
    branchPrefix: 'worktree/',
  },
  thresholds: {
    minConfidence: 0.55,
    criticalPaths: [],
  },
}

describe('ProviderRegistry', () => {
  test('creates a plan with the mock provider', async () => {
    const registry = new ProviderRegistry(mockConfig)
    const response = await registry.plan({
      task: baseTask,
      policy: basePolicy,
      repo: {
        repoRoot: '/tmp/repo',
        branch: 'main',
        trackedFileCount: 0,
        topDirectories: [],
        extensionCounts: [],
      },
    })

    expect(response.result.plan.packets.length).toBeGreaterThan(0)
    expect(response.costEntry.estimatedCostCents).toBe(0)
  })

  test('returns a mock editor result without crashing', async () => {
    const registry = new ProviderRegistry(mockConfig)
    const packet = {
      id: 'packet_test',
      taskId: baseTask.id,
      role: 'editor' as const,
      goal: 'Add a login page',
      fileScope: {
        include: [],
        exclude: [],
        maxFiles: 4,
      },
      constraints: [],
      inputs: [],
      assignedModel: {
        provider: 'mock',
        model: 'scripted-v1',
      },
      attempt: 0,
      status: 'ready' as const,
    }

    const response = await registry.edit({
      task: baseTask,
      policy: basePolicy,
      packet,
      repo: {
        repoRoot: '/tmp/repo',
        branch: 'main',
        trackedFileCount: 0,
        topDirectories: [],
        extensionCounts: [],
      },
    })

    expect(response.result.summary).toContain('Mock editor')
    expect(response.result.patch).toBe('')
  })
})

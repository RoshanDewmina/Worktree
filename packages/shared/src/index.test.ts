import { describe, expect, test } from 'bun:test'
import { extractJsonObject, formatUsd, matchesAnyGlob, matchesGlob, updateBudget } from './index'

describe('shared helpers', () => {
  test('matches glob patterns for repo paths', () => {
    expect(matchesGlob('apps/brokerd/src/index.ts', 'apps/brokerd/**')).toBe(true)
    expect(matchesAnyGlob('packages/contracts/src/index.ts', ['apps/**', 'packages/**'])).toBe(true)
    expect(matchesGlob('README.md', 'apps/**')).toBe(false)
  })

  test('extracts first json object from model output', () => {
    const payload = extractJsonObject<{ ok: boolean }>('noise {"ok":true} tail')
    expect(payload.ok).toBe(true)
  })

  test('updates budget totals', () => {
    const budget = updateBudget(
      {
        currency: 'USD',
        capCents: 150,
        reservedCents: 20,
        spentCents: 0,
        estimatedRemainingCents: 130,
        byProvider: {},
        byModel: {},
        hardStop: false,
      },
      'mock',
      'scripted-v1',
      15
    )

    expect(budget.spentCents).toBe(15)
    expect(budget.estimatedRemainingCents).toBe(115)
    expect(formatUsd(budget.spentCents)).toBe('$0.15')
  })
})

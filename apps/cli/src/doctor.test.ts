import { describe, expect, test } from 'bun:test'
import { doctorOverallStatus } from './doctor'

describe('doctor status', () => {
  test('returns fail when any check fails', () => {
    expect(
      doctorOverallStatus([
        { id: 'a', label: 'A', status: 'pass', summary: 'ok' },
        { id: 'b', label: 'B', status: 'fail', summary: 'bad' },
      ])
    ).toBe('fail')
  })

  test('returns warn when there are warnings but no failures', () => {
    expect(
      doctorOverallStatus([
        { id: 'a', label: 'A', status: 'pass', summary: 'ok' },
        { id: 'b', label: 'B', status: 'warn', summary: 'check me' },
      ])
    ).toBe('warn')
  })
})

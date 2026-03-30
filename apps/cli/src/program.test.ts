import { describe, expect, test } from 'bun:test'
import { createProgram } from './program'

describe('cli program', () => {
  test('registers the main interactive and scripted commands', () => {
    const noop = async () => {}
    const program = createProgram({
      onboard: noop,
      setup: noop,
      init: noop,
      tui: noop,
      run: async () => {},
      status: async () => {},
      resume: async () => {},
      approve: async () => {},
      reject: async () => {},
      cancel: async () => {},
      doctor: async () => {},
    })

    const names = program.commands.map((command) => command.name())
    expect(names).toEqual([
      'onboard',
      'setup',
      'init',
      'tui',
      'console',
      'run',
      'status',
      'resume',
      'approve',
      'reject',
      'cancel',
      'doctor',
    ])
    expect(program.commands.find((command) => command.name() === 'console')?.aliases()).toContain(
      'interactive'
    )
  })
})

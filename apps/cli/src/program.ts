import { Command } from 'commander'

export interface CommandHandlers {
  onboard: (options: { yes?: boolean }) => Promise<void>
  setup: (options: { yes?: boolean }) => Promise<void>
  init: (options: { yes?: boolean }) => Promise<void>
  tui: (options: { yes?: boolean }) => Promise<void>
  run: (
    prompt: string,
    options: { budget?: string; dryRun?: boolean; yes?: boolean }
  ) => Promise<void>
  status: (taskId?: string, options?: { yes?: boolean }) => Promise<void>
  resume: (taskId: string, options?: { yes?: boolean }) => Promise<void>
  approve: (taskId: string, options?: { yes?: boolean }) => Promise<void>
  reject: (taskId: string, reason?: string, options?: { yes?: boolean }) => Promise<void>
  cancel: (taskId: string, options?: { yes?: boolean }) => Promise<void>
  doctor: (options?: { yes?: boolean }) => Promise<void>
}

export function createProgram(handlers: CommandHandlers) {
  const program = new Command()
  program
    .name('worktree')
    .description('Local-first coding orchestration with a full-screen terminal UI')
    .showHelpAfterError()

  const yesOption = [
    '-y, --yes',
    'Accept recommended defaults and skip interactive prompts',
  ] as const

  program
    .command('onboard')
    .description('Run first-time setup and repo initialization')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.onboard(options)
    })

  program
    .command('setup')
    .description('Configure machine-level defaults only')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.setup(options)
    })

  program
    .command('init')
    .description('Generate repo-level config in the current repo')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.init(options)
    })

  program
    .command('tui')
    .description('Launch the full-screen Worktree terminal app')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.tui(options)
    })

  program
    .command('console')
    .alias('interactive')
    .description('Compatibility alias for `worktree tui`')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.tui(options)
    })

  program
    .command('run')
    .description('Submit a task in scripted mode')
    .argument('<prompt...>', 'Task prompt')
    .option('--budget <usd>', 'Budget cap in USD')
    .option('--dry-run', 'Plan and inspect without mutating the repo')
    .option(...yesOption)
    .action(async (promptParts: string[], options) => {
      await handlers.run(promptParts.join(' ').trim(), options)
    })

  program
    .command('status')
    .description('Show task status or list recent tasks')
    .argument('[taskId]', 'Task id')
    .option(...yesOption)
    .action(async (taskId: string | undefined, options) => {
      await handlers.status(taskId, options)
    })

  program
    .command('resume')
    .description('Resume a paused task')
    .argument('<taskId>', 'Task id')
    .option(...yesOption)
    .action(async (taskId: string, options) => {
      await handlers.resume(taskId, options)
    })

  program
    .command('approve')
    .description('Approve a paused escalation and continue')
    .argument('<taskId>', 'Task id')
    .option(...yesOption)
    .action(async (taskId: string, options) => {
      await handlers.approve(taskId, options)
    })

  program
    .command('reject')
    .description('Reject a paused escalation')
    .argument('<taskId>', 'Task id')
    .argument('[reason...]', 'Optional rejection reason')
    .option(...yesOption)
    .action(async (taskId: string, reasonParts: string[], options) => {
      const reason = reasonParts.join(' ').trim() || undefined
      await handlers.reject(taskId, reason, options)
    })

  program
    .command('cancel')
    .description('Cancel an in-flight task')
    .argument('<taskId>', 'Task id')
    .option(...yesOption)
    .action(async (taskId: string, options) => {
      await handlers.cancel(taskId, options)
    })

  program
    .command('doctor')
    .description('Check local tools, credentials, repo config, and daemon health')
    .option(...yesOption)
    .action(async (options) => {
      await handlers.doctor(options)
    })

  return program
}

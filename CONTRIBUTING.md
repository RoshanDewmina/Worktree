# Contributing to Worktree

## Before You Start

- Read the [README](./README.md) for installation and product context.
- Use issues for bugs and feature requests before starting large changes.
- Keep changes narrow, testable, and explainable.

## Local Setup

```bash
bun install
bun run dev:worktreed:hot
bun run dev:dashboard
```

If you are testing the CLI itself, run:

```bash
worktree onboard
worktree run "your task here" --dry-run
```

## Validation

Run these before opening a pull request:

```bash
bun run lint
bun run test
bun run typecheck
bun run build
```

## Pull Request Expectations

- describe the user-visible change clearly
- include validation output
- include screenshots or terminal output when UI or CLI behavior changed
- avoid unrelated refactors in the same PR
- update docs when commands, defaults, or onboarding behavior changes

## Areas That Need Extra Care

- policy and budget enforcement
- verification behavior
- provider adapters
- onboarding and install flow
- artifacts and resumability

## Security

Do not open public issues for vulnerabilities. Follow [SECURITY.md](./SECURITY.md).

# Worktree

Local-first, MCP-native, budget-aware coding orchestration for serious repo work.

Worktree routes expensive reasoning to premium models, keeps execution local by default, runs verification after every edit loop, and records exactly why spend and escalation happened. The product goal is simple: premium models think, cheaper or local models execute, verification decides whether to escalate.

## Why Worktree

- local-first control plane with explicit artifacts and resumable state
- repo-owned policy in `.worktree/`
- budget caps and spend ledgers per task
- isolated worktrees by default
- premium escalation only when policy or verification says it is necessary

## Install

Today the easiest source install is:

```bash
curl -fsSL https://raw.githubusercontent.com/RoshanDewmina/Worktree/main/install.sh | bash
```

That installs the repo into `~/.local/share/worktree`, links `worktree` into `~/.local/bin`, and keeps the legacy `broker` alias for compatibility.

Prerequisites:

- `git`
- `bun`
- optional: `ollama`
- optional: `claude`

## First Run

Inside the repository you want to work on:

```bash
worktree onboard
worktree run "add auth to admin dashboard" --budget 1.50
```

`worktree onboard` does two things:

1. machine setup
2. repo initialization

It detects Claude Code, Ollama, common API keys, and repo verification scripts, then writes:

- machine profile: `~/.config/worktree/profile.yaml`
- repo config: `.worktree/config.yaml`
- repo policy: `.worktree/policies/default.yaml`
- repo verification profile: `.worktree/verify/default.yaml`

Legacy `.broker/` repos are still detected and supported automatically.

## Current Product Surface

- `worktree onboard`
- `worktree setup`
- `worktree init`
- `worktree run`
- `worktree status`
- `worktree console`
- `worktree approve`
- `worktree reject`
- `worktree resume`
- `worktree cancel`

## Local Development

```bash
bun install
bun run dev:worktreed:hot
bun run dev:dashboard
worktree onboard
worktree run "add auth to admin dashboard"
```

Validation commands:

- `bun run lint`
- `bun run test`
- `bun run typecheck`
- `bun run build`

## Repository Layout

- `apps/brokerd/`: local daemon and orchestration engine
- `apps/cli/`: interactive CLI and onboarding flow
- `apps/dashboard/`: Next.js control plane UI
- `packages/`: shared contracts, utilities, prompt templates, MCP helpers
- `.worktree/`: repo-controlled config, policy, and verification defaults

## Open Source

- License: [MIT](./LICENSE)
- Contributing: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Security: [SECURITY.md](./SECURITY.md)
- Support: [SUPPORT.md](./SUPPORT.md)
- Code of conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)

## Status

Worktree is in active development. The core orchestration loop, onboarding flow, local dashboard, resumable task state, and verification-first routing are working. Public install/distribution, deeper MCP coverage, and more complete release automation are still evolving.

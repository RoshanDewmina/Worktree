# Broker

Local-first, MCP-native, budget-aware coding orchestration for serious repo work.

## What Exists Today

- Bun workspaces with a native Bun broker daemon and CLI
- Next.js dashboard that reads live task state from the broker
- SQLite-backed task, packet, event, artifact, and cost state
- Repo-controlled config and policy files in `.broker/`
- Planner, editor, reviewer, and verifier orchestration with resumable tasks
- Fetch-based provider adapters for `mock`, `openai`, `anthropic`, `gemini`, `ollama`, and `openai-compatible`

## Quick Start

1. `bun install`
2. Run machine setup once: `bun run broker:setup`
3. Initialize the current repository once: `bun run broker:init`
4. Start the broker in one terminal: `bun run dev:brokerd:hot`
5. Start the dashboard in another terminal: `bun run dev:dashboard`
6. Submit a task from the CLI: `bun apps/cli/src/index.ts run "add auth to admin dashboard"`

The setup wizard detects Claude Code, Ollama, and common API keys, then writes a machine profile so most users never need to hand-author broker YAML. The repo init step inspects `package.json` scripts, generates verification commands, and writes `.broker/` defaults for the current repository.

The repo is wired for real-provider testing with Claude Code as planner/reviewer and Ollama `qwen2.5-coder:3b` as the recommended fast local editor on Apple Silicon. `qwen2.5-coder:7b` remains a higher-quality option if you want a slower local loop. Update `.broker/config.yaml` and `.broker/policies/default.yaml` if you want a different provider mix for this repo.

## Commands

- `bun run broker:setup`
- `bun run broker:init`
- `bun run broker:console`
- `bun run dev:brokerd`
- `bun run dev:dashboard`
- `bun run lint`
- `bun run format`
- `bun run test`
- `bun run typecheck`

## Onboarding Flow

1. `broker setup` writes your machine profile to `~/.config/broker/profile.yaml`
2. `broker init` writes repo config, policy, and verify defaults into `.broker/`
3. `broker run` and `broker console` will auto-start guided setup if the repo has not been initialized yet

## Core Ideas

- Premium models decide
- Local models execute
- Verification governs retries and escalation
- Every task produces explicit logs, artifacts, costs, and a resumable state trail

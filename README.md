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
2. Start the broker in one terminal: `bun run dev:brokerd:hot`
3. Start the dashboard in another terminal: `bun run dev:dashboard`
4. Submit a task from the CLI: `bun apps/cli/src/index.ts run "add auth to admin dashboard" --budget 1.50`

The repo is wired for real-provider testing with Claude Code as planner/reviewer and Ollama `qwen2.5-coder:7b` as the default local editor on Apple Silicon. `qwen2.5-coder:3b` remains a lower-latency option if you want a cheaper or faster local loop for experimentation. Update `.broker/config.yaml` and `.broker/policies/default.yaml` if you want a different provider mix for your machine.

## Commands

- `bun run dev:brokerd`
- `bun run dev:dashboard`
- `bun run lint`
- `bun run format`
- `bun run test`
- `bun run typecheck`

## Core Ideas

- Premium models decide
- Local models execute
- Verification governs retries and escalation
- Every task produces explicit logs, artifacts, costs, and a resumable state trail

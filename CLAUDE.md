# Genesis Engine

Genesis Engine is an AI software factory. This repo holds its orchestrator: the dispatcher, workers, reviewers, critics, escalation ladder, usage limits and context handling that turn tickets into merged changes.

The design is [docs/model-routing-plan.md](docs/model-routing-plan.md). Read it before planning or building anything; it is the source of truth for which model does which job and why.

## Rules that are easy to miss

- **Local-first** ([docs/local-first-workflow.md](docs/local-first-workflow.md)): tickets live on the local SQLite board (`.state/board.db`) and move through Ideas, Backlog, Planning, Planning review, In progress, Review, Critic review, Shipped (merged into the local `main`), Warehouse (on the plane) and GitHub sync; every 30 minutes a flight verifies `main` and pushes it to GitHub. Do not open GitHub issues or pull requests, and do not push branches.
- **Every cloud model call goes through the Headroom proxy** at `http://127.0.0.1:8787` (principle 6). Never call a cloud provider directly. Local models (Ollama, Laya) are the exception: they are called directly on this PC.
- **Claude effort is capped at medium.** Always send effort explicitly and clamp anything higher.
- **Models are config, not code.** Model and role assignments live in one config file, never hard-coded.
- **Usage limits protect the owner's day job:** 50% of the weekly Claude allowance by default, and a pause at 80% of the 5-hour window.
- **Tests get their config from `testConfig()`** (`src/config/test-config.ts`): the shipped `genesis.config.yaml` with per-test overrides. Never hand-write a full `GenesisConfig` in a test; a new required field would break it.

## Not in this repo

- `tools/headroom-lan/` is a home-network gateway for local dashboards, not part of the orchestrator.
- cubefarm is the temporary seed factory that builds this repo (Phase 1). Do not copy its code in; Genesis Engine replaces it in Phase 3.

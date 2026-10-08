# Local-first workflow: the board, the warehouse and the plane

Decided by the owner on 2026-10-08 (option C). Genesis works entirely on this PC; GitHub is the backup.

## Why

Working through GitHub issues and pull requests was slow and confusing, and every pull request and push ran GitHub Actions. On 2026-10-05 the private repository ran short of Actions minutes and CI stopped starting at all. Working locally removes the waiting and the cloud cost, and the owner sees everything on one board.

## The board

Tickets live in a local SQLite database, `.state/board.db` (`src/board/index.ts`). The models read and write it; the owner sees it as a Kanban board in HQ in the web view, and from the terminal with `genesis board`.

| Column | What it means |
|---|---|
| **Ideas** | Owner ideas and requests not ready to build; Genesis never picks these. Move one to the backlog to start it. |
| **Backlog** | Ready to build. The run loop picks from here (issues that unblock others first). |
| **In progress** | A worker (the lead engineer) is on it. |
| **Review** | The plan reviewer, reviewer and critic (the review panel) are checking it. Their notes are the ticket's comments. |
| **Needs you** | The ladder ran out; the owner decides (retry at a rung, or park). |
| **Parked** | The owner put it aside; nothing picks it up. |
| **Warehouse** | Done: reviewed, checked and merged into the local `main`, waiting for the next flight. |
| **Shipped** | Flown to GitHub. |

`genesis board list | show <n> | add <title> [--idea] | move <n> ideas|backlog|parked|rejected | fly`.

Pull requests are local too: a worker's branch (`genesis/issue-N`) in its own worktree. A pull request passes its check when it merges cleanly into the local `main` (a conflict goes back to the worker to merge `main`); merging squashes it into the main checkout. Worktrees start from the local `main`, which can be ahead of GitHub between flights.

## The warehouse and the plane

Every **30 minutes** (`flight.minutes`) the plane leaves:

1. It takes the current local `main` commit and runs the full check (`npm run verify`: typecheck, lint, tests, build) on it in a separate checkout, so work carries on meanwhile.
2. If that passes, it pushes that commit to GitHub's `main` (local `main` is the master copy and overwrites GitHub) and marks the warehouse tickets **shipped**.
3. If it fails, the flight is **grounded**: nothing is pushed, the warehouse stays as it is, and the owner gets a needs-you notice.

Flights are recorded on the board and appear in the event feed ("Flight 12 took 6 tickets to GitHub"). `genesis board fly` sends one now. In the 3D view this is a warehouse next to HQ that fills with crates as tickets finish, and a plane that takes off every half hour.

GitHub Actions is switched off (the workflows only run when started by hand); every check runs locally. Nothing else talks to GitHub: no issues, no pull requests, no per-issue pushes.

## The roster

| Role | Model | Jobs |
|---|---|---|
| CEO, and every review | **Opus 5.5** | Planning, CEO chat, plan reviewer, code reviewer, critic, Chief Engineer |
| Lead engineer | **Sonnet 5.5** | Edits, code logic, writing and running the test harnesses. The ladder: Sonnet, then Opus as the rescue, then needs-you. |
| Swarm | **Haiku** (4.5 now; 5.5 when it ships) | "Scouts" the lead engineer launches in parallel through the Agent tool: AST and structure mapping, grep scans, reading API docs and types. Read-only. |
| Quick decisions | **Laya** (local stand-in for TypeSafe's Jev) | Triage, routing, pass/fail and safety checks: decisions with probabilities, no text. Not wired yet. |
| Local text jobs | **Gemma 4 and Qwen 3.5** (Ollama) | Summaries, commit messages, chores. |

Models stay config (`genesis.config.yaml`). Every cloud call goes through Headroom; local models (Ollama, Laya) are called directly, since they cost nothing per token.

## Moving over

The open GitHub issues were imported onto the board with their numbers (`genesis board import`), and numbering continues after the highest GitHub number. The first flight overwrites GitHub's `main` with the local `main`.

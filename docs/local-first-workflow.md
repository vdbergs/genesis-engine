# Local-first workflow: the board, the warehouse and the plane

Decided by the owner on 2026-10-08 (option C). Genesis works entirely on this PC; GitHub is the backup.

## Why

Working through GitHub issues and pull requests was slow and confusing, and every pull request and push ran GitHub Actions. On 2026-10-05 the private repository ran short of Actions minutes and CI stopped starting at all. Working locally removes the waiting and the cloud cost, and the owner sees everything on one board.

## The board

Tickets live in a local SQLite database, `.state/board.db` (`src/board/index.ts`). The models read and write it; the owner sees it as a Kanban board in HQ in the web view, and from the terminal with `genesis board`.

The columns, in order (owner, 2026-10-08):

| Column | What it means | Set by |
|---|---|---|
| **Ideas** | Owner ideas and requests not ready to build; Genesis never picks these. Move one to the backlog to start it. | label `idea` |
| **Backlog** | Ready to build. The run loop picks from here (issues that unblock others first). | no stage label |
| **Planning** | The lead engineer writes the plan in a read-only session. | `genesis:planning` |
| **Planning review** | Opus (the plan reviewer) checks the plan; a rejected plan goes back to Planning with the notes. | `genesis:plan-review` |
| **In progress** | The lead engineer builds and runs the tests. | `genesis:working` |
| **Review** | The reviewer checks the diff. | `genesis:review` |
| **Critic review** | The critic checks it; once approved the card says "merging" while the merge check and merge run. | `genesis:critic`, `genesis:approved` |
| **Needs you** | The ladder ran out; the owner decides (retry at a rung, or park). See [owner waits](owner-waits.md). | `needs-you` |
| **Parked** | The owner put it aside; nothing picks it up. | `genesis:parked` |
| **Shipped** | Done on this PC: merged into the local `main`, waiting for the next flight. | closed and merged |
| **Warehouse** | On the plane: the flight in the air is verifying and pushing it. | loaded on a flight |
| **GitHub sync** | Pushed to GitHub by a flight. The last step. | shipped by a flight |

Genesis's own code moves a ticket as each step starts (`STATE_LABELS` in `src/runner/issueRunner.ts`), so the board always shows where the work is; no model has to remember to move a card. A rejection by the reviewer or the critic sends the card back to In progress for the next round. The CEO and the CEO chat see each open ticket with its column (`#241 Title [In progress]`).

`genesis board list | show <n> | add <title> [--idea] | move <n> ideas|backlog|parked|rejected | fly`.

Pull requests are local too: a worker's branch (`genesis/issue-N`) in its own worktree. A pull request passes its check when it merges cleanly into the local `main` (a conflict goes back to the worker to merge `main`); merging squashes it into the main checkout. Worktrees start from the local `main`, which can be ahead of GitHub between flights.

## The warehouse and the plane

Every **30 minutes** (`flight.minutes`) the plane leaves:

1. It takes the current local `main` commit and runs the full check (`npm run verify`: typecheck, lint, tests, build) on it in a separate checkout, so work carries on meanwhile.
   Everything in **Shipped** is loaded on the plane and shows in **Warehouse** while it flies.
2. If that passes, it pushes that commit to GitHub's `main` (local `main` is the master copy and overwrites GitHub) and the cargo moves to **GitHub sync**.
3. If it fails, the flight is **grounded**: nothing is pushed, the cargo goes back to **Shipped** for the next flight, and the owner gets a needs-you notice.

Flights are recorded on the board and appear in the event feed ("Flight 12 took 6 tickets to GitHub"). `genesis board fly` sends one now. In the 3D view this is a warehouse next to HQ that fills with crates as tickets finish (everything not on GitHub yet), and a plane that takes off every half hour.

GitHub Actions is switched off (the workflows only run when started by hand); every check runs locally. Nothing else talks to GitHub: no issues, no pull requests, no per-issue pushes.

## Keeping work moving: test slots and the Foreman

Genesis restarts itself to pick up its own merged changes on a [lunch break](lunch-break.md). How a ticket waits for the owner is in [owner waits](owner-waits.md). How a failed ticket cools down for 30 minutes is in [failure cooldown](failure-cooldown.md).

- **Test slots** (`tools.max_parallel_checks`, 2): full checks (the verify and the browser tests) queue for a slot, so the PC is never overloaded. Workers may not run the whole suite themselves (`npm test`, `npm run verify`, a bare `vitest run`); they run the test files for what they changed, and the full check runs in a slot when they stop.
- **Load failures**: a full check that fails only on timeouts, in tests the ticket did not change, is the PC being busy, not the code. It runs again alone (an exclusive slot); a real failure goes straight back to the worker, with no re-run. If it fails on load again, the worker is told it is the factory's problem and not to debug it.
- **Round time limit** (`foreman.round_limit_minutes`, 60): a worker round ends after this much work (slot waits not counted), like a turn limit, and the next round starts with a note to take a more direct approach.
- **The Foreman** (`foreman.interval_minutes`, 10): checks every ticket in progress and records a "Foreman" session on the Staff board, one line per ticket: its step, minutes in it, last action, and OK, SLOW (45 min in a step) or STUCK (90 min in a step, 15 min with no activity, the full check failed 3 times this round, or in progress on the board with no agent on it). A ticket that becomes stuck sends the owner one notice. It is plain rules, no model call.

## The roster

| Role | Model | Jobs |
|---|---|---|
| CEO and plan review | **Opus 5.5** | Planning, CEO chat, plan reviewer, Chief Engineer |
| Code review | **Sonnet 5.5** | Code reviewer and critic (owner, 2026-10-08: Sonnet reviews while 4 tickets run at once) |
| Lead engineer | **Sonnet 5.5** | Edits, code logic, writing and running the test harnesses. The ladder: Sonnet, then Opus as the rescue, then needs-you. |
| Swarm | **Haiku 5.5** (since 2026-10-08) | "Scouts" the lead engineer launches in parallel through the Agent tool: AST and structure mapping, grep scans, reading API docs and types. Read-only. |
| Quick decisions | **Laya** (local stand-in for TypeSafe's Jev) | Triage, routing, pass/fail and safety checks: decisions with probabilities, no text. Not wired yet. |
| Local text jobs | **Gemma 4 and Qwen 3.5** (Ollama) | Summaries, commit messages, chores. |

Models stay config (`genesis.config.yaml`). Every cloud call goes through Headroom; local models (Ollama, Laya) are called directly, since they cost nothing per token.

## Moving over

The open GitHub issues were imported onto the board with their numbers (`genesis board import`), and numbering continues after the highest GitHub number. The first flight overwrites GitHub's `main` with the local `main`.

## Laya agreement report

`genesis laya report [--last N] [--since <date>] [--json]` reads the shadow-mode records in `~/.genesis/state/laya-shadow.db` and shows how often Laya agrees with the cloud model for triage, routing and pass/fail, with the number of samples behind each rate and the 10 most recent disagreements. `--last N` counts only the N newest records; `--since <date>` counts records saved on or after that date. It makes no model calls. With no records it prints "No shadow records yet" and exits 0.

`--json` prints one JSON object (rates are fractions from 0 to 1, `null` when a kind has no samples; records with no comparison are left out of `samples`):

```json
{
  "schemaVersion": 1,
  "total": 12,
  "kinds": {
    "triage": { "samples": 10, "agreed": 8, "rate": 0.8 },
    "routing": { "samples": 1, "agreed": 0, "rate": 0 },
    "pass_fail": { "samples": 0, "agreed": 0, "rate": null }
  },
  "disagreements": [
    { "ticketId": 11, "kind": "routing", "laya": "small", "cloud": "large", "at": "2026-10-11T12:00:00.000Z" }
  ],
  "medianLatencyMs": { "laya": 250, "cloud": 800 }
}
```

`kind` is `triage`, `routing` or `pass_fail`; `disagreements` is newest first. `medianLatencyMs` values are `null` when there is no data.

## Snapshots and restore

The board is the source of truth, so `board.db` can be copied and put back locally.

- `genesis board snapshot [--keep <n>]` writes a consistent copy (SQLite online backup, safe while the factory runs) to `.state/snapshots/board-<UTC timestamp>.db` and keeps the newest `n` (default 48).
- Every flight takes one snapshot just before it departs.
- `genesis board restore <snapshot>` checks the snapshot with `PRAGMA integrity_check`, saves the current board to `.state/snapshots/pre-restore/` (never pruned), then puts the snapshot back. It exits 1 with "already running" while a factory loop holds the run lock.

Known limitation: restore checks the lock and then copies, so a loop started in between is not stopped. Do not start the factory while a restore runs.

## How Genesis runs on this PC

Genesis does not live in a terminal tab (a restart of the Claude desktop app took every process with it on 2026-10-09). Four per-user scheduled tasks start it:

| Task | Runs | Started |
| --- | --- | --- |
| `GenesisHeadroom` | Headroom on 8787 (`tools/headroom-service.ps1 -Install`) | at boot |
| `GenesisRun` | the supervisor (`tools/start-genesis.ps1`): `genesis run`, the view and the token-test Headroom (8789) | at logon |
| `GenesisGateway` | the phone gateway, `tools/headroom-lan/start-gateway.ps1 --profile genesis` (8791) | at logon |
| `GenesisUsageGuard` | `python tools/usage-guard.py` | at logon |

- Set up: `npm run build`, then `tools/install-genesis-tasks.ps1`. It registers the three logon tasks and starts them; run it again to update them. The list is in `src/tasks/definitions.ts`.
- Each task restarts after a failure (every minute), has no time limit and runs without a console window.
- Logs: each task appends its output to `.state/logs/<task>.log` (`Get-Content .state\logs\GenesisRun.log -Wait -Tail 50`). The supervisor also logs to `.state/supervisor.log`.
- Status: `genesis check` has a Tasks line. A task that is missing or stopped warns, with the fix (`tools/install-genesis-tasks.ps1`, or `Start-ScheduledTask -TaskName <name>`). It never fails the check.
- Restart one: `Stop-ScheduledTask -TaskName GenesisRun; Start-ScheduledTask -TaskName GenesisRun`.
- Stop one until the next logon: `Stop-ScheduledTask -TaskName GenesisRun` (it does not restart after a manual stop).
- Remove them: `tools/install-genesis-tasks.ps1 -Uninstall` removes the three logon tasks and leaves `GenesisHeadroom`.

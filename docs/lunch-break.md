# The lunch break

A lunch break is how Genesis picks up its own new code. Genesis merges changes to itself all day, but the running process keeps the code it started with. On a lunch break it finishes the tickets that are running, starts nothing new, restarts on the new build and tells the owner what went live.

This page puts together what was built in #411 (pending changes), #412 (the decision), #416 (the announcement and the drain) and #419 (the restart script and rollback). See also the [local-first workflow](local-first-workflow.md).

## Pending changes

A change is **pending** when it has merged to the local `main` since the running build started (`src/pending/index.ts`). Only commits that touch what the process runs count: `src/`, `client/src/`, `genesis.config.yaml` and the `tools/start*` scripts. Commits that only touch docs or tests do not.

Each pending change is either:

- **urgent**: its ticket has the `restart-now` label (the owner or the Chief Engineer sets it), or
- **routine**: anything else.

## When does a break start?

`decideLunch` (`src/lunch/index.ts`) looks at the pending changes, the time of the last break and what is busy. It checks these in order and stops at the first answer:

1. **Nothing pending**: no break.
2. **Too soon**: the last break was less than `lunch.min_gap_minutes` ago: no break, even for an urgent change.
3. **Not quiet**: any ticket in review, critic review or QA, any ticket merging, any flight in the air, or more than `lunch.max_running` tickets in planning, plan review or in progress: no break. Genesis waits for a quiet moment.
4. **An urgent change is waiting**: break now.
5. **Routine changes only**: break once the oldest has waited `lunch.max_wait_minutes`; before that, no break.

The CEO runs this check on its tick. The check uses no model call and changes nothing by itself.

## The announcement

When a break starts (`startLunch`, `src/lunch/announce.ts`), the CEO:

- tells the owner in the CEO chat and as a notification, in two or three short sentences (a fixed template is used if the model cannot write it),
- records a `lunch_started` event and files a "Lunch break" notice on the board,
- saves the break to `.state/lunch.json` so the new process can report after the restart,
- asks Genesis to drain.

If a drain is already under way, nothing is announced twice.

## Owner-started breaks

The owner can start a break at any time, without the decision rule above:

- `genesis lunch` from the terminal (`genesis drain` is the old name),
- the drain button in the console.

Both use the same announcement as the CEO's own, with the reason "the owner asked for a restart". `genesis lunch --cancel` cancels a break that has not restarted yet: Genesis takes new work again and forgets the break.

## Draining

While draining, nothing new is picked up and running tickets carry on. Once none is left, `genesis run` exits with code 75 to ask for a restart.

The drain has a time limit, `lunch.max_drain_minutes`. When it is reached, the tickets still running are stopped with their work committed, a note goes on each ticket's board card, and the drain ends.

## The restart script

`tools/genesis-supervisor.ps1` starts and watches `genesis run` and the web view. The decisions live in `src/supervisor/restart.ts`. When `genesis run` exits with code 75 it:

1. keeps the current `dist` as `dist.previous`,
2. builds (`npm run build`),
3. stops the view and waits 10 seconds,
4. runs `genesis check` against the new build,
5. starts everything on the new build.

Any other exit code is a crash: `genesis run` is restarted after 30 seconds, at most 3 times in 10 minutes. After that a Needs-you notice is filed and everything stops.

## Rollback

If the build or the check fails, the script puts `dist.previous` back, starts on the previous build and files a Needs-you notice with the failure. Nothing is lost, but the waiting changes are **not live**.

The notice step also marks the break as rolled back in `.state/lunch.json`. The new `genesis run` then tells the owner in the chat: "Back from lunch, but the restart failed and I rolled back to the previous build, so the waiting changes are not live", with the failure.

When the restart works, the CEO says "Back from lunch" and lists the tickets that went live, with the live commit. It waits a few minutes after starting, so the script's check and any rollback have finished first. Each message is posted once.

## Config keys

All keys are optional and go under `lunch:` in `genesis.config.yaml`. The defaults are `LUNCH_DEFAULTS` in `src/lunch/index.ts`.

| Key | Default | What it does |
|---|---|---|
| `lunch.max_wait_minutes` | 180 | How long a routine change may wait before it causes a break (when it is quiet). |
| `lunch.min_gap_minutes` | 120 | The least time between two breaks, urgent or not. |
| `lunch.max_drain_minutes` | 45 | How long a drain may last before running tickets are stopped. |
| `lunch.max_running` | 1 | How many tickets may be planning, in plan review or in progress and still count as quiet. 0 means none. |
| `lunch.warn_wait_hours` | 6 | `genesis check` marks the "waiting to go live" line as a warning when the oldest waiting change has waited longer than this many hours. |

Each break is also recorded in the `lunch_breaks` table of `board.db` (start, end, trigger `ceo` or `owner`, outcome `restarted`, `rolled-back` or `aborted`). `genesis check` shows it as a `Lunch` line: the last break, breaks in 7 days and rollbacks in 7 days, or `no breaks yet`.

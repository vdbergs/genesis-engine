# Failure cooldown: when it starts, what it blocks, how to clear it

When a ticket's run fails, Genesis holds it back for 30 minutes before it tries again, so a broken ticket does not burn rounds in a loop. Part of [keeping work moving](local-first-workflow.md#keeping-work-moving-test-slots-and-the-foreman).

## When it starts

A ticket goes into cooldown when its run ends in `failure`, or throws an error that is not a shutdown, a release or a stop (`RunLoop.runIssueInBackground` in `src/run/loop.ts`).

It does not go into cooldown when:

- the run succeeds;
- the owner stopped or released the ticket, even if the run then reports `failure`;
- Genesis is shutting down.

## How long it lasts

30 minutes by default (`retryAfterFailureMs`). The failure time and the end time are kept on the board, in the `cooldowns` table. The row is cleared when the time passes.

## What the scheduler does

While the cooldown runs, the scheduler skips the ticket. Other tickets carry on as normal. When the time is up, the ticket is picked up again in the normal order. Nothing else is needed.

## How an owner retry clears it

The cooldown ends at once when the owner retries the ticket, instead of waiting out the 30 minutes:

- the owner retries it after the failure (the retry is newer than the failure), or
- the owner moves the ticket back to the backlog on the board, which clears its cooldown row.

## Where it shows

- **Board**: the card reads "cooling down after failure until HH:MM".
- **`genesis check`**: the Cooldowns line gives the number of tickets in cooldown, the one with the longest time left, and cooldowns started in the last 7 days (only those still on the board). With none in cooldown it reads `none`.
- **Town marker**: the "Failure cooldown" marker on the town map.
- **Foreman**: the Foreman line for the ticket says why it is not running.

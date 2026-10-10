# Owner waits: review requests, owner sign-off and needs-you

A ticket can wait for the owner in three ways. They block different things and are answered in different places.

| | Raised by | Blocks | Owner answers in | Town marker |
|---|---|---|---|---|
| [Review request](#review-requests) | A worker, any time | Nothing, unless the request is `blocking` | The review inbox | `review` (reviewer figure at HQ) |
| [Owner sign-off](#owner-sign-off) | The CEO, by labelling the ticket | The merge, after QA passes | The review inbox | `review` plus a `needs-you` flag at HQ |
| [Needs-you](#needs-you) | The factory, when it cannot go on | The ticket, until the owner decides | The needs-you prompt or the Needs you column | `needs-you` (flag at HQ) |

## Review requests

- **Raised by**: a worker, by writing `.genesis-review/request.json` (`title`, `question`, `blocking`) plus images in the worktree.
- **Blocks**: nothing when `blocking` is false; the ticket carries on and the answer arrives in a later round. A `blocking: true` request parks the ticket until it is answered. Use blocking only when the worker cannot go on without the answer.
- **Owner answers**: in the review inbox.
- **What happens next**: the answer goes back to the worker. A parked ticket returns to the backlog and is picked up again with the answer.
- **Town marker**: `review`, a reviewer figure at HQ.

## Owner sign-off

- **Raised by**: the CEO adds the `owner-signoff` label when it writes a visual ticket. The factory adds `genesis:signoff-wait` itself once the gate is reached.
- **Blocks**: the merge. After QA passes, the factory files a blocking review request (from the QA role, with screenshots), labels the ticket `genesis:signoff-wait` and raises a needs-you with reason `owner-signoff`. The ticket stays in the QA column and does not merge.
- **Owner answers**: in the review inbox.
- **What happens next**: approving lets the ticket merge. Requesting changes sends it back to the worker.
- **Town marker**: sign-off has no marker of its own (a known gap). It shows as the `review` figure at HQ for the open request, plus a `needs-you` flag. The flag shows the most recent needs-you reason, which may be `owner-signoff` or another reason raised later.

## Needs-you

- **Raised by**: the factory, with a reason code (see `src/needs-you/reasons.ts`), for example when the ladder runs out (`ladder-exhausted`) or a flight is grounded (`flight-grounded`). The ticket gets the `needs-you` label.
- **Blocks**: the ticket, until the owner decides. Nothing else picks it up.
- **Owner answers**: in the needs-you prompt in the town, or the Needs you column on the board.
- **What happens next**: the owner retries the ticket at a rung, or parks it (`genesis:parked`).
- **Town marker**: `needs-you`, a flag at HQ with the count of waiting tickets.

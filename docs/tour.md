# The greybox tour

One scripted run (`?fixture=tour`, or `genesis town tour --headless`) sets off every mechanic once, for the owner's sign-off.
The steps live in `client/src/tour/tour.ts` (`TOUR_STEPS`); each tagged step shows one mechanic, and each mechanic claims the legend entries it shows (`MECHANIC_ENTITIES`).

## Steps, in order

1. `work`: a ticket is picked.
2. `review`: the ticket goes to review.
3. `rescue`: a rescue engineer, then the chief, come to help.
4. `cleaning`: the crew compacts and clears the line.
5. `skipped-flight`: the flight is skipped, nothing to ship.
6. `needs-you`: a ticket needs approval.
7. `checks`: the bays fill and checks queue outside.
8. `drain`: the gate closes while a ticket finishes.
9. `limits`: the fuel limit is reached.
10. `round-3`: tests fail and go back to the line.
11. `gate-hold`: a ticket is held at the gate.
12. `headroom`: Headroom goes down, then comes back.
13. `laya`: Laya decides locally, or falls back to the cloud.
14. `restart-due`: Genesis's own code changed; the restart-due marker appears at HQ.
15. `owner-review`: a line waits on a review request; its needs-you marker reads `owner-review`.
16. `cooldown`: a failed ticket enters the 30-minute cooldown and shows the hourglass.
17. `stalled`: a line stalls (no progress), then resumes.
18. `stop-sign`: two cars meet at a stop sign.
19. `walker`: a worker walks from HQ to the factory.
20. `shipped`: merges fill the warehouse.
21. `flight`: the plane leaves.

The tour must finish inside `TOUR_LIMIT_MS` (120 s). `client/src/tour/tour-part4.test.ts` checks that steps 14 to 17 emit their events in order, show their marker, and that no earlier step is gone.

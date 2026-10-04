# Reference 01: Factory cutaway

![Factory 07 cutaway](01-factory-cutaway.png)

**Owner's direction (2026-10-04):** this is the picture for what a factory looks like. Each project's factory should read like this: a roofless cutaway building you look down into, with the work visibly happening inside.

## What it shows

One factory, **"FACTORY 07 · INVOICE API"**, at dusk. It is seen from a high three-quarter isometric angle with the roof and the near walls removed, set in a pine forest with a road, street lamps and a delivery truck at the dock.

## Take from it

**Building and camera**
- **Cutaway, not a closed box.** Walls are cut at roughly waist-to-shoulder height and there is no roof, so every room's floor and activity is visible from the default camera. The outer walls show thickness (a clear cut edge with a darker top face).
- **High isometric three-quarter view**, looking down at about 40-50 degrees. This matches the style guide's camera; keep it.
- **Several rooms in one footprint**, separated by interior walls with doorways, each with its own floor colour.
- **A raised glass office** on one corner (a second floor with big windows) for the manager.
- **Industrial materials:** brick and concrete outer walls, metal roller doors, a tall chimney with smoke, pipes and ducts along the walls, a fenced yard.
- **Surroundings:** dark pine trees, a two-lane road with dashed lines, lamp posts with warm pools of light, and the building on a small plot with grass.

**Look**
- **Illustrated, hand-inked:** strong dark outlines on every shape, flat-to-soft shading in a few tones, detailed but not photoreal. It fits the style guide's "soft ink outlines" and "toon-banded shading".
- **Lighting tells the story:** warm, glowing interiors (yellow-orange work lights and lit windows) against a cool blue-green dusk outside. Active rooms glow; quiet rooms are darker and cooler.
- **Colour:** mostly muted industrial greys, browns and concrete, with saturated accents only where something matters. That means hi-vis orange vests and yellow hard hats on workers, the red finished car, the blue truck, the green status pill, and orange safety cones. This agrees with the style guide's rule that colour is saturated only for status.
- **Nameplate:** a sign above the building with a dark slate board, cream serif-ish text ("FACTORY 07 · INVOICE API") and a separate **status pill** underneath ("WRITING CODE", green). Smaller floating tags label people ("MANAGER: SARAH").

**Life**
- Many small figures doing specific jobs: welding at the line, carrying boxes, driving a forklift, unloading a truck, working at a desk.
- Props that show work in progress: cars at different stages, robot arms with welding sparks, stacks of crates, pallets, safety cones and barriers, newspaper bundles.

## Don't take from it

- **Photographic detail or tiny props everywhere.** Keep the chunky, readable shapes from the style guide; this is a mood and layout reference, not a polygon budget. A factory must still read at a glance when zoomed out with several on screen.
- **Permanent night.** The style guide's day/night cycle still applies; this image is the dusk-to-night keyframe.
- **Literal car manufacturing as the only metaphor.** Cars on the line stand in for *issues and PRs being built* (see the mapping below). They are not decoration.
- Any text or brand from the image other than the layout of the nameplate.

## How it maps to the factory (what each part means)

| In the picture | In Genesis | Driven by |
| --- | --- | --- |
| Nameplate "FACTORY 07 · INVOICE API" | Factory name = project/repo; number = factory index | World snapshot: factory |
| Status pill "WRITING CODE" (green) | Current factory state: Writing code, Reviewing, Testing, Tidying up, Paused · awaiting CEO, Needs you (red, pulsing), Closed | Factory and issue state |
| Glass office upstairs, "MANAGER: SARAH" | The factory manager role (breaks issues into steps); name tag shows the agent's name | `roles.manager` and the assigned agent |
| Assembly line with robot arms and cars | The **work zone**: each car is one issue in progress; it advances station by station (planned → coding → tests passing → in review) | Issue lifecycle in the issue runner |
| Workers in hard hats at the line | Worker agents (Haiku); one figure per active worker | Agents assigned to the factory |
| Welding sparks and robot arms moving | A worker actively making changes (tool calls happening) | Live agent activity events |
| Finished red car at the end of the line | A PR that is ready (tests pass) and waiting for review | PR opened |
| Crash-test bay with barriers and cones | **QA / critic area**: the PR is driven into the crash test; pass = green light, fail = it goes back to the line | QA rounds (critic verdicts) |
| Print room with paper rolls and newspaper bundles | Reports and paperwork: QA reports, PR descriptions, commit messages (the chores role), the event log | QA report, chores role, event log |
| Crates, pallets and forklift in the yard | **The dock queue**: finished PRs waiting while reviewers are away (stack grows with the queue) | Dock queue size |
| Delivery truck driving away | A PR **merged** and shipped to `main` | PR merged |
| Chimney smoke | Factory is open and working; no smoke = closed or idle | Factory open/closed + activity |
| Warm lit rooms vs dark rooms | Active zone vs dim zone (after an issue is cleared, until the next) | Zone state |
| Street lamps and road | Paths connecting factories to HQ; rescue engineers (Sonnet/Opus) arrive along them | Escalations (rescue visits) |

## Open questions for the CEO / designers

1. **Roof toggle:** stay fully cutaway at every zoom, or show a roof when zoomed far out and cut away when the camera comes closer? (Suggested: roof fades out as the camera zooms in.)
2. **Room count:** a fixed set of rooms per factory (line, QA bay, print room, office, yard), or rooms that appear only when the factory uses that role?
3. **Cars as issues:** a car body per issue, or a more generic "product" crate shape so non-app projects don't all look like car plants?
4. **Night by default?** The owner's reference is dusk; the style guide defaults screenshots to day. Should the default view follow the local clock (style guide) or favour dusk?

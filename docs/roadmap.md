# Genesis Engine roadmap

Owner goals. The CEO reads this file when it proposes the next issues; edit it to steer the factory.

## Open points from the model routing plan

- Phase 2: visual factory, **greybox first**. Lay out the whole town in grey blocks (HQ, factories, roads, cars, people) and get the flow working: buildings placed, vehicles and people moving between them, every mechanic visible (work, review, rescues, cleaning, needs-you, limits). **No painterly or final-art work until the owner signs off the greybox**; propose greybox layout and flow work only. After sign-off, painterly assets replace greybox pieces one slot at a time, and the owner approves every visual PR.
- Phase 3: switch over. The factory runs its own loop and keeps improving itself; cubefarm is retired.
- Headroom: run it as a persistent service (done, #201). The output shaper stays **off** until the owner has trialled it; do not propose turning it on. OpenCode/Muse Spark is no longer used by the factory (workers run on Claude); do not propose OpenCode work.
- Keep every model call, cloud and local, going through the Headroom proxy.
- Measure Headroom's real savings on factory traffic and show them in the resource bar.

# Genesis Engine roadmap

Owner goals. The CEO reads this file when it proposes the next issues; edit it to steer the factory.

## Open points from the model routing plan

- Phase 2: visual factory, **greybox first**. Lay out the whole town in grey blocks (HQ, factories, roads, cars, people) and get the flow working: buildings placed, vehicles and people moving between them, every mechanic visible (work, review, rescues, cleaning, needs-you, limits). **No painterly or final-art work until the owner signs off the greybox**; propose greybox layout and flow work only. After sign-off, painterly assets replace greybox pieces one slot at a time, and the owner approves every visual PR.
- Phase 3: switch over. The factory runs its own loop and keeps improving itself; cubefarm is retired.
- Headroom: run it as a persistent service (done, #201). The output shaper stays **off** until the owner has trialled it; do not propose turning it on. OpenCode/Muse Spark is no longer used by the factory (workers run on Claude); do not propose OpenCode work.
- Local-first (2026-10-08, docs/local-first-workflow.md): the board, the warehouse and the 30-minute plane are in place; propose work that builds on them, never GitHub issue or pull request work.
- Greybox the warehouse and the plane: a warehouse beside HQ that fills with crates as tickets are merged locally (Shipped), and a plane that takes off with them every flight, driven by the flight events and the board.
- Wire the local models, called directly rather than through Headroom: Ollama (Gemma, Qwen), then Laya (the local stand-in for Jev) as a decision model for triage, routing and pass/fail checks.
- Keep every cloud model call going through the Headroom proxy; local models are called directly (owner, 2026-10-08).
- Measure Headroom's real savings on factory traffic and show them in the resource bar.

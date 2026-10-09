# Genesis Engine

An AI software factory: a dispatcher, Muse Spark workers, Claude reviewers and critics, and local models, routed by cost and escalated on evidence.

The design lives in the [Model Routing Plan](https://claude.ai/code/artifact/aaedf779-ed9c-442c-8fce-53125d720747).

## Build order

1. **Phase 0: Headroom.** Every model call goes through the local [Headroom](https://github.com/headroomlabs-ai/headroom) compression proxy.
2. **Phase 1: seed factory.** [cubefarm](https://github.com/leonvanzyl/cubefarm) runs behind Headroom and builds the orchestrator from the design docs.
3. **Phase 2: visual factory.** The seed builds the 3D client.
4. **Phase 3: switch over.** Genesis Engine runs its own loop; cubefarm is retired.

## Development

Requires Node 22+ LTS.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
node dist/cli.js --version
```

Scripts: `build`, `typecheck`, `lint`, `test`, `format`.

## Running Genesis

`tools/genesis-supervisor.ps1` starts and watches `genesis run`, the web view (`genesis serve`) and, while `experiments.headroom_token_mode` is enabled, the token-test Headroom. It replaces starting them in separate tabs. The normal Headroom stays with its boot task.

```powershell
tools/genesis-supervisor.ps1 -Label genesis
tools/genesis-supervisor.ps1
```

It needs the orchestrator and client built, Headroom running (`tools/start-headroom.ps1`) and Claude Code logged in.

After a lunch break (`genesis run` exits with code 75) it stops the view and test Headroom, waits 10 seconds, keeps `dist` as `dist.previous`, runs `npm run build`, starts everything again and runs `genesis check`. If the build or the check fails it restores `dist.previous`, starts everything on it and files a Needs-you notice naming the failed commit. Any other exit code stops everything. It clears a stale `.state/genesis-run.lock` before starting and logs each step with local times to `.state/supervisor.log`. The restart decisions are in `src/supervisor/restart.ts`.

For one issue, start to finish, `tools/start-genesis.ps1 -Issue 123 -Once` still works on its own.

### Recording and replay

`genesis run --record <file>` (or `GENESIS_RECORD_FILE=<file>`) writes every board and flight event to a JSONL file with its time. `genesis serve --replay <file> --speed 1|10|60` plays a recording through the same event channel as the live board, and the HQ panel shows "Replay 10x" instead of "Live". Replay opens no board, so it never writes to the local SQLite board.

```powershell
node dist/cli.js serve --static client/dist --replay tests/fixtures/replay/greybox-session.jsonl --speed 10
```

The fixture covers every greybox mechanic: work, review, rescue, cleaning, needs-you, limits, a merge into the warehouse and a plane departure.

## Tools

- [tools/start-headroom.ps1](tools/start-headroom.ps1): starts the single Headroom proxy on port 8787. Claude traffic goes to Anthropic and OpenCode traffic (Muse Spark) goes to OpenCode Zen. OpenCode reaches it through `provider.opencode.options.baseURL` in `~/.config/opencode/opencode.jsonc`.
- [tools/smoke-claude.mjs](tools/smoke-claude.mjs): Manual smoke test for the Claude Agent SDK adapters (opt-in, not in `npm test`). Run `npm run build && npm run smoke:claude`: one single-shot prompt and one tiny worker task in a temp repo, on the Claude Code login, through Headroom at http://127.0.0.1:8787. No `ANTHROPIC_API_KEY` needed.
- [tools/headroom-lan](tools/headroom-lan): read-only, password-protected gateway that serves the Headroom dashboard on the home network (port 8788).

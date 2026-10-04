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

## Tools

- [tools/start-headroom.ps1](tools/start-headroom.ps1): starts the single Headroom proxy on port 8787. Claude traffic goes to Anthropic and OpenCode traffic (Muse Spark) goes to OpenCode Zen. OpenCode reaches it through `provider.opencode.options.baseURL` in `~/.config/opencode/opencode.jsonc`.
- [tools/smoke-claude.mjs](tools/smoke-claude.mjs): Manual smoke test for Claude adapter. Run `npm run smoke:claude` to verify Claude routing through Headroom (requires Headroom running at http://127.0.0.1:8787).
- [tools/headroom-lan](tools/headroom-lan): read-only, password-protected gateway that serves the Headroom dashboard on the home network (port 8788).

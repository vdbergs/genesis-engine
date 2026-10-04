# Research: Muse Spark access, terms and Headroom routing

Date checked: **2026-10-04**. All source links below were read on that date.
Closes #13 (research/docs only — no orchestrator code, no secrets committed).

Three similarly-named SKUs appear in this note. They are different contracts,
not different spellings:

| SKU | Zen model ID | Price (in / out per 1M) | Trains on your data? |
| --- | --- | --- | --- |
| Standard `muse-spark-1.3` | `muse-spark-1.3` | $1.25 / $4.25 | No |
| Contributor `muse-spark-1.3-contributor` (Meta-direct) | n/a on Zen | $0.10 / $0.20 | **Yes** |
| Contributor Free (OpenCode Zen promo) | `muse-spark-1.3-contributor-free`, addressed as `opencode/muse-spark-1.3-contributor-free` | $0 / $0 | **Yes** |

## 1. How Genesis Engine would call Muse Spark

There are two supported paths. Both go through OpenCode; there is no
first-party "call Muse Spark directly" HTTP API for the factory to use.

### Path A — OpenCode harness (recommended for workers/manager)

OpenCode owns the agentic loop (tool definitions, execution, permission
gates, compaction). The model only returns tool calls; OpenCode runs them
(`bash`, `read`, `edit`, `glob`, `grep`, `webfetch`, LSP, MCP, skills) and
feeds results back. This is what the routing plan means by "Muse Spark
workers": the orchestrator drives OpenCode, OpenCode drives Muse Spark.

Three headless entry points, all verified in the OpenCode docs:

- `opencode run "prompt"` — non-interactive one-shot. Prompt comes from
  argv or stdin; useful flags: `-m opencode/muse-spark-1.3-contributor-free`
  (model), `--agent build` (or `plan` for read-only), `--format json`
  (raw JSON events for machine parsing), `--variant` (reasoning effort,
  see §5), `--attach http://localhost:4096` (reuse a warm server to avoid
  MCP cold-boot per call), `--auto` (auto-approve non-denied permissions),
  `--dir`, `--title`, `--file`. Exit code and stdout/stderr are the
  contract; one community operator notes prompts should go over stdin at
  large sizes to avoid arg-length limits.
- `opencode serve` — headless HTTP server (default `127.0.0.1:4096`)
  exposing an OpenAPI 3.1 spec at `GET /doc` plus a generated SDK
  (`@opencode-ai/sdk`, `createOpencodeClient({ baseUrl })`). Key routes:
  `POST /session` (create), `POST /session/:id/message`
  (body `{ messageID?, model?, agent?, noReply?, system?, tools?, parts }`,
  waits for the response), `POST /session/:id/prompt_async` (same body,
  returns `204`, result arrives over SSE), `GET /event` and
  `GET /global/event` (SSE streams), `POST /session/:id/abort`,
  `GET /session/:id/diff`, `POST /session/:id/permissions/:permissionID`.
  `opencode web` is the same server plus a browser UI; `opencode acp`
  speaks Agent Client Protocol over stdio for editor harnesses.
- `opencode` TUI attached to a server (`opencode attach <url>`) — same
  backend as `serve`; only relevant for debugging, not for the factory.

Server auth is separate from model auth: set `OPENCODE_SERVER_PASSWORD`
(basic auth, username `opencode` by default, overridable via
`OPENCODE_SERVER_USERNAME`); unauthenticated requests return 401.
`PUT /auth/:id` sets provider credentials over HTTP; body must match the
provider schema.

Tool use in this path: the harness sends the tool list each turn; Muse
returns `tool_call` parts interleaved with `reasoning` parts (rendered as
amber `Thought:` blocks in the terminal); the harness executes locally and
returns `tool_result` parts. Permission policy (`allow`/`ask`/`deny` per
tool, per agent) decides what runs headless — `ask` auto-denies without a
TUI, so headless workers should use explicit `allow`/`deny` lists, never
`ask`-gated tools they actually need. Known sharp edge: stripping `bash`
(or all tools) from the request makes Zen's free-tier gate reject the call
with `403 FreeTierError` ("free tier can only be used from within
OpenCode"), because the request no longer looks like an OpenCode agent
session — the factory must always send the normal tool list, even for
read-only roles (use the `plan` agent or deny-lists instead).

Streaming in this path: `POST /session/:id/message` streams JSON event
parts; async prompts stream over SSE (`/event`). Cancellation via
`POST /session/:id/abort`.

### Path B — direct Zen HTTP (fallback / token-counting probe only)

- Base: `https://opencode.ai/zen/v1/responses` (Responses API, OpenAI
  SDK adapter `@ai-sdk/openai`). Model ID without the `opencode/` prefix:
  `muse-spark-1.3-contributor-free`. Live catalog:
  `https://opencode.ai/zen/v1/models`.
- Auth: `Authorization: Bearer $OPENCODE_API_KEY` (Zen key from
  `https://opencode.ai/auth`, stored by `opencode auth login` /
  `/connect` in `auth.json`; or `OPENCODE_API_KEY` env).
- Shape: Responses-style `{ model, input, stream, reasoning: { effort },
  tools, tool_choice }`. `stream: true` gives SSE token/tool-call deltas.
  Muse Contributor Free models are **Responses-only**: the same call to
  `/zen/v1/chat/completions` returns a bare `500 Internal Server Error`
  that looks like an outage but is a wrong-endpoint error (reported
  upstream, still true in the current docs table).
- `tool_choice`: currently only `auto` is accepted for Muse Spark; do not
  force specific tools.
- This path bypasses the OpenCode harness, so the factory would own tool
  execution, permission gates and compaction itself. Prefer Path A for all
  worker/manager roles; Path B is useful at most for cheap probes
  (model list, key validity) — and even those should be recorded fixtures
  in tests, never live calls.

### Context figures (both paths)

1,048,576-token context ("1M"), max output in the 128k class
(third-party catalogs report `maxTokens: 131072`). Multimodal input
(text, image, documents, video); text/audio output. Reasoning, tool use
and structured output supported — the prerequisites for an OpenCode
worker. Effort knob: `reasoning_effort` (`minimal`, `low`, `medium`,
`high`, `xhigh`; `max` is Standard-tier `muse-spark-1.3` only — see §5).
On Chat Completions it is top-level `reasoning_effort`; on Responses it
nests as `reasoning.effort`; in OpenCode it surfaces as `--variant` /
per-model `reasoningEffort` config.

## 2. Headroom routing (principle 6)

**Yes — OpenCode calls can go through `http://127.0.0.1:8787`. No factory
exception is needed.** Two supported mechanisms (both documented):

1. Config override (what this repo already does): point the provider at
   the proxy —
   `provider.opencode.options.baseURL = http://127.0.0.1:8787` in
   `opencode.json`/`opencode.jsonc` (per `tools/start-headroom.ps1` and
   `README.md`), the same `options.baseURL` mechanism the OpenCode
   providers doc documents for "proxy services or custom endpoints".
   The repo's start script runs
   `headroom proxy --port 8787 --openai-api-url https://opencode.ai/zen
   --provider-name 'OpenCode Zen'` (verified: both flags exist in the
   installed Headroom CLI, `--openai-api-url`: "Custom OpenAI API URL
   passthrough endpoints"). Its header comment records that
   `/v1/messages`, `/v1/responses` and `/chat` all route upstream.
2. `headroom wrap opencode` — manages proxy + config injection
   (`OPENCODE_CONFIG_CONTENT` carrying a `headroom` provider block),
   MCP registration and backups; plus an in-process transport plugin
   (`HEADROOM_PROXY_URL`, `HEADROOM_OPENCODE_EXCLUDE_HOSTS`) that reroutes
   every provider's traffic. Heavier than the factory needs, but available.

What would have to change if it didn't work: nothing in the factory —
Headroom would need a `/v1/responses` passthrough fix, since Muse Free is
Responses-only and a proxy that forwards only `/chat/completions` would
turn every Muse call into the misleading HTTP 500 from §1. Concretely,
before the adapter is specified, verify on a live (non-test) machine:
(1) a Responses call through the proxy reaches Zen and streams back,
(2) `headroom savings`/dashboard shows the compression, and
(3) the free-tier gate still recognises the request as OpenCode (no 403)
when routed via `baseURL` override rather than `wrap`. The known
Headroom gap (Desktop app bypasses the proxy, headroom issue #869) does
not affect the factory: workers are terminal/`serve`/SDK processes that
point at the proxy directly.

## 3. Terms: retention, training, limits

Read 2026-10-04. Free means $0 tokens — it does not mean no limits and
does not mean private.

- **Training use (the headline term).** OpenCode Zen privacy section:
  "All our models are hosted in the US. Our providers follow a
  zero-retention policy and do not use your data for model training, with
  the following exceptions" — and `Muse Spark 1.3 Contributor Free` is
  one of the exceptions: "Heavily discounted token pricing in exchange
  for permission to use your prompts and completions to train future
  Meta models." Meta's pricing page says the same for the Contributor
  tier verbatim, and marks Standard as "your prompts and completions are
  not used to train Meta models". In an agentic loop "prompts" includes
  every file content, diff, log line and tool result the harness sends —
  i.e. the repo itself.
- **Retention specifics: undisclosed.** As of the latest independent
  review (2026-09-03), Meta's public docs state no retention window, no
  human-review policy, no revocation/deletion path, and no statement on
  whether attachments/tool args/tool results count as "prompts" for the
  Contributor tier. Training is the one data decision that cannot be
  walked back — weights cannot be un-trained. There is no per-model admin
  toggle on Meta's side (tier is selected by model ID string); Zen
  workspace admins *can* disable data-collecting models team-wide, which
  is worth doing as a default if personal and client work share a
  machine.
- **Standard is "no training", not "no retention".** Meta still
  processes Standard content for abuse/safety enforcement with some
  retention window; third-party privacy tables list Standard as "abuse
  monitoring, zero data retention with abuse monitoring". Fine for normal
  private work, not a substitute for a written DPA where one is
  contractually required.
- **Rate limits and quotas.**
  - Meta-direct Contributor: 100 req/min, 3,000,000 tokens/min per team
    (shared across keys); Standard: 3,000 req/min, 4,000,000 tokens/min.
    Rate-limit headers on every response
    (`x-ratelimit-limit/remaining-tokens/requests`); 429 means back off
    with exponential backoff + jitter; background Responses submissions
    have a separate 600/min cap.
  - Zen Contributor Free: **no published quota** — dynamic capacity,
    `FreeUsageLimitError` over HTTP 429 ("free usage exceeded, add credits
    or subscribe") after wildly varying amounts of use; community
    estimates ≈ $0.30/day equivalent; expect multi-hour retry windows,
    not instant resets. "Available for a limited time… to collect
    feedback" with no end date and no notice promise; the free pool
    rotates without notice. No SLA.
  - Paid Zen Standard Muse Spark 1.3: $1.25 in / $4.25 out / $0.15 cached
    read per 1M; on the $10/mo Go plan the Contributor SKU carries a $60
    monthly usage limit. Zen auto-reloads $20 when balance drops below $5
    unless disabled; monthly workspace/member caps are available.
- **Region/hosting.** Zen hosts in the US; Contributor availability is
  limited to regions permitted by Meta's Geographic Use Policy.

Sources (all read 2026-10-04):

- OpenCode Zen docs (endpoints, pricing, privacy exceptions):
  <https://opencode.ai/docs/zen/>
- OpenCode server docs (headless API, SSE, spec):
  <https://opencode.ai/docs/server/>
- OpenCode CLI docs (`run`, `serve`, `--variant`, `--attach`, env):
  <https://opencode.ai/docs/cli/>
- OpenCode providers docs (`options.baseURL` override, custom providers):
  <https://opencode.ai/docs/providers/>
- OpenCode models docs (variants/effort, `reasoningEffort` config):
  <https://opencode.ai/docs/models/>
- Meta Model API pricing and rate limits (Standard vs Contributor terms,
  RPM/TPM, headers): <https://dev.meta.ai/docs/pricing-rate-limits>
- Meta reasoning docs (effort ladder, `max` = Standard-only, Responses
  nesting): <https://dev.meta.ai/docs/reasoning>
- Meta interleaved-reasoning recipe (OpenCode `--variant`, Thought/tool
  trace): <https://dev.meta.ai/docs/cookbook/interleaved-reasoning-tool-use>
- Headroom OpenCode integration (wrap/config-injection/plugin routing):
  <https://headroom-docs.vercel.app/docs/opencode>
- Setup/terms walkthrough (three-SKU distinction, 403/429/500 behaviours,
  free-pool rotation): <https://aigency.ltd/insights/muse-spark-1-3-free-opencode-setup/>
- Contributor-tier analysis (undisclosed retention/review/deletion,
  SKU-by-string risk): <https://codersera.com/blog/muse-spark-1-3-complete-guide-2026/>
- Contributor data-boundary guidance (agent memory files as the quiet
  leak): <https://agenticbotsitter.com/guides/abs-model-muse-spark-13/>
- Paid-tier mapping ($60/mo Contributor cap on Go):
  <https://www.thinkfacility.com/limits/muse-spark-1-3-free-on-opencode-what-the-contributor-tier-costs/>

## 4. Recommendation

**Not allowed for private code on the free tier. Allowed with limits for
public/throwaway work.**

- **Contributor Free (`…-contributor-free`, $0): never for private
  repos.** Prompts and completions — including file contents, diffs,
  logs and tool results — may train future Meta models, with no published
  retention, review, revocation or deletion terms. An NDA is not consent
  to train. On top of the data term, the quota is unpublished/dynamic and
  the promo can end without notice, so it cannot be a load-bearing worker
  tier either.
- **Allowed with limits:** open-source/public repos, experiments,
  prototypes, throwaway tools, learning — anything the owner would be
  comfortable seeing in a training set. This matches the routing plan's
  Bronze tier ("experiments, prototypes, throwaway tools") and nothing
  above it.
- **Private repos (Silver default, Gold, and any risky issue): use
  Standard `muse-spark-1.3`** ($1.25/$4.25, no training) or stay on the
  current Claude/local assignments. Standard keeps the same 1M context,
  tool use and effort ladder, adds the `max` effort level, and removes
  the training term (abuse-monitoring retention only). If Standard's
  price is too high for bulk worker tokens, the fallback order is:
  local models (already in-plan) → paid Standard → pause, never silently
  downgrade a private issue to a Contributor SKU.
- **Role mapping:** manager/worker stay Muse-family but the SKU follows
  the repo: public → Contributor Free acceptable; private → Standard.
  Reviewer/critic/rescue stay Claude regardless (unchanged). Dispatcher
  (Laya, local) and chores/small-edits (Qwen/Gemma, local) are unaffected.
  Config must make the SKU explicit per factory/tier (a one-word model-ID
  change is currently all that separates "no training" from "training
  allowed") — recommend a config validator that refuses Contributor SKUs
  unless `data_use: training-allowed` is set on that factory.

## 5. Adapter sketch

For the future provider adapter (no code in this PR):

- **Endpoint.** Via OpenCode, not direct HTTP: `opencode run` /
  `opencode serve` + SDK against sessions API; `GET /doc` is the schema
  source of truth. Direct-Zen fallback (probes only):
  `POST https://opencode.ai/zen/v1/responses`
  (Responses shape; never `/chat/completions` for Muse — HTTP 500).
  Factory default `baseURL` override: `http://127.0.0.1:8787`
  (from config, per principle 6); upstream Zen URL lives in the Headroom
  start script, not in factory code.
- **Model IDs.** `opencode/muse-spark-1.3-contributor-free` (free/promo),
  `opencode/muse-spark-1.3` (paid Standard). No-training vs training is
  entirely in this string — validate it (see §4).
- **Auth config keys.** `opencode.apiKey` (Zen key, `OPENCODE_API_KEY`
  env or `auth.json` via `opencode auth login`); server-side
  `OPENCODE_SERVER_PASSWORD` / `OPENCODE_SERVER_USERNAME` for
  `serve`/`web`. Keys never in repo, never in docs — env or auth store
  only. Tests use fakes/recorded fixtures, never live keys.
- **Effort/params mapping.** Factory `effort` → OpenCode `--variant` /
  `reasoningEffort` → `reasoning.effort` (Responses): `minimal → minimal`,
  `low → low`, `medium → medium` (default; matches plan's worker/manager
  assignment). Clamp anything above `medium` to `medium` (plan cap);
  note `high`/`xhigh` exist but must be clamped, and `max` is
  Standard-only (requesting it on Contributor is at best a silent clamp
  to `xhigh`). `tool_choice` must stay `auto`. Context: 1M in,
  ~128k-class out; always send `model`, `agent` (`build` vs `plan`),
  explicit `tools` allow/deny lists (never strip the tool list
  entirely — triggers the 403 free-tier gate), `parts` with system/issue
  context; `prompt_async` + SSE for long worker turns with
  `abort` on escalation/timeout.
- **Error and rate-limit signals.**
  - `401` — bad/missing Zen key or server password; alert, do not retry.
  - `403 FreeTierError` — free tier used outside OpenCode (e.g. tool
    list stripped, non-OpenCode client shape); fix the request shape,
    do not retry as-is.
  - `429 FreeUsageLimitError` (Zen free, dynamic quota) or RPM/TPM 429
    (Meta-direct; consult `x-ratelimit-remaining-*`, `Retry-After`) —
    exponential backoff + jitter; on persistent 429 escalate per ladder
    (local → Muse → Sonnet) rather than busy-wait; surface "free quota
    exhausted" distinctly from "too many requests".
  - `500` on `/chat/completions` — wrong endpoint for Muse, switch to
    `/responses` (do not page anyone).
  - Proxy down — per plan: restart once, then pause and alert
    (`on_proxy_down: restart_then_pause`); non-Claude workers continue
    current issues but take no new ones until the proxy returns, since
    unproxied calls violate principle 6.
  - Session/turn budget: 40-turn watchdog and per-round review-rejection
    counts from the escalation ladder feed the same adapter signals.
- **Pre-adapter verification checklist** (live machine, not in tests):
  Responses call through `127.0.0.1:8787` streams correctly; savings show
  in `headroom savings`; free-tier gate passes via `baseURL` override;
  `max` effort is rejected-or-clamped on Contributor Free and honoured on
  Standard; 429 headers propagate through the proxy to the adapter.

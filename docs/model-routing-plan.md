# Genesis Engine — Model Routing Plan

Oct 4, 2026 · @Shaun van den Berg

Use the cheapest model that reliably passes, and escalate on failure rather than by default. Claude handles the judgment roles (CEO, reviewers, critics, rescues), Muse Spark 1.3 does the bulk of the building, and local models take the high-volume small jobs.

## Principles

1. **Cheapest model that passes.** Every task starts on the lowest tier that can usually do it; the QA and critic loop catches the misses.
2. **Escalate on evidence, not by default.** A stronger model steps in after repeated failures, or when the dispatcher flags a task as risky.
3. **Claude effort is capped at medium.** No Claude role ever runs above medium; rescues step up to a stronger model instead of more thinking. Low is used where medium is overkill, and on Opus 5.5 switching between low and medium keeps the prompt cache.
4. **Judgment on Claude, volume elsewhere.** Planning, reviewing and rescuing stay on Claude; bulk code-writing and small chores go to Muse Spark and local models.
5. **Models are config, not code.** Every assignment lives in one config file, so swapping a model (for example when Haiku 5.5 ships) is a one-line change.
6. **Every cloud model call goes through Headroom.** Claude roles and Muse Spark send their requests through the local Headroom proxy, so tool output, logs and file reads are compressed before they reach a billed model. The factory never calls a cloud provider directly, and a new cloud model or provider is only added once it routes through the proxy. Local models (Gemma and Qwen in Ollama, Laya) are called directly on this PC: they cost nothing per token, so a second Headroom instance for them is not worth running (owner, 2026-10-08). Their context windows are guarded by the context handling below instead.

## Build order

Start with Headroom on its own for a week, then the seed factory, then let the factory build the visual version of itself.

1. **Phase 0: Headroom** (this week): install the token-compression proxy and measure it on your normal Claude Code use. Details below.
2. **Phase 1: seed factory:** run cubefarm (MIT licensed) behind the Headroom proxy, feed it the design docs, and have it build your orchestrator: dispatcher, Muse Spark workers, Claude reviewers and critics, escalation ladder, weekly usage limits, context handling.
3. **Phase 2: visual factory:** the seed builds the painterly 3D client from the style guide and asset list, with you approving every visual PR.
4. **Phase 3: switch over:** your factory runs its own loop and keeps improving itself; cubefarm is retired.

## Phase 0: Headroom

[Headroom](https://github.com/headroomlabs-ai/headroom) is a free, open-source (Apache 2.0) proxy that runs on your machine and compresses what agents read (tool output, logs, JSON, file reads) before it is sent to the model. Its benchmarks show about 20% savings on typical coding-agent work, 30–57% on log-heavy and issue-triage work, and 90%+ on repetitive JSON; your own number comes from your own traffic.

**Day 1: install and check**

1. **Let Claude Code install it.** Give it this prompt and approve each command as it asks:

   > Install Headroom (github.com/headroomlabs-ai/headroom) with `uv tool install --python 3.13 "headroom-ai[all]"`, install uv first if it's missing, then run `headroom doctor` and tell me the result. Don't run `headroom wrap` and don't change any Claude Code settings.
2. Optional: add `export HEADROOM_BEACON=off` to your shell profile to turn off its anonymous telemetry (it never sends prompts or code).
3. **Wrap Claude Code yourself.** Exit Claude Code and, in a normal terminal, run `headroom wrap claude --code-memory none`. This relaunches Claude Code through Headroom; it can't be done from inside the session it wraps.
4. Work normally, then check `/usage` in Claude Code to confirm requests still count against your subscription as usual.

**Days 2–5: measure**

- Use Claude Code as normal, work and personal sessions alike.
- Watch `headroom dashboard` while it runs and check `headroom savings` at the end of each day.
- Note any time an answer seems to miss detail from a file or log.

**Day 5: decide on extras**

- If savings and quality look right, try the output shaper for a few days (`export HEADROOM_OUTPUT_SHAPER=1`); it trims preambles and only ever lowers effort, so it respects the medium cap.
- Wrap OpenCode too (`headroom wrap opencode`) so Muse Spark sessions are compressed.
- Set it up as a persistent service so it starts with your machine (see its persistent installs guide).

**If anything goes wrong:** `headroom unwrap claude` restores Claude Code exactly as it was.

**Only terminal sessions count this week.** Headroom 0.39.1 was installed on 2026-10-04, and `headroom doctor` reports that the Claude desktop app bypasses the proxy: it sets its own `ANTHROPIC_BASE_URL` for every session, and Desktop routing is not supported yet (Headroom issue #869). Work in the desktop Code tab is neither compressed nor counted, so do a real share of normal work in a wrapped terminal, and judge Day 5 on those sessions alone. The factory is not affected: it runs as terminal and Agent SDK processes that point at the proxy directly.

**Later, in the factory:** every cloud model call goes through `headroom proxy` per principle 6; local models in Ollama are called directly. Headroom's daily savings show in the resource bar as tokens saved today, next to the weekly meter, and HQ can get a baler machine that runs while compression is active.

## Model roster

> **Update 2026-10-08 (owner):** the roster below is superseded by [local-first-workflow.md](local-first-workflow.md#the-roster): Opus 5.5 for the CEO and every review, Sonnet 5.5 as the lead engineer (ladder: Sonnet, then Opus, then needs-you), Haiku 5.5 (since 2026-10-08, replacing Haiku 4.5) as the parallel scout swarm, Laya (local stand-in for Jev) for quick decisions, Gemma and Qwen for local text jobs. Work is local-first: tickets on a local board, GitHub as the 30-minute backup.

Opus 5.5 costs twice Sonnet 5.5 and four times Haiku 4.5 per token, while Muse Spark 1.3 is currently free on OpenCode Zen and local models cost nothing per token.

| Model | Price per 1M tokens (in / out) | Context | Effort | Best at |
| --- | --- | --- | --- | --- |
| Claude Opus 5.5 | $4 / $20 | 1M | low to max; default medium | Long-running agentic coding, planning, hardest reviews |
| Claude Sonnet 5.5 | $2 / $10 | 1M | low to max; API default high | Everyday coding and review at half Opus's price |
| Claude Haiku 4.5 | $1 / $5 | 200K | none | Fast, high-volume routine tasks |
| Muse Spark 1.3 (OpenCode) | $0 on the free Contributor tier; $1.25 / $4.25 standard | 1M | minimal to xhigh | Agentic coding with reliable tool calling |
| Gemma 4 12B (local) | free | about 64K on a 12GB card | none | Balanced local coding, reading screenshots |
| Qwen 3.5 9B (local) | free | about 128K on a 12GB card | none | Lighter local coding, longer context |
| Laya (local, CPU) | free | 512–1,024 | none | Fast classification and routing |

Sources: [Claude lineup and prices](https://platform.claude.com/docs/en/models/opus-5/overview), [Opus 5.5 effort default](https://docs.anthropic.com/en/docs/about-claude/models/whats-new-claude-4-8), [Muse Spark 1.3 pricing](https://opencode.ai/data/meta/muse-spark-1-3), [Muse Spark free tier](https://aigency.ltd/insights/muse-spark-1-3-free-opencode-setup/), [local models on an RTX 5070](https://blog.kilo.ai/p/the-best-local-coding-models-for).

## Role assignments

These are the defaults for a normal (Silver) factory; tiers below shift them up or down.

| Role | Model | Effort | Why |
| --- | --- | --- | --- |
| Building the visual factory app | Opus 5.5 | medium | Your call; long agentic coding on one large codebase is Opus's strength |
| CEO: planning projects into issues, hiring | Opus 5.5 | medium | Planning mistakes multiply across every factory, so this is worth the top model |
| CEO: routine texts and status replies | Opus 5.5 | low | Same session and cache as planning, just less thinking |
| Dispatcher: routing, difficulty and risk flags | Laya (local) | none | Hundreds of tiny decisions; must be instant and free |
| Factory manager: breaking an issue into steps | Haiku 4.5 | none | Muse Spark's free tier rate-limited after 75 minutes (Oct 4, 2026); Haiku is fast, cheap, and sufficient |
| Worker: writing code | Haiku 4.5 | none | Muse Spark's free tier rate-limited after 75 minutes (Oct 4, 2026); Haiku is fast, cheap, and sufficient |
| Worker: small chores | Qwen 3.5 9B or Gemma 4 12B (local) | none | See the local section below |
| Reviewer: reading the diff | Sonnet 5.5 | medium | Catches bugs and security issues at half Opus's price |
| Critic: acceptance and QA testing | Sonnet 5.5 | medium | Runs tests and the browser, judges against the issue |
| QA report and screenshot captions | Haiku 4.5 | none | Formatting work; no need for deep reasoning |
| Rescue after 3 failed rounds | Sonnet 5.5 | medium | Your call; see the escalation ladder |
| Final rescue | Opus 5.5 | medium | Last stop before it is flagged for you |

Reviewer and critic both stay on Claude as you asked, because a weak checker lets bad code through and costs more later.

## Escalation ladder

An issue climbs one rung each time its current model runs out of attempts; it never starts higher unless the dispatcher flags it as risky. (Updated Oct 4, 2026: Haiku replaced Muse Spark at rung 1 after the free tier's 75-minute rate limit.)

1. **Local model** (only if the dispatcher marks the task small): 2 attempts, then up.
2. **Haiku 4.5 worker**: up to 3 rounds of review or critic rejection, then up.
3. **Sonnet 5.5 at medium takes over**, with the full rejection notes: up to 2 rounds, then up.
4. **Opus 5.5 at medium**: up to 2 rounds, then up.
5. **Needs you**: the factory's nameplate pulses red and the CEO texts you a summary.

Two extra triggers move an issue up early: a worker that passes 40 turns without passing tests, and a dispatcher risk flag (auth, payments, data migrations, deleting files), which starts the issue at rung 3.

> **Update 2026-10-08 (owner):** the ladder is now Sonnet (3 rounds), then Opus (2 rounds), then needs-you, and a risk flag no longer skips a rung: risky tickets start on Sonnet like everyone else (keywords match whole words only). A merge conflict after both reviewers approved is no longer a rejected round: Genesis merges the local `main` into the branch itself, re-runs the checks and merges without a new review; only a real code conflict goes back to the worker, without counting on the ladder. Reviewers reject only for a bug or regression, an unmet acceptance criterion, a missing test for one, a security problem or out-of-scope changes; everything else is a follow-up on an approval, posted on the ticket. The plan reviewer reads the code itself (read-only) and gives at most 3 blocking notes.

In the world, a rescue is visible: a Sonnet escalation sends a senior engineer from HQ to the factory, and an Opus escalation sends the chief engineer by go-kart.

## Factory tiers

Each factory gets a tier in the manager's console, so experiments never burn Opus tokens and important projects never skimp on review.

| Tier | Use for | Workers | Reviewer and critic | Rescue path |
| --- | --- | --- | --- | --- |
| Bronze | Experiments, prototypes, throwaway tools | Local first, then Muse Spark | Sonnet 5.5 low | Sonnet 5.5 medium, then Needs you (no Opus) |
| Silver | Normal projects (default) | Muse Spark 1.3 | Sonnet 5.5 medium | Sonnet 5.5 medium, then Opus 5.5 medium |
| Gold | Projects that must not break | Muse Spark 1.3, Sonnet 5.5 medium on risky issues | Opus 5.5 medium | Opus 5.5 medium directly |

The dispatcher can bump a single issue one tier up when it flags risk, without changing the whole factory.

## Where Gemma and Qwen fit

Local models take the frequent, small, low-risk jobs, so the paid and rate-limited models only see real work. Only one runs at a time on the 12GB card, and it unloads when a heavier job needs the GPU.

| Job | Local model | Why local |
| --- | --- | --- |
| Commit messages and PR descriptions | Qwen 3.5 9B | Happens on every change; short and formulaic |
| Summarising terminal output for the right-click panel and event feed | Qwen 3.5 9B | Constant stream; longer context helps |
| "Is this agent stuck?" checks on long sessions | Qwen 3.5 9B | Cheap watchdog before escalating |
| Small one-file edits: typos, renames, lint fixes, comments | Gemma 4 12B | Stronger coder of the two on a 12GB card |
| Test boilerplate and docs pages | Gemma 4 12B | Low risk; critics still check the result |
| First look at QA screenshots ("page blank or broken?") | Gemma 4 12B | Reads images; filters obvious failures before the Claude critic |

Anything touching more than a few files, or flagged risky, skips local and goes straight to Muse Spark.

## Config sketch

One file holds every assignment; the orchestrator reads it on start and the manager's console edits it.

```yaml
limits:
  claude_max_effort: medium   # hard cap: any role asking for more is clamped

compression:
  proxy: http://127.0.0.1:8787    # Headroom, started with the factory
  route: all                      # every provider in models:, cloud and local; no direct calls
  output_shaper: false            # turn on after the Phase 0 trial if it passes
  on_proxy_down: restart_then_pause   # restart once; if still down, pause and alert you

models:
  opus:    { provider: claude,   id: claude-opus-5-5 }
  sonnet:  { provider: claude,   id: claude-sonnet-5-5 }
  haiku:   { provider: claude,   id: claude-haiku-5-5 }   # was claude-haiku-4-5-20251001 until 2026-10-08
  muse:    { provider: opencode, id: opencode/muse-spark-1-3-contributor-free }
  gemma:   { provider: ollama,   id: gemma4:12b, num_ctx: 65536 }
  qwen:    { provider: ollama,   id: qwen3.5:9b, num_ctx: 131072 }
  laya:    { provider: local-systemone, id: laya }

roles:
  visual_app:  { model: opus,   effort: medium }
  ceo_plan:    { model: opus,   effort: medium }
  ceo_chat:    { model: opus,   effort: low }
  dispatcher:  { model: laya }
  manager:     { model: haiku }
  worker:      { model: haiku }
  chores:      { model: qwen }
  small_edits: { model: gemma }
  reviewer:    { model: sonnet, effort: medium }
  critic:      { model: sonnet, effort: medium }
  qa_report:   { model: haiku }
  summariser:  { model: qwen }

escalation:
  - { model: haiku,  max_rounds: 3 }
  - { model: sonnet, effort: medium, max_rounds: 2 }
  - { model: opus,   effort: medium, max_rounds: 2 }
  - needs_you

tiers:
  bronze: { critic: { model: sonnet, effort: low },    max_rung: sonnet }
  silver: { critic: { model: sonnet, effort: medium } }
  gold:   { critic: { model: opus,   effort: medium }, start_rung: opus }

usage:
  weekly_limit_default: 0.50      # back to this at every weekly reset
  weekly_alerts: [0.30, 0.40, 0.45]
  raise_options: [0.60, 0.70, 0.80, 0.90, 0.99]
  alert_before_limit: 0.05        # one alert 5% before a raised limit
  on_limit: graceful_stop         # finish turn, commit, note, stop
  five_hour_pause: 0.80           # protects your workday sessions
  non_claude_workers_on_stop: continue   # PRs queue for review

context:
  compact_at: 0.70        # local models: harness writes a handoff note and restarts
  clear_on_issue_done: true
```

Model IDs other than Claude's should be confirmed against your installed Ollama tags and OpenCode model list.

## Weekly usage meter

The factory shares your Claude subscription with your day-job work, so it gets a weekly allowance of 50% by default and only goes past that when you say so. Every paid plan has a 5-hour session limit and a weekly limit across all models, and Agent SDK sessions currently draw from the same pool as interactive use ([source](https://www.datacamp.com/tutorial/claude-code-usage-limits)). The meter shows your whole account's usage, work included, which is what the limits should be judged against.

**Getting the numbers:** Claude Code has no usage command; it passes the live rate limits only to its status-line script, as JSON ([source](https://github.com/arturl95/claude-usage-monitor)). The office installs a small status-line script that writes those numbers to a file, and the server reads the file. Tools such as [heavy-usage](https://github.com/heavyc-dev/heavy-usage) already do this. Avoid tools that call undocumented usage endpoints; they can break without notice.

**To test first:** whether agent sessions started through the SDK trigger the status-line script. If not, the fallback is counting each role's tokens locally against a weekly budget you set, plus Claude Code's StopFailure hook, which fires on rate-limit errors ([source](https://www.morphllm.com/claude-code-usage-limits)).

**Getting the numbers, simpler option:** the Agent SDK already sends a rate-limit warning event during sessions ([cubefarm issue #40](https://github.com/leonvanzyl/cubefarm/issues/40)); check whether it carries usage percentages before building the status-line route.

**The weekly limit you control:**

1. **Default limit: 50%.** All Claude roles work normally below it.
2. **Alerts at 30%, 40% and 45%:** the CEO texts you with the day and current usage, e.g. "Tuesday, 40% used".
3. **At 50% the CEO stops all Claude work** and asks whether to raise the limit to 60%, 70%, 80%, 90% or 99%, or keep the factory closed until the weekly reset.
4. **After you raise it,** you get one alert 5% before the new limit, and Claude work stops at the limit if you haven't answered by then.
5. **The limit resets to 50% when your weekly usage resets,** so a Friday or Sunday override never carries into the next work week.
6. **The 5-hour window gets a guard too:** Claude work pauses at 80% of the 5-hour window, so a burst from the factory never locks you out mid-workday. It resumes on its own when the window resets.

**What "stop" means:** agents finish their current turn, commit, write a handoff note and stop; nothing is killed mid-edit. Muse Spark and local workers carry on with their current issues, and finished PRs queue at the docks until reviewers return.

| Event | In the world |
| --- | --- |
| Below 30% | HQ fuel gauge green |
| 30%, 40%, 45% alerts | Gauge amber; CEO's phone rings |
| Limit reached | Gauge red; review presses go dark; inspectors walk back to HQ |
| Waiting for your answer | CEO stands at HQ with his phone out; nameplates read Paused · awaiting CEO |

**Open and close buttons:** each factory gets an Open / Close switch in its panel, and HQ has Close all and Open all. Closing is the same graceful stop as above, and a closed factory takes no new issues until you open it, whatever the usage. This is how you park a personal project on a Tuesday and reopen it Friday.

The resource bar shows both bars with reset countdowns, e.g. Weekly 62% · resets Thu 09:00 and 5-hour 40% · resets 2h 15m.

## Context: compacting and clearing

Claude Code and OpenCode compact on their own, but Ollama does not, so the orchestrator handles it for local models; every compact or clear, from any model, sends the cleaning crew.

**Local models (Gemma, Qwen):**

1. **Set the context size explicitly** per model in the config. Ollama runs at the size you give it, not the model's maximum, and older tokens are cut off without warning when it fills, so the agent quietly forgets its task.
2. **Count tokens every turn.** Ollama reports the prompt's token count in each response, so the harness always knows how full the context is.
3. **Compact at 70%:** the harness asks the model for a short handoff note (goal, files changed, what works, what failed, next step), saves it to a notes file in the worktree, and starts a fresh session with the system prompt, the issue, the note and a summary of the current diff.
4. **Clear when an issue is done:** a new issue always starts a fresh session. Nothing carries over except the notes file.
5. **Keep sessions short by design:** fix rounds get only the parsed error output, not the whole history.

**Claude and Muse Spark:** listen for their compaction events (Claude Code has a PreCompact hook) and only trigger the visuals; no extra handling.

**In the world:**

| Event | What you see |
| --- | --- |
| Context filling up | Clutter builds on the active zone: paper scraps, stray parts, oil spots; more mess means a cleanup is near |
| Compacting | A cleaning crew (overalls, brooms, a small sweeper cart) arrives and tidies the zone while work pauses; tag reads Tidying up |
| Clearing at issue end | Full sweep of the floor, whiteboard wiped, crew leaves; zone goes dim until the next issue |
| Local model forced compact | Same crew, plus a clipboard handoff to the worker, showing the note was written |

## Guardrails and open points

- **Not fully free any more.** Claude roles run on your Claude subscription (as cubefarm does) or an API key; the free parts are Muse Spark and the local models. The resource bar should show Claude usage remaining.
- **Muse Spark's free tier has a catch.** It is a limited-time "Contributor" promotion; check OpenCode's terms on how prompts and code are used before pointing it at private code, and plan for the paid tier or a fallback if it ends.
- **Set effort explicitly.** Sonnet 5.5 defaults to high on the API, which breaks the medium cap if left unset; the orchestrator should always send effort and clamp anything above medium. The trade-off of the cap: the hardest bugs may reach Needs you more often, which the two-week review will show.
- **Caps:** a per-factory daily token budget, a global limit on concurrent Claude sessions, and the weekly limit and 5-hour guard from the usage section.
- **Watch the numbers for two weeks,** then tune: if Muse Spark rarely reaches rung 3, keep it; if Sonnet rescues often, move risky issue types to start on Sonnet.
- **Haiku 5.5** replaced Haiku 4.5 on 2026-10-08 (`haiku` in the config). Unlike 4.5 it takes the effort parameter, so it gets an explicit effort capped at medium like the other Claude models. It is a candidate for Bronze-tier reviews.

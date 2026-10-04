# Usage readings source

How the usage-limits engine gets live weekly and 5-hour Claude usage numbers.
Researched Oct 2026 for issue #12. Rule: no undocumented usage endpoints.

## Answers

### 1. Does the Agent SDK's rate-limit event carry usage percentages?

**Sometimes, but not reliably enough for a live meter — do not build on it.**

The SDK emits `rate_limit_event` messages carrying an `SDKRateLimitInfo`
object with roughly these fields:

```json
{
  "type": "rate_limit_event",
  "rate_limit_info": {
    "status": "allowed_warning",
    "resetsAt": 1700000000000,
    "utilization": 0.85,
    "rateLimitType": "five_hour",
    "overageStatus": "allowed",
    "isUsingOverage": false
  }
}
```

- `utilization` is a float 0.0–1.0 and **optional**. In normal operation
  (`status: "allowed"`) the event **omits** it; it only appears once a bucket
  crosses a warning threshold.
- `rateLimitType` is one of `five_hour`, `seven_day`, `overage`.
- Internal per-bucket data (also `seven_day_opus` / `seven_day_sonnet`
  splits) is cached inside the SDK from `anthropic-ratelimit-unified-*`
  response headers, but that cache is not exposed to SDK consumers.

Sources:

- `RateLimitEvent` field reference
  (claude-code v0.36.5 hexdocs): `status`, `resets_at`, `utilization`
  (optional), `rate_limit_type`, overage fields.
- anthropics/claude-code#50518 ("expose per-bucket rate-limit utilization
  to headless SDK consumers"): root-cause analysis showing the event only
  carries `utilization` past a threshold, and the issue was **closed as not
  planned**. So this gap is a known, accepted upstream limitation.
- anthropics/claude-code#26392: `SDKRateLimitInfo` / `SDKRateLimitEvent`
  types were missing from SDK docs (confirming this surface is
  semi-documented at best).

Two further caveats:

- Since June 2026, Agent SDK / `claude -p` usage draws from a **separate
  monthly credit pool**, not the subscription 5-hour/7-day windows
  (Claude help center, "Use the Claude Agent SDK with your Claude plan").
  The subscription percentages therefore describe interactive use; SDK
  worker burn may not move them. Treat cross-pool accounting as unconfirmed
  and re-check if worker spend ever counts against the meter.
- What could not be confirmed: the exact warning threshold at which
  `utilization` starts appearing. It is an internal detail; the code path
  (`bM4()` threshold check in the bundled CLI, per #50518) is minified and
  version-specific, so we do not depend on it.

**Decision:** the engine does not use the SDK rate-limit event as its
readings source.

### 2. What JSON fields does the status-line script receive?

**Fully documented and stable — this is the readings route.**

Claude Code pipes a JSON object to the configured `statusLine` command on
stdin. The usage fields (official status-line docs) are:

| Field | Meaning |
| --- | --- |
| `rate_limits.five_hour.used_percentage` | % of the 5-hour window consumed, 0–100 |
| `rate_limits.five_hour.resets_at` | Unix epoch **seconds** when the 5-hour window resets |
| `rate_limits.seven_day.used_percentage` | % of the weekly window consumed, 0–100 |
| `rate_limits.seven_day.resets_at` | Unix epoch **seconds** when the weekly window resets |
| `rate_limits.spend_limit.*` | Only behind a Claude apps gateway; not used by the factory |

Presence rules (all from the official docs):

- Present only for claude.ai Pro/Max subscribers (or a gateway spend
  limit), and only **after the first API response** in the session.
- Each window (`five_hour`, `seven_day`) may be **independently absent**;
  a window is dropped once its `resets_at` passes.
- Scripts must read defensively, e.g.
  `jq -r '.rate_limits.five_hour.used_percentage // empty'`.

Naming note: the plan calls the weekly window "weekly"; Claude Code calls
it `seven_day`. They are the same window. The per-model Opus/Sonnet weekly
splits some third-party scripts show are **not** in the stdin JSON — those
tools fall back to the OAuth usage API, which is exactly the undocumented
endpoint we avoid. The file route therefore carries only the two
account-level windows (5-hour + 7-day all-models), which is all the limits
engine needs (50%-of-weekly default, 80% 5-hour pause).

Sources:

- Official docs: `code.claude.com/docs/en/statusline.md` ("Available data"
  table, "Full JSON schema", "Rate limit usage" example).
- Community confirmation: `arturl95/claude-usage-monitor` (status-line
  script receives live rate limits as JSON), `heavyc-dev/heavy-usage`.

### 3. Do SDK sessions run the status-line script?

**No.**

The status-line command runner is invoked from exactly one call site inside
the Claude Code TUI's React tree. It never runs in headless / Agent SDK
mode, so SDK-spawned workers, reviewers and critics never execute the
script in their own sessions. Hooks (`PreToolUse`, `Stop`,
`SessionStart`, …) do not receive rate-limit data either, so they are not
a workaround.

Source: root-cause analysis in anthropics/claude-code#50518.

**Consequence for the design:** the plan's route still works, but only via
the operator's **interactive** sessions. The office installs the
status-line script in the user's Claude Code settings
(`~/.claude/settings.json`); every interactive reply refreshes the JSON
file; the engine server reads the file. SDK-only stretches with no
interactive session alongside will have no fresh readings, so the reader
reports `unknown` (never 0%) and the limits engine must treat `unknown` as
"no new information", not "usage is zero". The plan's fallback — counting
each role's tokens locally plus the StopFailure hook on rate-limit
errors — remains the backup for SDK-dark stretches and is out of scope
for this issue.

## Chosen design (this issue)

1. `tools/usage-statusline/` — a small script for the operator's
   interactive Claude Code `statusLine` setting. It reads the stdin JSON,
   extracts the two windows, and writes them to a JSON file whose path
   comes from engine config. Pure stdin parsing, zero network calls.
2. `src/usage/readings.ts` — a `UsageReadingsSource` interface plus a
   `StatusLineFileSource` that reads that file: tolerant of a missing file,
   malformed JSON, missing windows, expired windows (`resets_at` at or
   before now counts as absent, mirroring the status-line docs that a
   window is dropped once its `resets_at` passes; both expired →
   `unknown`/`no-windows`), and stale data (older than a
   configurable max age → `unknown`). It never reports 0% unless the file
   genuinely says 0% for a live window. The reader is pure (no new I/O
   beyond reading the file). The file path currently comes from the
   `StatusLineFileSource` constructor option; reading it from engine
   config is pending until a config file exists.
3. Nothing calls usage APIs, OAuth endpoints, or `/usage` scraping. The
   only data path is the documented stdin JSON → local file → local read.

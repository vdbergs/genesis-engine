# Starts the one Headroom proxy every Genesis Engine model call goes through (principle 6).
#   /v1/messages           -> Anthropic   (Claude Code, cubefarm's Claude agents)
#   /v1/responses, /chat   -> OpenCode Zen (Muse Spark via OpenCode)
# The factory starts OpenCode through `headroom wrap opencode` (src/providers/opencode-wrapper.ts),
# which points provider.opencode.options.baseURL at this proxy.
# -OutputShaper turns on the output shaper (config compression.output_shaper).
param([switch]$OutputShaper)
$env:HEADROOM_BEACON = 'off'
if ($OutputShaper) { $env:HEADROOM_OUTPUT_SHAPER = '1' }
headroom proxy --port 8787 --openai-api-url https://opencode.ai/zen --provider-name 'OpenCode Zen' @args

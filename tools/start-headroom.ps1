# Starts the one Headroom proxy every Genesis Engine model call goes through (principle 6).
#   /v1/messages           -> Anthropic   (Claude Code, cubefarm's Claude agents)
#   /v1/responses, /chat   -> OpenCode Zen (Muse Spark via OpenCode)
# OpenCode reaches it through provider.opencode.options.baseURL in ~/.config/opencode/opencode.jsonc.
$env:HEADROOM_BEACON = 'off'
headroom proxy --port 8787 --openai-api-url https://opencode.ai/zen --provider-name 'OpenCode Zen' @args

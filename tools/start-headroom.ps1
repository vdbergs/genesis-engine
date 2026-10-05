# Starts the one Headroom proxy every Genesis Engine model call goes through (principle 6).
#   /v1/messages           -> Anthropic   (Claude Code, cubefarm's Claude agents)
#   /v1/responses, /chat   -> OpenCode Zen (Muse Spark via OpenCode)
# OpenCode reaches it through provider.opencode.options.baseURL in ~/.config/opencode/opencode.jsonc.
# -Port defaults to 8787; tools/headroom-service.ps1 passes the port from compression.proxy.
param(
    [int]$Port = 8787,
    [string]$Headroom = 'headroom'
)
$env:HEADROOM_BEACON = 'off'
& $Headroom proxy --port $Port --openai-api-url https://opencode.ai/zen --provider-name 'OpenCode Zen'

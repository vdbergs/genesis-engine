# A second Headroom in TOKEN mode for the Headroom mode test (owner, 2026-10-08).
# Worker sessions of tickets in experiments.headroom_token_mode.arm go through it; everything
# else stays on the normal Headroom (cache mode, port 8787). Its state lives apart, under
# .state/headroom-token-test, so the normal proxy's savings history is untouched.
#   tools/start-headroom-token-test.ps1            # port 8789
param(
    [int]$Port = 8789,
    [string]$Headroom = 'headroom'
)
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
$env:HEADROOM_BEACON = 'off'
$env:HEADROOM_WORKSPACE_DIR = Join-Path $repo '.state\headroom-token-test'
New-Item -ItemType Directory -Force $env:HEADROOM_WORKSPACE_DIR | Out-Null
& $Headroom proxy --port $Port --mode token --openai-api-url https://opencode.ai/zen --provider-name 'OpenCode Zen'

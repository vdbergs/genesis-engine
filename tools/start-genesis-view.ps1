# Starts the Genesis 3D view (genesis serve) on http://127.0.0.1:8790 with live GitHub data.
# Build first: npx tsc -p tsconfig.build.json; cd client; npm run build
$ErrorActionPreference = 'Stop'
# The Claude desktop app sets ANTHROPIC_BASE_URL for what it starts; Genesis points every
# model call at Headroom itself, and its tests refuse any other base URL.
Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$remote = git remote get-url origin
if ($remote -match 'github\.com[:/]([^/]+)/([^/.]+)') { $env:GITHUB_OWNER = $Matches[1]; $env:GITHUB_REPO = $Matches[2] }
$env:GITHUB_TOKEN = & 'C:\Program Files\GitHub CLI\gh.exe' auth token
node dist/cli.js serve --static client/dist

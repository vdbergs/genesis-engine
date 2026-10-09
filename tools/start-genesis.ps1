# Starts Genesis Engine: `genesis check`, then `genesis run`.
#
#   tools/start-genesis.ps1 -Issue 105 -Once   # one issue, start to finish, then exit
#   tools/start-genesis.ps1 -Label genesis     # keep running, only issues labelled "genesis"
#   tools/start-genesis.ps1                    # keep running on every open issue
#
# Needs Headroom running (tools/start-headroom.ps1) and Claude Code logged in.
# GitHub access comes from the GitHub CLI login; the token is never printed.
param(
    [int[]]$Issue,
    [string]$Label,
    [switch]$Once,
    [switch]$NoBuild,
    [string]$Config
)
$ErrorActionPreference = 'Stop'
# The Claude desktop app sets ANTHROPIC_BASE_URL for what it starts; Genesis points every
# model call at Headroom itself, and its tests refuse any other base URL.
Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $repo

# GitHub owner/repo from the origin remote, token from the GitHub CLI.
$origin = git remote get-url origin
if ($origin -notmatch 'github\.com[:/](?<owner>[^/]+)/(?<name>[^/.]+)') { throw "origin is not a GitHub repo: $origin" }
$env:GITHUB_OWNER = $Matches.owner
$env:GITHUB_REPO = $Matches.name
$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = 'C:\Program Files\GitHub CLI\gh.exe' }
$env:GITHUB_TOKEN = (& $gh auth token)
if (-not $env:GITHUB_TOKEN) { throw 'GitHub CLI is not logged in: run gh auth login' }

try { Invoke-WebRequest http://127.0.0.1:8787/health -UseBasicParsing -TimeoutSec 3 | Out-Null }
catch { throw 'Headroom is not running: start tools/start-headroom.ps1 first (principle 6)' }

# Both the first start and every restart run the full build (orchestrator and web app) and then
# restart the view, so the owner sees what was built. When tools/genesis-supervisor.ps1 owns the
# view the restart goes through it: this script leaves the view alone.
function Test-SupervisorRunning {
    $found = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'genesis-supervisor\.ps1' }
    return [bool]$found
}

function Restart-View {
    if (Test-SupervisorRunning) { Write-Host 'The supervisor owns the view: not restarting it here'; return }
    Write-Host 'Restarting the view...'
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'cli\.js"? serve' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Process powershell -ArgumentList @('-NoProfile', '-File', (Join-Path $PSScriptRoot 'start-genesis-view.ps1'))
}

function Build-All {
    Write-Host 'Building (npm run build: orchestrator and web app)...'
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'build failed' }
    Restart-View
}

if (-not $NoBuild) { Build-All }

$common = @()
if ($Config) { $common += @('--config', $Config) }

node dist/cli.js check @common
if ($LASTEXITCODE -ne 0) { throw 'genesis check failed; fix the failing check above before running' }

$runArgs = @('run') + $common
foreach ($n in $Issue) { $runArgs += @('--issue', "$n") }
if ($Label) { $runArgs += @('--label', $Label) }
if ($Once) { $runArgs += '--once' }
Write-Host "genesis $($runArgs -join ' ')  (GitHub: $env:GITHUB_OWNER/$env:GITHUB_REPO)"
# Exit code 75 means the lunch break is over (genesis lunch): rebuild and start again. Any other code stops here.
while ($true) {
    node dist/cli.js @runArgs
    if ($LASTEXITCODE -ne 75) { break }
    Write-Host 'Back from lunch: restarting Genesis on the new build...'
    if (-not $NoBuild) { Build-All }
}
exit $LASTEXITCODE

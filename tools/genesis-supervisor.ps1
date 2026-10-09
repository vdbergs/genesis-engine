# Starts and watches Genesis (genesis run), the web view (genesis serve) and, while
# experiments.headroom_token_mode is enabled, the token-test Headroom. The normal Headroom stays
# with its boot task.
#
#   tools/genesis-supervisor.ps1 -Label genesis
#
# When genesis run takes its lunch break (exit code 75) it keeps dist as dist.previous and runs
# `npm run build` (orchestrator and web app) first. If the build fails it restores dist.previous,
# starts genesis run again, leaves the view running and files a Needs-you notice naming the failed
# commit. If it passes it stops the view and test Headroom, waits 10 seconds, starts everything
# again and runs `genesis check`; a failing check restores dist.previous the same way. Any other exit code stops everything.
# The decisions live in src/supervisor/restart.ts; this script only handles the processes.
# Every step is logged with local times to .state/supervisor.log.
param(
    [int[]]$Issue,
    [string]$Label,
    [string]$Config
)
$ErrorActionPreference = 'Stop'
# Genesis points every model call at Headroom itself, and its tests refuse any other base URL.
Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $repo
New-Item -ItemType Directory -Force .state | Out-Null
$logFile = Join-Path $repo '.state\supervisor.log'
$supervisor = 'dist/supervisor/cli.js'

function Write-Step([string]$Message) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    Write-Host $line
    Add-Content -Path $logFile -Value $line
}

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

$common = @()
if ($Config) { $common += @('--config', $Config) }
$runArgs = @('dist/cli.js', 'run') + $common
foreach ($n in $Issue) { $runArgs += @('--issue', "$n") }
if ($Label) { $runArgs += @('--label', $Label) }

$script:run = $null
$script:side = @{}

function Stop-Tree($Process) {
    if ($Process -and -not $Process.HasExited) { taskkill /PID $Process.Id /T /F | Out-Null }
}

# The view and the test Headroom; genesis run is stopped by its own exit.
function Stop-Side {
    foreach ($p in $script:side.Values) { Stop-Tree $p }
    $script:side = @{}
}

function Stop-All {
    Stop-Side
    Stop-Tree $script:run
}

function Start-All {
    $names = @(node $supervisor processes @common)
    if ($LASTEXITCODE -ne 0) { throw 'could not read the config' }
    foreach ($name in $names) {
        switch ($name) {
            'genesis-run' { $script:run = Start-Process node -ArgumentList $runArgs -NoNewWindow -PassThru }
            'view' { $script:side[$name] = Start-Process node -ArgumentList @('dist/cli.js', 'serve', '--static', 'client/dist') -NoNewWindow -PassThru }
            'headroom-token-test' {
                $script:side[$name] = Start-Process powershell -ArgumentList @('-NoProfile', '-File', (Join-Path $PSScriptRoot 'start-headroom-token-test.ps1')) -NoNewWindow -PassThru
            }
        }
        Write-Step "started $name"
    }
}

function Test-Check {
    $out = node dist/cli.js check @common 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0) { return @{ ok = $true } }
    return @{ ok = $false; detail = "genesis check failed: $($out.Trim())" }
}

node $supervisor clear-lock | ForEach-Object { Write-Step $_ }
$first = Test-Check
if (-not $first.ok) { throw $first.detail }
Start-All

while ($true) {
    $script:run.WaitForExit()
    $code = $script:run.ExitCode
    if ($code -ne 75) {
        Write-Step "genesis run exited with code $code: stopping everything"
        Stop-All
        exit $code
    }
    Write-Step 'Back from lunch (exit 75): building before anything is stopped'

    Write-Step 'Keeping the current dist as dist.previous'
    if (Test-Path dist.previous) { Remove-Item dist.previous -Recurse -Force }
    if (Test-Path dist) { Copy-Item dist dist.previous -Recurse }

    Write-Step 'Building (npm run build: orchestrator and web app)'
    $buildOut = npm run build 2>&1 | Out-String
    $result = @{ ok = ($LASTEXITCODE -eq 0); detail = "build failed: $($buildOut.Trim())" }
    if (-not $result.ok) {
        # A failed build keeps the old view running; only genesis run starts again, on dist.previous.
        Write-Step "Build failed: $($result.detail). Restoring dist.previous, the view keeps running"
        $commit = (git rev-parse --short HEAD)
        if (Test-Path dist.previous) {
            if (Test-Path dist) { Remove-Item dist -Recurse -Force }
            Copy-Item dist.previous dist -Recurse
            Write-Step 'dist.previous restored'
        }
        node $supervisor clear-lock | ForEach-Object { Write-Step $_ }
        $script:run = Start-Process node -ArgumentList $runArgs -NoNewWindow -PassThru
        Write-Step 'started genesis-run'
        node $supervisor notice --failure $result.detail
        Write-Step "Needs-you notice filed (failed commit $commit)"
        continue
    }
    Write-Step 'Stopping the view and test Headroom'
    Stop-All
    Write-Step 'Waiting 10 s'
    Start-Sleep -Seconds 10
    if ($result.ok) {
        node $supervisor clear-lock | ForEach-Object { Write-Step $_ }
        Start-All
        Write-Step 'Running genesis check'
        $result = Test-Check
        if ($result.ok) { Write-Step 'Restart done'; continue }
        Write-Step 'Stopping everything for the roll back'
        Stop-All
    }

    Write-Step "Failed: $($result.detail). Restoring dist.previous"
    $failure = $result.detail
    $commit = (git rev-parse --short HEAD)
    if (Test-Path dist.previous) {
        if (Test-Path dist) { Remove-Item dist -Recurse -Force }
        Copy-Item dist.previous dist -Recurse
        Write-Step 'dist.previous restored'
    }
    else { Write-Step 'No dist.previous to restore: starting on the current dist' }
    node $supervisor clear-lock | ForEach-Object { Write-Step $_ }
    Start-All
    if (Test-Path dist.previous) {
        $again = Test-Check
        Write-Step $(if ($again.ok) { 'genesis check passes on dist.previous' } else { "genesis check FAILS on dist.previous: $($again.detail)" })
    }
    node $supervisor notice --failure $failure
    Write-Step "Needs-you notice filed (failed commit $commit)"
}

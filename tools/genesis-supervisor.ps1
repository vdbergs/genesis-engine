# Starts and watches Genesis (genesis run), the web view (genesis serve) and, while
# experiments.headroom_token_mode is enabled, the token-test Headroom. The normal Headroom stays
# with its boot task. tools/start-genesis.ps1 is a thin wrapper around this script.
#
#   tools/genesis-supervisor.ps1 -Label genesis
#
# The first start and every lunch restart (genesis run exits with code 75) run the same steps: keep
# dist as dist.previous, `npm run build` (orchestrator and web app), `genesis check`, start. A failed
# build or check restores dist.previous, starts on it and files a Needs-you notice naming the failed
# commit. Any other exit code of genesis run is a crash: it is restarted after 30 seconds, at most
# 3 times in 10 minutes, then the notice is filed and everything stops. A failure before anything
# starts (login, Headroom, config) is logged and filed as a notice as well.
# The decisions live in src/supervisor/restart.ts; this script only handles the processes.
# Every step is logged with local times to .state/supervisor.log, from the first line on.
param(
    [int[]]$Issue,
    [string]$Label,
    [string]$Config,
    [switch]$Once
)
$ErrorActionPreference = 'Stop'
# The log comes first, built from the script's own folder, so even a failure in the setup below
# leaves a line in .state/supervisor.log.
$logFile = Join-Path $PSScriptRoot '..\.state\supervisor.log'
$supervisor = 'dist/supervisor/cli.js'

function Write-Step([string]$Message) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    Write-Host $line
    try {
        New-Item -ItemType Directory -Force (Split-Path $logFile) | Out-Null
        Add-Content -Path $logFile -Value $line
    }
    catch { Write-Host "Could not write to ${logFile}: $($_.Exception.Message)" }
}

# Last resort: whatever escapes the try blocks below is still logged before the script ends.
trap {
    Write-Step "Supervisor failed: $($_.Exception.Message)"
    exit 1
}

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

# Windows PowerShell 5.1 reports an empty ExitCode for a Start-Process -PassThru process unless its
# handle is opened while it runs: without this a lunch exit (75) looked like a crash.
function Start-GenesisRun {
    $script:run = Start-Process node -ArgumentList $runArgs -NoNewWindow -PassThru
    $null = $script:run.Handle
}

function Start-Run {
    Start-GenesisRun
    Write-Step 'started genesis-run'
}

# A view or test Headroom left by an earlier start (another script, a closed window) holds the port,
# and the new one would die at once: stop them first.
function Stop-Strays {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'cli\.js"? serve' } |
        ForEach-Object { Write-Step "Stopping a view left running (pid $($_.ProcessId))"; taskkill /PID $_.ProcessId /T /F | Out-Null }
    Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'start-headroom-token-test\.ps1' -and $_.ProcessId -ne $PID } |
        ForEach-Object { Write-Step "Stopping a test Headroom left running (pid $($_.ProcessId))"; taskkill /PID $_.ProcessId /T /F | Out-Null }
}

function Start-All {
    $names = @(node $supervisor processes @common)
    if ($LASTEXITCODE -ne 0) { throw 'could not read the config' }
    Stop-Strays
    foreach ($name in $names) {
        switch ($name) {
            'genesis-run' { Start-GenesisRun }
            'view' { $script:side[$name] = Start-Process node -ArgumentList @('dist/cli.js', 'serve', '--static', 'client/dist') -NoNewWindow -PassThru }
            'headroom-token-test' {
                $script:side[$name] = Start-Process powershell -ArgumentList @('-NoProfile', '-File', (Join-Path $PSScriptRoot 'start-headroom-token-test.ps1')) -NoNewWindow -PassThru
            }
        }
        Write-Step "started $name"
    }
}

# Runs a native command and returns its output as text. Windows PowerShell 5.1 turns redirected
# stderr into an error, which 'Stop' would throw; the exit code ($LASTEXITCODE) decides instead.
function Invoke-Native([scriptblock]$Command) {
    $ErrorActionPreference = 'Continue'
    return (& $Command 2>&1 | ForEach-Object { "$_" } | Out-String)
}

function Test-Check {
    $out = Invoke-Native { node dist/cli.js check @common }
    if ($LASTEXITCODE -eq 0) { return @{ ok = $true } }
    return @{ ok = $false; detail = "genesis check failed: $($out.Trim())" }
}

function Clear-Lock { node $supervisor clear-lock | ForEach-Object { Write-Step $_ } }

function Send-Notice([string]$Failure, [string]$Kind) {
    $commit = (git rev-parse --short HEAD)
    node $supervisor notice --failure $Failure --kind $Kind
    Write-Step "Needs-you notice filed (commit $commit)"
}

function Restore-Previous {
    if (Test-Path dist.previous) {
        if (Test-Path dist) { Remove-Item dist -Recurse -Force }
        Copy-Item dist.previous dist -Recurse
        Write-Step 'dist.previous restored'
    }
    else { Write-Step 'No dist.previous to restore: starting on the current dist' }
}

# The first start and every lunch restart. -ViewRunning is true when only genesis run has exited.
function Invoke-Startup([bool]$ViewRunning) {
    Write-Step 'Keeping the current dist as dist.previous'
    if (Test-Path dist.previous) { Remove-Item dist.previous -Recurse -Force }
    if (Test-Path dist) { Copy-Item dist dist.previous -Recurse }

    Write-Step 'Building (npm run build: orchestrator and web app)'
    $buildOut = Invoke-Native { npm run build }
    if ($LASTEXITCODE -ne 0) {
        $failure = "build failed: $($buildOut.Trim())"
        Write-Step "Build failed: $failure. Restoring dist.previous"
        Restore-Previous
        Clear-Lock
        # A running view keeps the old build; only genesis run starts again.
        if ($ViewRunning) { Start-Run } else { Start-All }
        Send-Notice $failure 'rollback'
        return
    }
    if ($ViewRunning) {
        Write-Step 'Stopping the view and test Headroom'
        Stop-All
        Write-Step 'Waiting 10 s'
        Start-Sleep -Seconds 10
    }
    Clear-Lock
    Write-Step 'Running genesis check'
    $checked = Test-Check
    if (-not $checked.ok) {
        Write-Step "Check failed: $($checked.detail). Restoring dist.previous"
        Restore-Previous
        Clear-Lock
        Write-Step 'Starting everything on the previous build'
        Start-All
        Send-Notice $checked.detail 'rollback'
        return
    }
    Write-Step 'Starting everything'
    Start-All
}

Write-Step 'supervisor starting'
try {
    $repo = Resolve-Path (Join-Path $PSScriptRoot '..')
    Set-Location $repo
    Write-Step "Working in $repo"

    # Genesis points every model call at Headroom itself, and its tests refuse any other base URL.
    Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue

    Write-Step 'Checking the GitHub login'
    $origin = (Invoke-Native { git remote get-url origin }).Trim()
    if ($LASTEXITCODE -ne 0) { throw "could not read the origin remote: $origin" }
    if ($origin -notmatch 'github\.com[:/](?<owner>[^/]+)/(?<name>[^/.]+)') { throw "origin is not a GitHub repo: $origin" }
    $env:GITHUB_OWNER = $Matches.owner
    $env:GITHUB_REPO = $Matches.name
    $cli = (Get-Command gh -ErrorAction SilentlyContinue).Source
    if (-not $cli) { $cli = 'C:\Program Files\GitHub CLI\gh.exe' }
    $token = (Invoke-Native { & $cli auth token }).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $token) { throw 'GitHub CLI is not logged in: run its login first' }
    $env:GITHUB_TOKEN = $token

    Write-Step 'Checking Headroom'
    try { Invoke-WebRequest http://127.0.0.1:8787/health -UseBasicParsing -TimeoutSec 3 | Out-Null }
    catch { throw 'Headroom is not running: start tools/start-headroom.ps1 first (principle 6)' }

    $common = @()
    if ($Config) { $common += @('--config', $Config) }
    $runArgs = @('dist/cli.js', 'run') + $common
    foreach ($n in $Issue) { $runArgs += @('--issue', "$n") }
    if ($Label) { $runArgs += @('--label', $Label) }
    if ($Once) { $runArgs += '--once' }

    Invoke-Startup $false
}
catch {
    $message = $_.Exception.Message
    Write-Step "Startup failed: $message"
    Stop-All
    if (Test-Path $supervisor) {
        try { Send-Notice $message 'startup' } catch { Write-Step "Could not file the notice: $($_.Exception.Message)" }
    }
    else { Write-Step 'No build to file the notice with: logged only' }
    exit 1
}

$crashes = @()
try {
    while ($true) {
        $script:run.WaitForExit()
        $code = $script:run.ExitCode
        if ($code -eq 75) {
            Write-Step 'Back from lunch (exit 75): building before anything is stopped'
            Invoke-Startup $true
            continue
        }
        if ($Once -and $code -eq 0) {
            Write-Step 'genesis run finished (--once): stopping everything'
            Stop-All
            exit 0
        }
        # Windows PowerShell drops an empty argument, so the first crash passes 'none'.
        $history = if ($crashes.Count) { $crashes -join ',' } else { 'none' }
        $plan = node $supervisor crash --history $history --now ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) | ConvertFrom-Json
        $crashes = @($plan.history)
        if ($plan.action -eq 'stop') {
            $failure = "genesis run crashed (exit code $code) more than 3 times in 10 minutes"
            Write-Step "${failure}: stopping everything"
            Send-Notice $failure 'crash'
            Stop-All
            exit $code
        }
        Write-Step "genesis run exited with code ${code}: restarting in 30 s (restart $($crashes.Count) of 3)"
        Start-Sleep -Seconds 30
        Clear-Lock
        Start-Run
    }
}
catch {
    $message = $_.Exception.Message
    Write-Step "Supervisor failed: $message"
    Stop-All
    try { Send-Notice $message 'startup' } catch { Write-Step "Could not file the notice: $($_.Exception.Message)" }
    exit 1
}

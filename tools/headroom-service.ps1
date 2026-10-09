# Persistent Headroom service: starts the proxy and restarts it whenever it exits.
# The port (and routing) come from `genesis headroom-args`, which reads compression.proxy
# in genesis.config.yaml through the shared config loader, never a literal.
#   tools/headroom-service.ps1             # run the supervisor loop in the foreground
#   tools/headroom-service.ps1 -Install    # register a scheduled task: starts at boot as you, restarts on failure
# Needs `npm run build` first (uses dist/cli.js).
param(
    [switch]$Install,
    [string]$Config,
    [string]$Headroom
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
if (-not $Config) { $Config = Join-Path $repo 'genesis.config.yaml' }
# Absolute path, so a boot-time task does not depend on the interactive PATH.
if (-not $Headroom) { $Headroom = (Get-Command headroom -ErrorAction SilentlyContinue).Source }
if (-not $Headroom) { throw 'headroom not found on PATH; pass -Headroom <path to headroom.exe>' }

if ($Install) {
    $self = Join-Path $PSScriptRoot 'headroom-service.ps1'
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$self`" -Config `"$Config`" -Headroom `"$Headroom`""
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
    # Runs as the installing user (not elevated, and without needing them logged in), so it uses their config and tools.
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName 'GenesisHeadroom' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName 'GenesisHeadroom'
    Write-Host 'Registered and started scheduled task GenesisHeadroom (starts at boot, restarts on failure).'
    return
}

$env:HEADROOM_BEACON = 'off'
# The watchdog restarts the proxy (by stopping it, so the loop below relaunches it) after repeated
# failed health checks. Started once, in the background; stopped with this script.
$watchdog = Start-Process -FilePath 'node' -ArgumentList @((Join-Path $repo 'dist/cli.js'), 'headroom-watchdog', '--config', $Config) -WindowStyle Hidden -PassThru
Register-EngineEvent -SourceIdentifier PowerShell.Exiting -Action { if ($watchdog -and -not $watchdog.HasExited) { Stop-Process -Id $watchdog.Id -Force } } | Out-Null
while ($true) {
    # Re-read the config each round so a port change applies on the next restart. A bad
    # config waits and retries instead of exiting, so the task never spins.
    $launchArgs = @(node (Join-Path $repo 'dist/cli.js') headroom-args --config $Config)
    if ($LASTEXITCODE -ne 0) {
        Write-Host "could not read launch args from $Config; retrying in 60s"
        Start-Sleep -Seconds 60
        continue
    }
    # The output shaper is switched on by environment variable, set from the config each round.
    # If it cannot be read (a build older than `headroom-env`, say) the proxy still starts, with
    # the shaper off (Headroom's own default), and the warning says so.
    $env:HEADROOM_OUTPUT_SHAPER = '0'
    $launchEnv = @(node (Join-Path $repo 'dist/cli.js') headroom-env --config $Config)
    if ($LASTEXITCODE -ne 0) { $launchEnv = @() }
    $shaperSet = $false
    foreach ($line in $launchEnv) {
        if ($line -notmatch '^(HEADROOM_[A-Z_]+)=(.*)$') { continue }
        Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2]
        if ($Matches[1] -eq 'HEADROOM_OUTPUT_SHAPER') { $shaperSet = $true }
    }
    if (-not $shaperSet) {
        Write-Warning "could not read compression.outputShaper from $Config (rebuild with npm run build?); the output shaper is OFF"
    }
    $port = [int]$launchArgs[[array]::IndexOf($launchArgs, '--port') + 1]
    & (Join-Path $PSScriptRoot 'start-headroom.ps1') -Port $port -Headroom $Headroom
    Write-Host "headroom exited ($LASTEXITCODE); restarting in 3s"
    Start-Sleep -Seconds 3
}

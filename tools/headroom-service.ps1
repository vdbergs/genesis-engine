# Persistent Headroom service: starts the proxy and restarts it whenever it exits.
# The port comes from compression.proxy in genesis.config.yaml (shared config), never a literal.
#   tools/headroom-service.ps1             # run the supervisor loop in the foreground
#   tools/headroom-service.ps1 -Install    # register a scheduled task: starts at boot, restarts on failure
param(
    [switch]$Install,
    [string]$Config
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
if (-not $Config) { $Config = Join-Path $repo 'genesis.config.yaml' }

if ($Install) {
    $self = Join-Path $PSScriptRoot 'headroom-service.ps1'
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$self`" -Config `"$Config`""
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
    Register-ScheduledTask -TaskName 'GenesisHeadroom' -Action $action -Trigger $trigger -Settings $settings -RunLevel Highest -Force | Out-Null
    Start-ScheduledTask -TaskName 'GenesisHeadroom'
    Write-Host 'Registered and started scheduled task GenesisHeadroom (starts at boot, restarts on failure).'
    return
}

$proxyLine = Select-String -Path $Config -Pattern '^\s*proxy:\s*(\S+)' | Select-Object -First 1
if (-not $proxyLine) { throw "compression.proxy not found in $Config" }
$port = ([Uri]$proxyLine.Matches[0].Groups[1].Value).Port

$env:HEADROOM_BEACON = 'off'
while ($true) {
    headroom proxy --port $port --openai-api-url https://opencode.ai/zen --provider-name 'OpenCode Zen'
    Write-Host "headroom exited ($LASTEXITCODE); restarting in 3s"
    Start-Sleep -Seconds 3
}

# Registers the Genesis scheduled tasks (per user, at logon): GenesisRun (the supervisor: genesis run,
# the view, the token-test Headroom), GenesisGateway (the phone gateway, genesis profile) and
# GenesisUsageGuard. Each restarts on failure, runs without a console window and appends its output
# to .state/logs/<task>.log. The list lives in src/tasks/definitions.ts and comes from
# `genesis task-definitions`. GenesisHeadroom (tools/headroom-service.ps1) is not touched.
#   tools/install-genesis-tasks.ps1             # register (or update) the tasks and start them
#   tools/install-genesis-tasks.ps1 -Uninstall  # stop and remove exactly those tasks
# Needs `npm run build` first (uses dist/cli.js).
param(
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cli = Join-Path $repo 'dist/cli.js'
if (-not (Test-Path $cli)) { throw "dist/cli.js not found; run 'npm run build' in $repo first" }

$json = node $cli task-definitions --repo $repo
if ($LASTEXITCODE -ne 0) { throw 'could not read the task definitions from dist/cli.js' }
$tasks = @($json | ConvertFrom-Json)

if ($Uninstall) {
    foreach ($task in $tasks) {
        if (Get-ScheduledTask -TaskName $task.name -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $task.name -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $task.name -Confirm:$false
            Write-Host "Removed scheduled task $($task.name)."
        } else {
            Write-Host "Scheduled task $($task.name) was not registered."
        }
    }
    return
}

New-Item -ItemType Directory -Force -Path (Join-Path $repo '.state/logs') | Out-Null
$user = "$env:USERDOMAIN\$env:USERNAME"
foreach ($task in $tasks) {
    $action = New-ScheduledTaskAction -Execute $task.execute -Argument $task.argument -WorkingDirectory $task.workingFolder
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings = New-ScheduledTaskSettingsSet -RestartCount $task.restartCount -RestartInterval (New-TimeSpan -Minutes $task.restartIntervalMinutes) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    # Runs in the installing user's session (not elevated), so it uses their config and tools.
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $task.name -Description $task.description -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName $task.name
    Write-Host "Registered and started scheduled task $($task.name) (starts at logon, restarts on failure, log $($task.logFile))."
}

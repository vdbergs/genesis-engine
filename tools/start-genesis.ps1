# Starts Genesis Engine. A thin wrapper: tools/genesis-supervisor.ps1 is the one restart path
# (build, genesis check, start, roll back on a failure, restart after a crash, notify the owner).
#
#   tools/start-genesis.ps1 -Issue 105 -Once   # one issue, start to finish, then exit
#   tools/start-genesis.ps1 -Label genesis     # keep running, only issues labelled "genesis"
#   tools/start-genesis.ps1                    # keep running on every open issue
#
# Needs Headroom running (tools/start-headroom.ps1) and Claude Code logged in.
# Every step is logged to .state/supervisor.log.
param(
    [int[]]$Issue,
    [string]$Label,
    [string]$Config,
    [switch]$Once,
    # Kept so older commands still work: the supervisor always builds (it keeps dist.previous to roll back to).
    [switch]$NoBuild
)
$forward = @{}
if ($Issue) { $forward.Issue = $Issue }
if ($Label) { $forward.Label = $Label }
if ($Config) { $forward.Config = $Config }
if ($Once) { $forward.Once = $true }
& (Join-Path $PSScriptRoot 'genesis-supervisor.ps1') @forward
exit $LASTEXITCODE

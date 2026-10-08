# Starts Laya, the local decision model the dispatcher asks about new tickets (tools/laya/).
# Reads local.laya (url, model) from genesis.config.yaml. The first start downloads the model into
# .state/laya/ (see tools/laya/README.md).
#
#   tools/start-laya.ps1                    # the shipped config
#   tools/start-laya.ps1 -Config other.yaml
#
# Needs the Python packages in tools/laya/requirements.txt.
param(
    [string]$Config = (Join-Path $PSScriptRoot '..\genesis.config.yaml')
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $repo

$yaml = Get-Content -LiteralPath $Config -Raw
$localBlock = [regex]::Match($yaml, '(?ms)^local:\s*\r?\n(.*?)(?=^\S|\z)').Groups[1].Value
$layaBlock = [regex]::Match($localBlock, '(?ms)^  laya:[^\r\n]*\r?\n((?:^    [^\r\n]*\r?\n?)*)').Groups[1].Value

function Read-LayaField([string]$name) {
    $match = [regex]::Match($layaBlock, "(?m)^\s+${name}:\s*([^\s#]+)")
    if (-not $match.Success) { throw "local.laya.$name is missing from $Config" }
    return $match.Groups[1].Value
}

$url = Read-LayaField 'url'
$model = Read-LayaField 'model'
$port = ([uri]$url).Port
$cacheDir = Join-Path $repo '.state\laya'
New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null

python (Join-Path $repo 'tools\laya\server.py') --model $model --port $port --cache-dir $cacheDir

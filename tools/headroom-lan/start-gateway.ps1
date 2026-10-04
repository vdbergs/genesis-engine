# Starts the read-only LAN gateway for the Headroom dashboard.
# Headroom itself must be running (headroom wrap claude, or headroom proxy).
$python = Join-Path $env:APPDATA "uv\tools\headroom-ai\Scripts\python.exe"
& $python (Join-Path $PSScriptRoot "gateway.py") @args

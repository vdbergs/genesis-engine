# Runs cubefarm (the Phase 1 seed factory) and restarts it if it exits.
# Its Claude agents reach Headroom through .claude/settings.json in the repo;
# ANTHROPIC_BASE_URL here covers cubefarm's own CEO and doctor calls.
# Stop it with Ctrl+C twice (once for cubefarm, once for this loop).
$env:ANTHROPIC_BASE_URL = 'http://127.0.0.1:8787'
while ($true) {
    npx --yes cubefarm @args
    Write-Host "$(Get-Date -Format HH:mm:ss)  cubefarm exited (code $LASTEXITCODE); restarting in 10s. Ctrl+C to stop."
    Start-Sleep -Seconds 10
}

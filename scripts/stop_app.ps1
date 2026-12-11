# Stops the dashboard server. Scheduled emails keep working through the Windows background task;
# add -DisableScheduler to pause that too (re-enable by running start_app.ps1 or Enable-ScheduledTask).
param(
    [int]$Port = 8050,
    [switch]$DisableScheduler
)
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($conns) {
    $conns | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
        $p = Get-Process -Id $_ -ErrorAction SilentlyContinue
        if ($p -and $p.ProcessName -match "^(py|pyw|python|pythonw)$") {
            Stop-Process -Id $_ -Force
            Write-Host "  Stopped the dashboard server (PID $_)." -ForegroundColor Green
        } elseif ($p) {
            Write-Host "  Port $Port belongs to $($p.ProcessName) (PID $_), not the dashboard - left alone." -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "  The dashboard server is not running." -ForegroundColor Yellow
}
if ($DisableScheduler) {
    Disable-ScheduledTask -TaskName "VFEX InfraCo Scheduler" -ErrorAction SilentlyContinue | Out-Null
    Write-Host "  Background scheduler paused: no automatic syncs or emails until you start the app again." -ForegroundColor Yellow
} else {
    Write-Host "  Scheduled syncs and emails continue in the background." -ForegroundColor Gray
}

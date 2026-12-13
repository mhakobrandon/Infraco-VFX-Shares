# One-click start for the InfraCo VFEX Share Price system.
# Run by "Start InfraCo Dashboard.cmd" (double-click it) or:
#   powershell -ExecutionPolicy Bypass -File scripts\start_app.ps1
#
# 1. Checks Python and the two packages (installs them if missing)
# 2. Creates config.ini from config.example.ini on first run
# 3. Makes sure the background scheduler task is installed (sync + scheduled email)
# 4. Starts the dashboard server hidden, if it is not already running
# 5. Opens the dashboard in your browser
param(
    [int]$Port = 8050,
    [switch]$NoBrowser
)
$ErrorActionPreference = "Stop"
$project = Split-Path -Parent $PSScriptRoot
Set-Location $project
$url = "http://127.0.0.1:$Port"
New-Item -ItemType Directory -Force (Join-Path $project "logs") | Out-Null

function Write-Step($text) { Write-Host "  > $text" -ForegroundColor Cyan }
function Write-Ok($text)   { Write-Host "    OK  $text" -ForegroundColor Green }
function Stop-WithError($text) {
    Write-Host "`n  ERROR: $text`n" -ForegroundColor Red
    exit 1
}
function Test-Server {
    try { return (Invoke-RestMethod "$url/api/health" -TimeoutSec 2).ok } catch { return $false }
}

Write-Host "`n  InfraCo VFEX Share Price System`n" -ForegroundColor White

# 1. Python ------------------------------------------------------------------------------
Write-Step "Checking Python"
$py = (Get-Command py -ErrorAction SilentlyContinue).Source
if (-not $py) { $py = (Get-Command python -ErrorAction SilentlyContinue).Source }
if (-not $py) { Stop-WithError "Python is not installed. Install it from https://www.python.org/downloads/ and run this again." }
& $py -c "import openpyxl, matplotlib" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Step "Installing required packages (first run only)"
    & $py -m pip install --quiet -r (Join-Path $project "requirements.txt")
    if ($LASTEXITCODE -ne 0) { Stop-WithError "Could not install packages. Run: py -m pip install -r requirements.txt" }
}
Write-Ok "Python and packages ready"

# 2. Config ------------------------------------------------------------------------------
if (-not (Test-Path (Join-Path $project "config.ini"))) {
    Copy-Item (Join-Path $project "config.example.ini") (Join-Path $project "config.ini")
    Write-Ok "Created config.ini from the example - set recipients and sender in the dashboard"
}

# 3. Background scheduler ----------------------------------------------------------------
Write-Step "Checking the background scheduler"
$task = Get-ScheduledTask -TaskName "VFEX InfraCo Scheduler" -ErrorAction SilentlyContinue
if ($task) {
    if ($task.State -eq "Disabled") { Enable-ScheduledTask -TaskName "VFEX InfraCo Scheduler" | Out-Null }
    Write-Ok "Background scheduler active (checks every 5 minutes)"
} else {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "register_task.ps1") | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Host "    !   Could not install the scheduler task; the dashboard still schedules while it is open." -ForegroundColor Yellow }
    else { Write-Ok "Background scheduler installed" }
}

# 4. Dashboard server --------------------------------------------------------------------
Write-Step "Starting the dashboard server"
# A server started before the Python code last changed is still running the old code: restart it.
if (Test-Server) {
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    $proc = if ($listener) { Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue }
    $newest = Get-ChildItem $project, (Join-Path $project "vfex") -Filter *.py | Sort-Object LastWriteTime | Select-Object -Last 1
    if ($proc -and $proc.ProcessName -match "^(py|pyw|python|pythonw)$" -and $newest.LastWriteTime -gt $proc.StartTime) {
        Write-Host "    ..  Code changed since the server started ($($newest.Name)) - restarting it" -ForegroundColor Yellow
        Stop-Process -Id $proc.Id -Force
        Start-Sleep -Seconds 1
    }
}
if (Test-Server) {
    Write-Ok "Already running at $url"
} else {
    $owner = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($owner) { Stop-WithError "Port $Port is used by another program (PID $($owner.OwningProcess)). Close it or run with -Port 8060." }
    # pyw/pythonw = no console: the server is fully detached and survives this window closing.
    # Its log goes to logs\vfex_automation.log.
    $pyw = (Get-Command pyw -ErrorAction SilentlyContinue).Source
    if (-not $pyw) { $pyw = (Get-Command pythonw -ErrorAction SilentlyContinue).Source }
    if (-not $pyw) { $pyw = $py }
    Start-Process -FilePath $pyw -ArgumentList "`"$project\web_server.py`"", "--port", $Port `
        -WorkingDirectory $project -WindowStyle Hidden
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Server)) {
        if ((Get-Date) -gt $deadline) { Stop-WithError "The server did not start. See logs\vfex_automation.log" }
        Start-Sleep -Milliseconds 500
    }
    Write-Ok "Running at $url (hidden; it keeps running after this window closes)"
}

# 5. Status + browser --------------------------------------------------------------------
try {
    $s = Invoke-RestMethod "$url/api/scheduler" -TimeoutSec 10
    $tz = [System.TimeZoneInfo]::FindSystemTimeZoneById("South Africa Standard Time")   # = CAT, UTC+2
    if ($s.nextSend) {
        $next = [System.TimeZoneInfo]::ConvertTime([DateTimeOffset]::Parse($s.nextSend), $tz)
        Write-Ok ("Next scheduled email: " + $next.ToString("ddd dd MMM yyyy, HH:mm") + " (Harare)")
    } else { Write-Host "    !   No email scheduled (dispatch paused or no send times)" -ForegroundColor Yellow }
    if ($s.passwordSavedFor -or $s.passwordInEnv) { Write-Ok "Email login saved" }
    else { Write-Host "    !   No email password saved - open Email & Preview and click 'Save for scheduled emails'" -ForegroundColor Yellow }
} catch { }

if (-not $NoBrowser) { Start-Process $url }
Write-Host "`n  Dashboard: $url      To stop it: double-click 'Stop InfraCo Dashboard.cmd'`n" -ForegroundColor White

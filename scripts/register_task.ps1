# Registers the background scheduler: a Windows task that runs scheduler_tick.py every 5 minutes.
# Each tick reads the send times, time zone, days and auto-sync interval saved in the web dashboard,
# so changing the schedule there takes effect within 5 minutes - this never needs re-running.
# Runs hidden (pyw), only while you are signed in, and catches up a send time missed during sleep.
#
#   powershell -ExecutionPolicy Bypass -File scripts\register_task.ps1
#   Unregister-ScheduledTask -TaskName "VFEX InfraCo Scheduler" -Confirm:$false     # to remove
param(
    [string]$TaskName = "VFEX InfraCo Scheduler",
    [int]$EveryMinutes = 5
)
$ErrorActionPreference = "Stop"

$project = Split-Path -Parent $PSScriptRoot
$pyw = (Get-Command pyw -ErrorAction SilentlyContinue).Source
if (-not $pyw) { $pyw = (Get-Command pythonw -ErrorAction Stop).Source }

# The old fixed-time task is replaced by this one.
Get-ScheduledTask -TaskName "VFEX InfraCo Daily" -ErrorAction SilentlyContinue |
    Unregister-ScheduledTask -Confirm:$false

$action = New-ScheduledTaskAction -Execute $pyw -Argument "`"$project\scheduler_tick.py`"" -WorkingDirectory $project
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($trigger, $logon) -Settings $settings `
    -Description "InfraCo VFEX: every $EveryMinutes min, sync prices / send the email when the web dashboard's schedule says so." `
    -Force | Out-Null
Write-Host "Registered '$TaskName': checks every $EveryMinutes minutes using $pyw"

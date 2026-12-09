# Checks relaunch, duplicate launch, quit and crash recovery of an installed, set-up Hey Hey.
# Run on the Windows machine, over SSH or locally, while the same user is signed in at the desktop.
# It kills Hey Hey, and asks the person at the desktop to quit it. Workspace data is not touched.
$ErrorActionPreference = 'Stop'

$install = "$env:LOCALAPPDATA\Programs\Hey Hey"
$profileDir = "$env:LOCALAPPDATA\HeyHey"
$script:failed = 0

function Get-AppProcesses {
  @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$install\*" })
}

function Get-MainProcesses {
  @(Get-AppProcesses | Where-Object { $_.Name -eq 'Hey Hey.exe' -and $_.CommandLine -notmatch '--type=|[\\/]workers[\\/]' })
}

# An SSH logon has no desktop, so anything touching a window runs as a task in the signed-in session.
function Invoke-Desktop([string] $Execute, [string] $Arguments) {
  $action = New-ScheduledTaskAction -Execute $Execute -Argument $Arguments
  $principal = New-ScheduledTaskPrincipal -UserId (whoami) -LogonType Interactive
  Register-ScheduledTask -TaskName heyhey-verify -Action $action -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName heyhey-verify
  Start-Sleep 5
  Unregister-ScheduledTask -TaskName heyhey-verify -Confirm:$false
}

function Start-App {
  Invoke-Desktop 'explorer.exe' "`"$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Hey Hey.lnk`""
}

function Wait-Until([scriptblock] $Condition, [int] $Seconds) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) {
    if (& $Condition) { return $true }
    Start-Sleep 3
  }
  return $false
}

# The outcome of the newest startup attempt begun after $Since: 'success', another result, or $null.
function Get-StartupOutcome([datetime] $Since) {
  $file = Get-ChildItem "$profileDir\diagnostics\startup-*.jsonl" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $Since } | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not $file) { return $null }
  $events = @(Get-Content $file.FullName | ForEach-Object { $_ | ConvertFrom-Json })
  $finished = $events | Where-Object { $_.event -eq 'attempt.finished' } | Select-Object -Last 1
  if ($finished) { return $finished.outcome }
  $failure = $events | Where-Object { $_.event -eq 'local.application.failure' } | Select-Object -Last 1
  if ($failure) { return "$($failure.action): $($failure.error.code)" }
  return $null
}

function Wait-Startup([datetime] $Since) {
  Wait-Until { $null -ne (Get-StartupOutcome $Since) } 420 | Out-Null
  return Get-StartupOutcome $Since
}

function Assert-Check([string] $Name, [bool] $Passed, [string] $Detail = '') {
  if (-not $Passed) { $script:failed++ }
  "$(if ($Passed) { 'PASS' } else { 'FAIL' }) $Name $Detail"
}

# Closing the window leaves the app running by design, and Windows gives a script no dependable way
# to pick File > Exit, so the person at the desktop does it.
function Close-App {
  Start-App
  Write-Host 'ACTION: in the Hey Hey window, choose File > Exit (waiting up to 5 minutes).'
  return Wait-Until { (Get-AppProcesses).Count -eq 0 } 300
}

"os=$([Environment]::OSVersion.Version) build=$((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion)"
"app=$((Get-Item "$install\Hey Hey.exe").VersionInfo.FileVersion) signature=$((Get-AuthenticodeSignature "$install\Hey Hey.exe").Status)"

if ((Get-AppProcesses).Count -gt 0) {
  Assert-Check 'quit from the running app leaves no processes' (Close-App) "remaining=$((Get-AppProcesses).Count)"
}

$since = Get-Date
Start-App
$outcome = Wait-Startup $since
Assert-Check 'relaunch reaches the workspace' ($outcome -eq 'success') "outcome=$outcome"

Start-Sleep 20
$newPairing = Get-Content "$profileDir\logs\bridge.log" | Where-Object { $_ -match 'enrollment_required' } |
  ForEach-Object { ($_ | ConvertFrom-Json).timestamp } | Where-Object { [datetime] $_ -ge $since }
Assert-Check 'relaunch keeps the computer paired' (-not $newPairing)

$main = @(Get-MainProcesses)
Start-App
Start-Sleep 15
$after = @(Get-MainProcesses)
Assert-Check 'a second launch does not start a second app' ($main.Count -eq 1 -and $after.Count -eq 1 -and $after[0].ProcessId -eq $main[0].ProcessId) "before=$($main.Count) after=$($after.Count)"

Assert-Check 'quit leaves no processes' (Close-App) "remaining=$((Get-AppProcesses).Count)"
Assert-Check 'quit releases the lifecycle lock' (-not (Test-Path "$profileDir\lifecycle.lock"))

$since = Get-Date
Start-App
$outcome = Wait-Startup $since
Assert-Check 'start before the crash test' ($outcome -eq 'success') "outcome=$outcome"

Stop-Process -Id (Get-MainProcesses)[0].ProcessId -Force
$contained = Wait-Until { (Get-AppProcesses).Count -eq 0 } 60
$left = (Get-AppProcesses | ForEach-Object { $_.Name } | Sort-Object | Get-Unique) -join ','
Assert-Check 'a crash takes the child processes down' $contained "remaining=$left"

$since = Get-Date
Start-App
$outcome = Wait-Startup $since
Assert-Check 'restart after a crash reaches the workspace unaided' ($outcome -eq 'success') "outcome=$outcome"

"failed=$script:failed"
exit [int] ($script:failed -gt 0)

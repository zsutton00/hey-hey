# Stops a bundled Valkey server with its SHUTDOWN command and waits for it to exit.
# A server that has already exited counts as stopped.
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [Parameter(Mandatory)][string]$Runtime,
  [Parameter(Mandatory)][int]$Port,
  [int]$TimeoutSeconds = 10
)

$ErrorActionPreference = 'Stop'
$serverPath = Join-Path $Runtime 'valkey\bin\valkey-server.exe'
$cliPath = Join-Path $Runtime 'valkey\bin\valkey-cli.exe'

# Take the handle before shutdown so the exit cannot be missed. Only a process
# running the bundled server counts, in case the PID was reused after an exit.
$server = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
if ($server -and $server.Path -ne (Resolve-Path $serverPath).Path) {
  $server = $null
}

if (-not $server) {
  Write-Host "Valkey server $ProcessId had already exited"
  exit 0
}

$null = $server.Handle
& $cliPath -p $Port SHUTDOWN NOSAVE

if (-not $server.WaitForExit($TimeoutSeconds * 1000)) {
  throw "Valkey server $ProcessId did not exit within $TimeoutSeconds seconds of SHUTDOWN NOSAVE"
}

Write-Host "Valkey server $ProcessId exited after SHUTDOWN NOSAVE"
exit 0

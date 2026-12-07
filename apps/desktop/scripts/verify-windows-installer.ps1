param(
  [Parameter(Mandatory)][string] $ArtifactDirectory,
  [switch] $InstallerOnly
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

$artifact = (Resolve-Path -LiteralPath $ArtifactDirectory).Path
$build = Get-Content -Raw -LiteralPath (Join-Path $artifact 'build.json') | ConvertFrom-Json
$installer = Join-Path $artifact $build.installer
$program = Join-Path $env:LOCALAPPDATA 'Programs\Hey Hey'
$profile = Join-Path $env:LOCALAPPDATA 'HeyHey'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Hey Hey.lnk'
$uninstaller = Join-Path $program 'Uninstall Hey Hey.exe'
$manifest = Join-Path $program 'resources\runtime\runtime-manifest.json'
$installedManifest = Join-Path $artifact 'runtime-manifest.json'

function Assert-Digest($Path, $Digest) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Digest) {
    throw "SHA-256 mismatch for $Path"
  }
}

function Invoke-Setup($Path, [string[]] $Arguments = @('/S'), [int] $ExitCode = 0) {
  $process = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru -Wait
  if ($process.ExitCode -ne $ExitCode) {
    throw "$Path $Arguments returned exit code $($process.ExitCode), expected $ExitCode"
  }
}

function Get-InstalledProcesses {
  @(Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$program\", 'OrdinalIgnoreCase') })
}

# The update installer reopens the app. Wait for that relaunch, then end it (its job ends its
# services) so the rest of the verification works on files no process holds.
function Stop-Relaunched {
  $deadline = (Get-Date).AddSeconds(60)
  while (!(Get-InstalledProcesses | Where-Object Name -eq 'Hey Hey')) {
    if ((Get-Date) -gt $deadline) {
      throw 'The update installer did not reopen Hey Hey.'
    }
    Start-Sleep -Milliseconds 500
  }
  Get-InstalledProcesses | Where-Object Name -eq 'Hey Hey' | Stop-Process -Force
  $deadline = (Get-Date).AddSeconds(60)
  while (Get-InstalledProcesses) {
    if ((Get-Date) -gt $deadline) {
      throw 'Processes from the installed app kept running after it ended.'
    }
    Start-Sleep -Milliseconds 500
  }
}

$signatures = [System.Collections.Generic.List[object]]::new()

# Verification trusts the machine's root store and never a pinned certificate: Artifact Signing
# issues a new short-lived certificate for every signing run.
# One SignTool process per file took over an hour for a release install, so files are verified in
# batches that stay under the Windows command-line limit.
function Verify-SignTool([string[]] $Paths) {
  $batch = [System.Collections.Generic.List[string]]::new()
  $length = 0
  foreach ($path in $Paths) {
    if ($batch.Count -gt 0 -and $length + $path.Length -gt 24000) {
      & $env:HEYHEY_WINDOWS_SIGNTOOL verify /pa /all /tw $batch.ToArray()
      $batch.Clear()
      $length = 0
    }
    $batch.Add($path)
    $length += $path.Length + 3
  }
  if ($batch.Count -gt 0) {
    & $env:HEYHEY_WINDOWS_SIGNTOOL verify /pa /all /tw $batch.ToArray()
  }
}

function Record-Authenticode($Path, $Name) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid') {
    throw "Authenticode status $($signature.Status) for ${Name}: $($signature.StatusMessage)"
  }
  $signatures.Add([ordered]@{
    file = $Name
    sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    publisher = $signature.SignerCertificate.Subject
    issuer = $signature.SignerCertificate.Issuer
    certificateThumbprint = $signature.SignerCertificate.Thumbprint
    timestampAuthority = $signature.TimeStamperCertificate.Subject
  })
}

function Save-Signatures {
  ConvertTo-Json -Depth 3 ([ordered]@{ publisher = $signatures[0].publisher; files = $signatures }) |
    Set-Content -LiteralPath (Join-Path $artifact 'signatures.json')
}

Start-Transcript -LiteralPath (Join-Path $artifact 'authenticode-verification.txt')
try {
  Assert-Digest $installer $build.sha256
  Verify-SignTool @($installer)
  Record-Authenticode $installer $build.installer
  if ($InstallerOnly) {
    Save-Signatures
    return
  }

  foreach ($path in $program, $profile, $shortcut) {
    if (Test-Path -LiteralPath $path) {
      throw "Installer verification requires a clean test account. Existing path: $path"
    }
  }
  Invoke-Setup $installer

  $launcher = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
  $shell = Join-Path $program 'Hey Hey.exe'
  if ($launcher.TargetPath -ne $shell -or !(Test-Path -LiteralPath $shell)) {
    throw 'Start menu shortcut does not target the installed Hey Hey shell.'
  }
  $app = Get-Content -Raw (Join-Path $program 'resources\app\package.json') | ConvertFrom-Json
  if ($app.version -ne $build.version -or $build.platform -ne 'win32-x64') {
    throw 'Installed shell and release metadata do not agree.'
  }
  Assert-Digest $manifest (Get-FileHash -LiteralPath $installedManifest -Algorithm SHA256).Hash
  & node (Join-Path $PSScriptRoot '../../../scripts/desktop-runtime/manifest.mjs') verify (Split-Path $manifest) $build.version
  $installed = @(Get-ChildItem -LiteralPath $program -File -Recurse |
    Where-Object Extension -in '.exe', '.dll', '.node' |
    ForEach-Object FullName)
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Verify-SignTool $installed
  Write-Output "SignTool verified $($installed.Count) installed files in $([int]$timer.Elapsed.TotalSeconds) s."
  $timer.Restart()
  foreach ($path in $installed) {
    Record-Authenticode $path $path.Substring($program.Length + 1)
  }
  Write-Output "Read $($installed.Count) installed signatures in $([int]$timer.Elapsed.TotalSeconds) s."
  $publisher = $signatures[0].publisher
  $foreign = @($signatures | Where-Object { $_.publisher -ne $publisher })
  if ($foreign.Count -gt 0) {
    throw "$($foreign.Count) installed files are not signed by the installer's publisher ($publisher), first: $($foreign[0].file)"
  }
  Save-Signatures

  # Nonempty data exercises update and uninstall preservation without an interactive workspace.
  New-Item -ItemType Directory -Path $profile | Out-Null
  $sample = Join-Path $profile 'retention-check.txt'
  Set-Content -LiteralPath $sample -Value 'workspace data'
  $sampleDigest = (Get-FileHash -LiteralPath $sample).Hash

  # Update mode runs only silently, as the app starts it, and replaces the whole install.
  Invoke-Setup $installer @('/UPDATE') 2
  $stale = Join-Path $program 'stale-from-previous-release.txt'
  Set-Content -LiteralPath $stale -Value 'previous release'

  # A directory in the shortcut's place makes registration fail after the folders are swapped.
  $uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\HeyHey'
  Set-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value '0.0.0'
  Remove-Item -LiteralPath $shortcut
  New-Item -ItemType Directory -Path $shortcut | Out-Null
  Invoke-Setup $installer @('/S', '/UPDATE') 1
  Stop-Relaunched
  if (!(Test-Path -LiteralPath $stale)) {
    throw 'The failed update did not restore the previous install.'
  }
  if ((Get-ItemPropertyValue -Path $uninstallKey -Name DisplayVersion) -ne '0.0.0') {
    throw 'The failed update did not restore the previous version registration.'
  }
  Remove-Item -LiteralPath $shortcut

  Invoke-Setup $installer @('/S', '/UPDATE')
  Stop-Relaunched
  if (Test-Path -LiteralPath $stale) {
    throw 'The update left files from the previous install.'
  }
  foreach ($leftover in 'HH-next', 'HH-prev') {
    if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "Programs\$leftover")) {
      throw "The update left its $leftover folder behind."
    }
  }
  & node (Join-Path $PSScriptRoot '../../../scripts/desktop-runtime/manifest.mjs') verify (Split-Path $manifest) $build.version
  Assert-Digest $sample $sampleDigest

  Invoke-Setup $uninstaller
  if ((Test-Path -LiteralPath $program) -or (Test-Path -LiteralPath $shortcut)) {
    throw 'Uninstall left installed app files or a Start menu shortcut.'
  }
  Assert-Digest $sample $sampleDigest
  # The relaunched app may have started creating its workspace in the same folder.
  Remove-Item -LiteralPath $profile -Recurse -Force
  Write-Output "Verified installed release $($build.version), SHA-256 $($build.sha256), and default data retention."
} finally {
  Stop-Transcript
}

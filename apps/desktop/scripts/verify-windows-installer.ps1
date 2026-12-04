param([Parameter(Mandatory)][string] $ArtifactDirectory)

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

function Invoke-Setup($Path) {
  $process = Start-Process -FilePath $Path -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) {
    throw "$Path returned exit code $($process.ExitCode)"
  }
}

function Verify-Authenticode($Path) {
  & $env:HEYHEY_WINDOWS_SIGNTOOL verify /pa /all /v /tw $Path
}

foreach ($path in $program, $profile, $shortcut) {
  if (Test-Path -LiteralPath $path) {
    throw "Installer verification requires a clean test account. Existing path: $path"
  }
}

Start-Transcript -LiteralPath (Join-Path $artifact 'authenticode-verification.txt')
try {
  Assert-Digest $installer $build.sha256
  Verify-Authenticode $installer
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
  Get-ChildItem -LiteralPath $program -File -Recurse |
    Where-Object Extension -in '.exe', '.dll', '.node' |
    ForEach-Object { Verify-Authenticode $_.FullName }

  # Nonempty data exercises uninstall preservation without requiring an interactive workspace.
  New-Item -ItemType Directory -Path $profile | Out-Null
  $sample = Join-Path $profile 'retention-check.txt'
  Set-Content -LiteralPath $sample -Value 'workspace data'
  $sampleDigest = (Get-FileHash -LiteralPath $sample).Hash
  Invoke-Setup $uninstaller
  if ((Test-Path -LiteralPath $program) -or (Test-Path -LiteralPath $shortcut)) {
    throw 'Uninstall left installed app files or a Start menu shortcut.'
  }
  Assert-Digest $sample $sampleDigest
  Remove-Item -LiteralPath $sample
  Remove-Item -LiteralPath $profile
  Write-Output "Verified installed release $($build.version), SHA-256 $($build.sha256), and default data retention."
} finally {
  Stop-Transcript
}

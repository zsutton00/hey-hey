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

$signatures = [System.Collections.Generic.List[object]]::new()

# Verification trusts the machine's root store and never a pinned certificate: Artifact Signing
# issues a new short-lived certificate for every signing run.
function Verify-Authenticode($Path, $Name) {
  & $env:HEYHEY_WINDOWS_SIGNTOOL verify /pa /all /v /tw $Path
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

foreach ($path in $program, $profile, $shortcut) {
  if (Test-Path -LiteralPath $path) {
    throw "Installer verification requires a clean test account. Existing path: $path"
  }
}

Start-Transcript -LiteralPath (Join-Path $artifact 'authenticode-verification.txt')
try {
  Assert-Digest $installer $build.sha256
  Verify-Authenticode $installer $build.installer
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
    ForEach-Object { Verify-Authenticode $_.FullName $_.FullName.Substring($program.Length + 1) }
  $publisher = $signatures[0].publisher
  $foreign = @($signatures | Where-Object { $_.publisher -ne $publisher })
  if ($foreign.Count -gt 0) {
    throw "$($foreign.Count) installed files are not signed by the installer's publisher ($publisher), first: $($foreign[0].file)"
  }
  ConvertTo-Json -Depth 3 ([ordered]@{ publisher = $publisher; files = $signatures }) |
    Set-Content -LiteralPath (Join-Path $artifact 'signatures.json')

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

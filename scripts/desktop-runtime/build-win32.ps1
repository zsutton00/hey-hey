<#
.SYNOPSIS
Builds the relocatable win32-x64 desktop runtime.

.DESCRIPTION
Run in PowerShell 7 on Windows 10/11 x64 with Visual Studio 2022 C++ build
tools, Python 3 with the pinned meson and ninja, Strawberry Perl, win_flex and
win_bison, MSYS2, rustup and Node 24 or later. See README.md.

Every download is checked against its pinned SHA-256 before use. The output
directory must be new; it is published by one rename after the manifest is
written.
#>
param(
  [Parameter(Mandatory = $true)][string]$Output
)

$ErrorActionPreference = 'Stop'
# The download progress bar slows Invoke-WebRequest badly and hides nothing useful.
$ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $true
Set-StrictMode -Version 3

if (-not $IsWindows -or [Environment]::Is64BitOperatingSystem -ne $true -or
    $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  throw 'Usage on Windows x64: pwsh build-win32.ps1 OUTPUT_DIRECTORY'
}

$here = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $here '../..')).Path
$Output = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $Output) {
  throw "Runtime output already exists: $Output"
}

$cache = if ($env:HEYHEY_RUNTIME_CACHE) { $env:HEYHEY_RUNTIME_CACHE } else {
  Join-Path ([IO.Path]::GetTempPath()) 'heyhey-desktop-downloads'
}
New-Item -ItemType Directory -Force $cache | Out-Null
$cache = (Resolve-Path $cache).Path
$parent = Split-Path -Parent $Output
New-Item -ItemType Directory -Force $parent | Out-Null
$work = Join-Path $parent (".heyhey-runtime." + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $work | Out-Null
$stage = Join-Path $work 'stage'
$jobs = if ($env:HEYHEY_RUNTIME_JOBS) { $env:HEYHEY_RUNTIME_JOBS } else { $env:NUMBER_OF_PROCESSORS }
$msysRoot = if ($env:HEYHEY_MSYS2_ROOT) { $env:HEYHEY_MSYS2_ROOT } else { 'C:\msys64' }
$msysRuntimeVersion = '3.6.12-1'

function Fetch([string]$Name, [string]$Sha256, [string]$Url) {
  $cached = Join-Path $cache $Name
  if (-not (Test-Path -LiteralPath $cached)) {
    $download = Join-Path $work $Name
    Write-Host "Downloading $Name from $Url"
    Invoke-WebRequest -Uri $Url -OutFile $download -MaximumRetryCount 2 -TimeoutSec 300 -OperationTimeoutSeconds 120
    Assert-Sha256 $download $Sha256
    Move-Item -Force $download $cached
  }
  Assert-Sha256 $cached $Sha256
  return $cached
}

function Assert-Sha256([string]$Path, [string]$Expected) {
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
  if ($actual -ne $Expected) {
    throw "CHECKSUM_MISMATCH: $Path has $actual, expected $Expected"
  }
}

function Import-VsDevShell {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  $vs = & $vswhere -latest -products * -version '[17.0,18.0)' `
    -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (-not $vs) {
    throw 'Visual Studio 2022 C++ x64 build tools are required'
  }
  # Import the x64 compiler environment into this PowerShell session.
  $vars = & cmd.exe /d /s /c "`"$vs\Common7\Tools\VsDevCmd.bat`" -arch=amd64 -host_arch=amd64 -no_logo && set"
  foreach ($line in $vars) {
    if ($line -match '^([^=]+)=(.*)$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2])
    }
  }
}

function Invoke-Msys([string]$Script) {
  $env:MSYSTEM = 'MSYS'
  $env:CHERE_INVOKING = '1'
  & (Join-Path $msysRoot 'usr\bin\bash.exe') -lc $Script
}

# Every dependency of a staged executable or DLL must be staged beside it, or
# be part of Windows itself. The Visual C++ runtime and MSYS2 runtime are not
# part of Windows, so they must be bundled.
function Assert-Dependencies([string]$Root) {
  $system = Join-Path $env:windir 'System32'
  Get-ChildItem -Recurse -File $Root -Include *.exe, *.dll | ForEach-Object {
    $file = $_
    $searchDirectories = @($file.DirectoryName)
    if ($file.FullName -like (Join-Path $Root 'postgres\lib\*')) {
      # Server modules are loaded by postgres.exe, so its folder is searched.
      $searchDirectories += Join-Path $Root 'postgres\bin'
    }
    $dependents = & dumpbin /nologo /dependents $file.FullName |
      Where-Object { $_ -match '^\s+(\S+\.dll)\s*$' } | ForEach-Object { $Matches[1] }
    foreach ($dll in $dependents) {
      $bundled = $searchDirectories | Where-Object { Test-Path -LiteralPath (Join-Path $_ $dll) }
      if ($bundled) {
        continue
      }
      $windowsComponent = $dll -like 'api-ms-win-*' -or $dll -like 'ext-ms-*' -or
        ((Test-Path -LiteralPath (Join-Path $system $dll)) -and
          $dll -notmatch '^(vcruntime|msvcp|concrt|vccorlib|msys-|cyg)')
      if (-not $windowsComponent) {
        throw "UNBUNDLED_DLL: $($file.FullName) loads $dll"
      }
    }
  }
}

try {
  # gzip, not bzip2: the tar built into Windows can hang on a .bz2 archive.
  $postgresArchive = Fetch 'postgres.tar.gz' 'e4b43025f32ea3d271be64365d284c8462cffd41d80db0c3df6fc62417a2d9dc' `
    'https://ftp.postgresql.org/pub/source/v17.10/postgresql-17.10.tar.gz'
  $vectorArchive = Fetch 'vector.tar.gz' 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85' `
    'https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7'
  $valkeyArchive = Fetch 'valkey.tar.gz' '7e406094842e34a386edf0253db779af598d1c5205fceda87c758856d202b121' `
    'https://codeload.github.com/valkey-io/valkey/tar.gz/refs/tags/7.2.16'
  $ortWheel = Fetch 'ort-win_amd64.whl' '317608967b03807ed4661113b08293fac02a1db6496a6863a07d9f19232936ad' `
    'https://files.pythonhosted.org/packages/37/de/6cab7e39917cc87728d2f00abe97c81fe86b29f9e1f758627864c28f0c21/onnxruntime-1.31.0-cp311-cp311-win_amd64.whl'
  $msysRuntime = Fetch "msys2-runtime-$msysRuntimeVersion.pkg.tar.zst" 'c0dbaa624e29be6d08cf5c65609dca6c749431109e4572bf446a3ca9b4c4fd7c' `
    "https://repo.msys2.org/msys/x86_64/msys2-runtime-$msysRuntimeVersion-x86_64.pkg.tar.zst"

  Write-Host 'Extracting sources'
  foreach ($archive in $postgresArchive, $vectorArchive, $valkeyArchive) {
    Write-Host "  $(Split-Path -Leaf $archive)"
    & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $archive -C $work
  }
  foreach ($directory in 'postgres\bin', 'postgres\lib', 'valkey\bin', 'graph-search\bin', 'licenses') {
    New-Item -ItemType Directory -Force (Join-Path $stage $directory) | Out-Null
  }

  # --- Valkey 7.2.16 on the pinned MSYS2 POSIX layer ------------------------
  # The pinned runtime is installed before building so the shipped DLL is the
  # one the executables were built and tested against.
  Write-Host 'Building Valkey with MSYS2'
  $msysPackage = ($msysRuntime -replace '\\', '/')
  $valkeySource = (Join-Path $work 'valkey-7.2.16') -replace '\\', '/'
  # Tools first: installing them can upgrade the runtime, which would undo the pin.
  Invoke-Msys 'pacman -S --needed --noconfirm gcc make pkgconf'
  # Processes left running on a replaced runtime (pacman's gpg-agent, for one)
  # share memory with new ones and make fork fail. Stop them around each swap.
  $stopMsys = { Get-Process | Where-Object { $_.Path -like "$msysRoot\*" } | Stop-Process -Force }
  & $stopMsys
  Invoke-Msys "pacman -U --needed --noconfirm `"`$(cygpath -u '$msysPackage')`""
  & $stopMsys
  Invoke-Msys 'gcc --version | head -1 && make --version | head -1'
  $runtimeDll = Join-Path $msysRoot 'usr\bin\msys-2.0.dll'
  $runtimeCheck = Join-Path $work 'msys2-runtime'
  New-Item -ItemType Directory $runtimeCheck | Out-Null
  Invoke-Msys "tar --zstd -xf `"`$(cygpath -u '$msysPackage')`" -C `"`$(cygpath -u '$($runtimeCheck -replace '\\', '/')')`" usr/bin/msys-2.0.dll usr/share/doc/Cygwin"
  $pinnedDll = Join-Path $runtimeCheck 'usr\bin\msys-2.0.dll'
  if ((Get-FileHash $pinnedDll).Hash -ne (Get-FileHash $runtimeDll).Hash) {
    throw "MSYS2 runtime $msysRuntimeVersion did not install; restart MSYS2 and retry"
  }
  # Cygwin's default select() limit is 64 descriptors; Valkey sizes its event
  # loop from maxclients, so raise it. _GNU_SOURCE exposes dladdr for crash logs.
  # No link-time optimisation: with it the server crashes creating its default user.
  # Newer GCC reports char-subscripts in bundled hiredis, which builds with -Werror.
  Invoke-Msys "make -C `"`$(cygpath -u '$valkeySource')`" -j $jobs MALLOC=libc BUILD_TLS=no USE_SYSTEMD=no OPTIMIZATION='-O3 -fno-omit-frame-pointer' CFLAGS='-D_GNU_SOURCE -DFD_SETSIZE=16384 -Wno-char-subscripts' all"
  Copy-Item (Join-Path $work 'valkey-7.2.16\src\valkey-server.exe') (Join-Path $stage 'valkey\bin')
  Copy-Item (Join-Path $work 'valkey-7.2.16\src\valkey-cli.exe') (Join-Path $stage 'valkey\bin')
  Copy-Item $pinnedDll (Join-Path $stage 'valkey\bin')
  Copy-Item (Join-Path $work 'valkey-7.2.16\COPYING') (Join-Path $stage 'licenses\valkey.txt')
  Copy-Item (Join-Path $runtimeCheck 'usr\share\doc\Cygwin\COPYING') (Join-Path $stage 'licenses\msys2-runtime.txt')
  Copy-Item (Join-Path $runtimeCheck 'usr\share\doc\Cygwin\CYGWIN_LICENSE') (Join-Path $stage 'licenses\msys2-runtime-exception.txt')

  Write-Host 'Building PostgreSQL and pgvector'
  Import-VsDevShell
  $crt = Join-Path $env:VCToolsRedistDir 'x64\Microsoft.VC143.CRT'
  $crtFiles = 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll' | ForEach-Object { Join-Path $crt $_ }

  # --- PostgreSQL 17.10 with pg_trgm and pgvector 0.8.7 ----------------------
  $pgSource = Join-Path $work 'postgresql-17.10'
  $pgBuild = Join-Path $work 'postgres-build'
  $pg = Join-Path $work 'install\postgresql'
  meson setup $pgBuild $pgSource --prefix=$pg --buildtype=release `
    -Dssl=none -Dzlib=disabled -Dicu=disabled -Dreadline=disabled -Dnls=disabled `
    -Dlz4=disabled -Dzstd=disabled -Dgssapi=disabled -Dldap=disabled -Dlibxml=disabled `
    -Dlibxslt=disabled -Dplperl=disabled -Dplpython=disabled -Dpltcl=disabled -Duuid=none
  meson compile -C $pgBuild -j $jobs
  meson install -C $pgBuild --quiet
  $env:PGROOT = $pg
  Push-Location (Join-Path $work 'pgvector-0.8.7')
  try {
    nmake /NOLOGO /F Makefile.win
    nmake /NOLOGO /F Makefile.win install
  } finally {
    Pop-Location
  }

  # PostgreSQL's tools read arguments and paths through the ANSI code page, so
  # a profile under a user name outside that code page would be unreadable.
  # Opt each executable into UTF-8 as its code page, keeping its own manifest.
  $utf8Manifest = Join-Path $work 'utf8.manifest'
  Set-Content $utf8Manifest @'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
'@
  foreach ($binary in 'initdb', 'postgres', 'pg_ctl', 'pg_isready', 'psql') {
    $staged = Join-Path $stage "postgres\bin\$binary.exe"
    Copy-Item (Join-Path $pg "bin\$binary.exe") $staged
    $existing = Join-Path $work "$binary.manifest"
    # An executable may carry no manifest at all; then there is nothing to keep.
    $PSNativeCommandUseErrorActionPreference = $false
    $extraction = mt.exe -nologo "-inputresource:$staged;#1" "-out:$existing"
    $extractionExit = $LASTEXITCODE
    $PSNativeCommandUseErrorActionPreference = $true
    if ($extractionExit -ne 0 -and "$extraction" -notmatch 'c101008c') {
      throw "MANIFEST_READ_FAILED: $binary.exe, exit $extractionExit, $extraction"
    }
    # @() keeps a single entry an array; splatting a string would pass its characters.
    $manifests = @(if ($extractionExit -eq 0) { $existing }; $utf8Manifest)
    mt.exe -nologo -manifest @manifests "-outputresource:$staged;#1"
  }
  Copy-Item (Join-Path $pg 'bin\libpq.dll') (Join-Path $stage 'postgres\bin')
  Copy-Item $crtFiles (Join-Path $stage 'postgres\bin')
  # Meson builds every contrib module. Ship only pg_trgm, as the Mac runtime does.
  $otherContrib = Get-ChildItem -Directory (Join-Path $pgSource 'contrib') |
    Where-Object Name -ne 'pg_trgm' | ForEach-Object Name
  Get-ChildItem -File (Join-Path $pg 'lib') -Filter *.dll |
    Where-Object { $otherContrib -notcontains $_.BaseName } |
    Copy-Item -Destination (Join-Path $stage 'postgres\lib')
  Copy-Item -Recurse (Join-Path $pg 'share') (Join-Path $stage 'postgres\share')
  Get-ChildItem -File (Join-Path $stage 'postgres\share\extension') |
    Where-Object { $_.Name -notmatch '^(plpgsql|pg_trgm|vector)[-.]' } |
    Remove-Item
  Copy-Item (Join-Path $pgSource 'COPYRIGHT') (Join-Path $stage 'licenses\postgresql.txt')
  Copy-Item (Join-Path $work 'pgvector-0.8.7\LICENSE') (Join-Path $stage 'licenses\pgvector.txt')

  # --- graph/search with ONNX Runtime 1.31.0 beside it -----------------------
  Write-Host 'Building graph search'
  $ort = Join-Path $work 'ort'
  Expand-Archive -LiteralPath $ortWheel -DestinationPath $ort
  $ortDlls = 'onnxruntime.dll', 'onnxruntime_providers_shared.dll' |
    ForEach-Object { Join-Path $ort "onnxruntime\capi\$_" }
  Copy-Item (Join-Path $ort 'onnxruntime\LICENSE') (Join-Path $stage 'licenses\onnxruntime.txt')
  Copy-Item (Join-Path $ort 'onnxruntime\ThirdPartyNotices.txt') (Join-Path $stage 'licenses\onnxruntime-third-party.txt')
  # The wheel ships no import library. Build one from the DLL's exports; it is
  # a build-only input and stays outside the bundle.
  $ortLink = Join-Path $work 'ort-link'
  New-Item -ItemType Directory $ortLink | Out-Null
  $exports = & dumpbin /nologo /exports $ortDlls[0] |
    Where-Object { $_ -match '^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+(\S+)' } | ForEach-Object { $Matches[1] }
  Set-Content (Join-Path $ortLink 'onnxruntime.def') (@('LIBRARY onnxruntime.dll', 'EXPORTS') + $exports)
  # Quoted, so PowerShell passes each option and its path as one argument.
  lib /nologo /machine:x64 "/def:$(Join-Path $ortLink 'onnxruntime.def')" "/out:$(Join-Path $ortLink 'onnxruntime.lib')"

  $cargoTarget = if ($env:HEYHEY_RUNTIME_CARGO_TARGET) { $env:HEYHEY_RUNTIME_CARGO_TARGET } else {
    Join-Path $cache 'cargo-target'
  }
  New-Item -ItemType Directory -Force $cargoTarget | Out-Null
  Push-Location (Join-Path $repo 'apps\graph-search')
  try {
    $env:ORT_LIB_PATH = $ortLink
    $env:ORT_PREFER_DYNAMIC_LINK = '1'
    $env:CARGO_TARGET_DIR = $cargoTarget
    cargo build --locked --release --target x86_64-pc-windows-msvc
  } finally {
    Pop-Location
    Remove-Item Env:ORT_LIB_PATH, Env:ORT_PREFER_DYNAMIC_LINK, Env:CARGO_TARGET_DIR
  }
  Copy-Item (Join-Path $cargoTarget 'x86_64-pc-windows-msvc\release\hey-hey-graph-search.exe') (Join-Path $stage 'graph-search\bin')
  Copy-Item $ortDlls (Join-Path $stage 'graph-search\bin')
  # The Visual C++ runtime is deployed app-locally beside the files that load it.
  Copy-Item $crtFiles (Join-Path $stage 'graph-search\bin')

  Assert-Dependencies $stage
  node (Join-Path $here 'manifest.mjs') stage $stage $repo
  # Publish the complete staging directory as one filesystem operation.
  Move-Item -LiteralPath $stage -Destination $Output
  Write-Output "Staged runtime at $Output"
} finally {
  Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
}

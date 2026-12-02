#!/bin/bash
set -euo pipefail

if [[ $(uname -s)-$(uname -m) != Darwin-arm64 || $# != 1 ]]; then
  echo "Usage on Apple Silicon macOS: bash $0 OUTPUT_DIRECTORY" >&2
  exit 1
fi

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
output="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
if [[ -e "$output" || -L "$output" ]]; then
  echo "Runtime output already exists: $output" >&2
  exit 1
fi

cache=${HEYHEY_RUNTIME_CACHE:-"${TMPDIR:-/tmp}/heyhey-desktop-downloads"}
mkdir -p "$cache"
cache=$(cd "$cache" && pwd -P)
work=$(mktemp -d "$(dirname "$output")/.heyhey-runtime.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
stage="$work/stage"
jobs=${HEYHEY_RUNTIME_JOBS:-$(getconf _NPROCESSORS_ONLN)}
export MACOSX_DEPLOYMENT_TARGET=14.0

fetch() {
  local name=$1 sum=$2 url=$3
  if [[ ! -f "$cache/$name" ]]; then
    curl --fail --show-error --silent --location --retry 2 "$url" -o "$work/$name"
    echo "$sum  $work/$name" | shasum -a 256 -c -
    mv -f "$work/$name" "$cache/$name"
  fi
  echo "$sum  $cache/$name" | shasum -a 256 -c -
}

fetch postgres.tar.bz2 078a03516dcdbdb705fecaf415ea3d13a956c589e46f09fed68a06fb00598c90 \
  https://ftp.postgresql.org/pub/source/v17.10/postgresql-17.10.tar.bz2
fetch vector.tar.gz cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85 \
  https://codeload.github.com/pgvector/pgvector/tar.gz/refs/tags/v0.8.7
fetch valkey.tar.gz 7e406094842e34a386edf0253db779af598d1c5205fceda87c758856d202b121 \
  https://codeload.github.com/valkey-io/valkey/tar.gz/refs/tags/7.2.16
fetch ort.whl cbf1a7f6470ddfe9dbc781966af8ce4a10e1858d75a93f93cc6b9367c9587870 \
  https://files.pythonhosted.org/packages/a7/e7/61b2768393646bd12e31eeb71958193f4e02c98c4980cf9289d19bbb4a8f/onnxruntime-1.31.0-cp311-cp311-macosx_14_0_arm64.whl

for archive in postgres.tar.bz2 vector.tar.gz valkey.tar.gz; do
  tar xf "$cache/$archive" -C "$work"
done

mkdir -p "$stage"/{postgres,valkey/bin,graph-search/bin,graph-search/lib,licenses}
(
  export PATH=/usr/bin:/bin:/usr/sbin:/sbin
  unset CFLAGS CPPFLAGS LDFLAGS CPATH LIBRARY_PATH PKG_CONFIG_PATH
  cd "$work/postgresql-17.10"
  ./configure --prefix=/heyhey/postgresql --without-icu --without-readline --disable-rpath
  make -j "$jobs"
  make install DESTDIR="$work/install"
  make -C contrib/pg_trgm -j "$jobs" all
  make -C contrib/pg_trgm install DESTDIR="$work/install"
  pg="$work/install/heyhey/postgresql"
  make -C "$work/pgvector-0.8.7" PG_CONFIG="$pg/bin/pg_config" OPTFLAGS="" -j "$jobs"
  make -C "$work/pgvector-0.8.7" PG_CONFIG="$pg/bin/pg_config" install

  mkdir -p "$stage/postgres"/{bin,lib}
  for bin in initdb postgres pg_ctl pg_isready psql; do
    cp "$pg/bin/$bin" "$stage/postgres/bin/"
  done
  cp -R "$pg/share" "$stage/postgres/"
  # Include server modules and libpq. ECPG is a development client and the
  # unversioned libpq name is a linker alias.
  find "$pg/lib" -maxdepth 1 -type f -name '*.dylib' \
    ! -name 'libecpg*' ! -name 'libpgtypes*' -exec cp {} "$stage/postgres/lib/" \;
)
cp "$work/postgresql-17.10/COPYRIGHT" "$stage/licenses/postgresql.txt"
cp "$work/pgvector-0.8.7/LICENSE" "$stage/licenses/pgvector.txt"

(
  export PATH=/usr/bin:/bin:/usr/sbin:/sbin
  unset CFLAGS CPPFLAGS LDFLAGS CPATH LIBRARY_PATH PKG_CONFIG_PATH
  make -C "$work/valkey-7.2.16" -j "$jobs" MALLOC=libc BUILD_TLS=no all
)
cp "$work/valkey-7.2.16/src/"valkey-{server,cli} "$stage/valkey/bin/"
cp "$work/valkey-7.2.16/COPYING" "$stage/licenses/valkey.txt"

ort=libonnxruntime.1.31.0.dylib
unzip -p "$cache/ort.whl" "onnxruntime/capi/$ort" > "$stage/graph-search/lib/$ort"
unzip -p "$cache/ort.whl" onnxruntime/LICENSE > "$stage/licenses/onnxruntime.txt"
unzip -p "$cache/ort.whl" onnxruntime/ThirdPartyNotices.txt > "$stage/licenses/onnxruntime-third-party.txt"
# The unversioned linker alias is build-only and stays outside the bundle.
mkdir "$work/ort-link"
ln -s "$stage/graph-search/lib/$ort" "$work/ort-link/libonnxruntime.dylib"
cargo_target=${HEYHEY_RUNTIME_CARGO_TARGET:-"$cache/cargo-target"}
mkdir -p "$cargo_target"
cargo_target=$(cd "$cargo_target" && pwd -P)
(
  cd "$repo/apps/graph-search"
  ORT_LIB_PATH="$work/ort-link" ORT_PREFER_DYNAMIC_LINK=1 CARGO_TARGET_DIR="$cargo_target" \
    cargo build --locked --release --target aarch64-apple-darwin
)
cp "$cargo_target/aarch64-apple-darwin/release/hey-hey-graph-search" "$stage/graph-search/bin/"

bash "$here/relocate.sh" "$stage"
node "$here/manifest.mjs" stage "$stage" "$repo"
# Publish the complete staging directory as one filesystem operation.
node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$stage" "$output"
echo "Staged runtime at $output"

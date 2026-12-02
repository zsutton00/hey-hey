#!/bin/bash
set -euo pipefail
root=$1

dependencies() {
  otool -L "$1" | awk 'NR > 1 {print $1}'
}

for file in "$root"/{postgres/bin,postgres/lib,valkey/bin,graph-search/bin,graph-search/lib}/*; do
  name=$(basename "$file")
  install_id=$(otool -D "$file" | sed -n '2p')
  changes=()
  if [[ -n "$install_id" ]]; then
    if [[ "$file" == */graph-search/lib/* ]]; then
      changes+=(-id "@rpath/$name")
    else
      changes+=(-id "@loader_path/$name")
    fi
  fi

  # Remove build-machine runpaths before adding the one intentional runpath.
  runpaths=$(otool -l "$file" | awk '/cmd LC_RPATH/ {getline; getline; sub(/^ *path /, ""); sub(/ \(offset [0-9]+\)$/, ""); print}')
  while IFS= read -r runpath; do
    if [[ -n "$runpath" ]]; then
      changes+=(-delete_rpath "$runpath")
    fi
  done <<< "$runpaths"
  if [[ "$file" == */graph-search/bin/* ]]; then
    changes+=(-add_rpath '@loader_path/../lib')
  fi

  links=$(dependencies "$file")
  while IFS= read -r link; do
    if [[ "$link" == "$install_id" ]]; then
      continue
    fi
    case "$link" in
      /usr/lib/*|/System/Library/*|"") continue ;;
      */libpq.*.dylib)
        if [[ "$file" == */bin/* ]]; then
          target='../lib/libpq.5.dylib'
        else
          target='libpq.5.dylib'
        fi
        relative="@loader_path/$target"
        ;;
      */libonnxruntime*.dylib)
        target='../lib/libonnxruntime.1.31.0.dylib'
        relative='@rpath/libonnxruntime.1.31.0.dylib'
        ;;
      *) echo "UNBUNDLED_DYLIB: $file loads $link" >&2; exit 1 ;;
    esac
    if [[ ! -f "${file%/*}/$target" ]]; then
      echo "MISSING_DYLIB: $file requires $relative" >&2
      exit 1
    fi
    if [[ "$link" != "$relative" ]]; then
      changes+=(-change "$link" "$relative")
    fi
  done <<< "$links"

  if [[ ${changes[0]+set} ]]; then
    install_name_tool "${changes[@]}" "$file"
  fi
  # Apple Silicon requires a valid signature even for local smoke testing.
  codesign --force --sign - "$file"
  codesign --verify --strict "$file"
done

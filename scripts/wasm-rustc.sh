#!/bin/sh
# The compiler as `bun run wasm` runs it (RUSTC_WRAPPER). Cargo names each
# crate by a hash that covers the machine it builds on, and the order of a
# module's functions follows those names, so each crate is named by its
# package and version instead: the same sources make the same bytes on every
# machine.
rustc=$1
shift
for arg in "$@"; do
  shift
  case $arg in
    metadata=*) arg="metadata=$CARGO_PKG_NAME-$CARGO_PKG_VERSION" ;;
  esac
  set -- "$@" "$arg"
done
exec "$rustc" "$@"

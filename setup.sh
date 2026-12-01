#!/usr/bin/env bash
# Lumen setup: checks this computer, installs what is missing and lets you choose the features.
# Safe to run again at any time: a second run only does what is missing. ./setup.sh --help lists the options.

# Run by bash even when started as `sh setup.sh`; never sourced into the person's shell.
if [ -n "${ZSH_EVAL_CONTEXT:-}" ] && case $ZSH_EVAL_CONTEXT in *file*) true ;; *) false ;; esac; then
  echo "Run it as ./setup.sh (not with source)."
  return 1
fi
if [ -z "${LUMEN_REEXEC:-}" ] && { [ -z "${BASH_VERSION:-}" ] || case ":${SHELLOPTS:-}:" in *:posix:*) true ;; *) false ;; esac; }; then
  unset POSIXLY_CORRECT
  LUMEN_REEXEC=1 exec bash "$0" "$@"
fi
if [ "${BASH_SOURCE[0]}" != "$0" ]; then
  echo "Run it as ./setup.sh (not with source)."
  return 1
fi

lumen_find_root() { # the folder of this file, also through symlinks and paths with spaces
  local src=${BASH_SOURCE[0]} dir
  while [ -L "$src" ]; do
    dir=$(cd -P "$(dirname "$src")" && pwd)
    src=$(readlink "$src")
    case $src in /*) ;; *) src="$dir/$src" ;; esac
  done
  cd -P "$(dirname "$src")" && pwd
}

main() {
  LUMEN_ROOT=$(lumen_find_root) || exit 1
  local f
  for f in common features envfile scan tools run install; do
    if [ ! -f "$LUMEN_ROOT/scripts/lib/$f.sh" ]; then
      echo "LUMEN-INCOMPLETE  scripts/lib/$f.sh is missing: this copy of Lumen is incomplete."
      echo "      Do:   Get a complete copy again: git clone (or git pull) in a new folder, then ./setup.sh"
      exit 1
    fi
    # shellcheck source=/dev/null
    . "$LUMEN_ROOT/scripts/lib/$f.sh"
  done
  setup_main "$@"
  exit $?
}

main "$@"

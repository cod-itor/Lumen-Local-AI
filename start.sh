#!/usr/bin/env bash
# Starts Lumen (what ./setup.sh installed), opens it in the browser and watches it. Ctrl+C stops what this script
# started. ./start.sh --status shows what runs; ./start.sh --stop stops it from another terminal.

if [ -n "${ZSH_EVAL_CONTEXT:-}" ] && case $ZSH_EVAL_CONTEXT in *file*) true ;; *) false ;; esac; then
  echo "Run it as ./start.sh (not with source)."
  return 1
fi
if [ -z "${LUMEN_REEXEC:-}" ] && { [ -z "${BASH_VERSION:-}" ] || case ":${SHELLOPTS:-}:" in *:posix:*) true ;; *) false ;; esac; }; then
  unset POSIXLY_CORRECT
  LUMEN_REEXEC=1 exec bash "$0" "$@"
fi
if [ "${BASH_SOURCE[0]}" != "$0" ]; then
  echo "Run it as ./start.sh (not with source)."
  return 1
fi

lumen_find_root() {
  local src=${BASH_SOURCE[0]} dir
  while [ -L "$src" ]; do
    dir=$(cd -P "$(dirname "$src")" && pwd)
    src=$(readlink "$src")
    case $src in /*) ;; *) src="$dir/$src" ;; esac
  done
  cd -P "$(dirname "$src")" && pwd
}

start_usage() {
  cat <<'EOF'
Usage: ./start.sh [options]

Starts Lumen: the database and search (Docker), Ollama, the AI service, the backend and the website, then opens
http://localhost:3000 and keeps watching. Nothing is downloaded. On a computer where setup has never run, it runs
./setup.sh first (on a terminal; without one it says so and stops).

  --check      only check whether Lumen can start now, and what start would do (changes nothing)
  --status     show what is running, and who started it
  --stop       stop what ./start.sh started (from another terminal)
  --no-setup   never run setup first; just say what is missing
  --no-open    do not open the browser
  --no-color   plain text (NO_COLOR=1 works too)
  --help       this text

The backend gets 1 GB of memory; LUMEN_BACKEND_MEMORY=2g ./start.sh gives it more.
EOF
}

main() {
  LUMEN_ROOT=$(lumen_find_root) || exit 1
  local f mode=start
  START_ARGS=("$@")
  for f in common features envfile scan tools run; do
    if [ ! -f "$LUMEN_ROOT/scripts/lib/$f.sh" ]; then
      echo "LUMEN-INCOMPLETE  scripts/lib/$f.sh is missing: this copy of Lumen is incomplete."
      echo "      Do:   Get a complete copy again: git clone (or git pull) in a new folder, then ./setup.sh"
      exit 1
    fi
    # shellcheck source=/dev/null
    . "$LUMEN_ROOT/scripts/lib/$f.sh"
  done
  while [ $# -gt 0 ]; do
    case $1 in
      --check) OPT_CHECK=1 ;;
      --status) mode=status ;;
      --stop) mode=stop ;;
      --no-setup) OPT_NO_SETUP=1 ;;
      --no-open) OPT_NO_OPEN=1 ;;
      --no-color) LUMEN_NO_COLOR=1 ;;
      --dry-run) LUMEN_DRY_RUN=1 ;;
      --help | -h) start_usage; exit 0 ;;
      *) echo "Unknown option: $1"; start_usage; exit 2 ;;
    esac
    shift
  done
  init_output
  cd "$LUMEN_ROOT" || exit 1
  if [ "$(lumen_uid)" = 0 ]; then
    echo "LUMEN-ROOT  Do not run start.sh with sudo or as root: run it as yourself (./start.sh)."
    exit 1
  fi
  S_OS=$(lumen_os)
  case $mode in
    status) status_main ;;
    stop) stop_main ;;
    *) start_main ;;
  esac
  exit $?
}

main "$@"

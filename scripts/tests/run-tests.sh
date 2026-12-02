#!/usr/bin/env bash
# Plain-bash tests for setup.sh and start.sh. Nothing real is touched: each case runs in a fresh copy of the
# scripts in a temp folder (a path with a space in it), with an empty environment, a sandbox HOME, fake tools
# first in PATH (scripts/tests/shims) and LUMEN_TEST=1, so no real Docker, Ollama, Homebrew, port or download.
#
#   bash scripts/tests/run-tests.sh            all cases
#   bash scripts/tests/run-tests.sh start      only the case files whose name contains "start"
#   KEEP=1 bash scripts/tests/run-tests.sh     keep the sandboxes for a look afterwards

T_ROOT=$(cd -P "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
T_DIR="$T_ROOT/scripts/tests"
T_TMP=$(cd -P "$(mktemp -d "${TMPDIR:-/tmp}/lumen-tests.XXXXXX")" && pwd)
N=0 PASS=0 FAIL=0 FAILED=''
CASE_NAME='' CASE_OK=1

# ------------------------------------------------------------------ sandboxes

# new_sandbox [fresh|tools|installed]: SB (the Lumen folder copy), SB_HOME, SB_STATE (fake tools' state)
#   fresh      the scripts and templates only; no tools at all
#   tools      every tool installed and Docker and Ollama running, Lumen not set up
#   installed  as after a good setup with Chat, Documents and Web search
new_sandbox() {
  local kind=${1:-tools}
  N=$((N + 1))
  SB="$T_TMP/case$N/Lumen folder"
  SB_HOME="$T_TMP/case$N/home"
  SB_STATE="$T_TMP/case$N/state"
  mkdir -p "$SB" "$SB_HOME" "$SB_STATE" "$T_TMP/case$N/tmp"
  : >"$SB_STATE/missing"
  SB_OLLAMA_APP=1
  (cd "$T_ROOT" && cp -p setup.sh start.sh docker-compose.yml "$SB/" && mkdir -p "$SB/scripts" && cp -Rp scripts/lib "$SB/scripts/")
  mkdir -p "$SB/rules/modes" "$SB/ai-service/scripts" "$SB/backend/src/main/java" "$SB/frontend/src/app" "$SB/frontend/public" "$SB/infra/searxng"
  cp "$T_ROOT/rules/models.yaml" "$SB/rules/"
  printf -- '---\nid: system\n---\nYou are Lumen.\n' >"$SB/rules/system_prompt.md"
  cp "$T_ROOT/ai-service/.env.example" "$SB/ai-service/"
  cp "$T_ROOT/backend/.env.example" "$SB/backend/"
  cp "$T_ROOT/frontend/.env.example" "$SB/frontend/"
  echo '[project]' >"$SB/ai-service/pyproject.toml"
  echo 'version = 1' >"$SB/ai-service/uv.lock"
  echo '{}' >"$SB/frontend/package-lock.json"
  echo 'export default {}' >"$SB/frontend/next.config.ts"
  echo 'export default function Page() {}' >"$SB/frontend/src/app/page.tsx"
  echo '<project/>' >"$SB/backend/pom.xml"
  echo 'class App {}' >"$SB/backend/src/main/java/App.java"
  cp "$T_DIR/fake-mvnw" "$SB/backend/mvnw" && chmod +x "$SB/backend/mvnw"
  echo 'use_default_settings: true' >"$SB/infra/searxng/settings.yml"
  # every source dated in the past, so builds made later are current
  find "$SB" -type f -exec touch -t 202601010000 {} +
  case $kind in
    fresh) printf '%s\n' docker ollama java uv node brew >"$SB_STATE/missing"; SB_OLLAMA_APP=0 ;;
    tools | installed) touch "$SB_STATE/docker.up" "$SB_STATE/ollama.app" ;;
  esac
  [ "$kind" = installed ] && make_installed
  return 0
}

make_installed() {
  local tok
  (cd "$SB/ai-service" && mkdir -p .venv/bin .venv/lib/python3.12/site-packages && cp "$T_DIR/fake-python" .venv/bin/python && chmod +x .venv/bin/python)
  mkdir -p "$SB/frontend/node_modules/.bin" "$SB/frontend/.next" "$SB/backend/target"
  cp "$T_DIR/fake-next" "$SB/frontend/node_modules/.bin/next" && chmod +x "$SB/frontend/node_modules/.bin/next"
  : >"$SB/frontend/node_modules/.package-lock.json"
  echo fake-build >"$SB/frontend/.next/BUILD_ID"
  dd if=/dev/zero of="$SB/backend/target/backend-0.0.1-SNAPSHOT.jar" bs=1024 count=1100 2>/dev/null
  tok=test-token-aaaaaaaaaaaaaaaaaaaa
  sed "s|^INTERNAL_TOKEN=.*|INTERNAL_TOKEN=$tok|" "$SB/ai-service/.env.example" >"$SB/ai-service/.env"
  sed -e "s|^AI_SERVICE_TOKEN=.*|AI_SERVICE_TOKEN=$tok|" -e "s|^JWT_SECRET=.*|JWT_SECRET=test-jwt-secret-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|" \
    -e "s|^PROVIDER_KEY_SECRET=.*|PROVIDER_KEY_SECRET=dGVzdC1rZXktY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2M=|" "$SB/backend/.env.example" >"$SB/backend/.env"
  cp "$SB/frontend/.env.example" "$SB/frontend/.env.local"
  chmod 600 "$SB/ai-service/.env" "$SB/backend/.env" "$SB/frontend/.env.local"
  touch -t 202601010000 "$SB/ai-service/.env" "$SB/backend/.env" "$SB/frontend/.env.local" "$SB/frontend/node_modules/.package-lock.json"
  mkdir -p "$SB/.lumen/stamps"
  printf 'features=chat_builtin,documents,web\nchat_model=llama3.2\nroot=%s\npreset=recommended\n' \
    "$(printf '%s' "$SB" | tr -cd 'A-Za-z0-9._:/,+@ -')" >"$SB/.lumen/choices"
  printf 'jar=backend/target/backend-0.0.1-SNAPSHOT.jar\n' >"$SB/.lumen/builds"
  : >"$SB/.lumen/stamps/venv"; : >"$SB/.lumen/stamps/frontend"; : >"$SB/.lumen/stamps/backend"
  touch -t 202601020000 "$SB/.lumen/stamps/venv" "$SB/.lumen/stamps/frontend" "$SB/.lumen/stamps/backend"
  printf '%s\n' "# >>> Lumen setup: written by ./setup.sh. Change features with ./setup.sh, not here. >>>" \
    AI_PROFILE=full OLLAMA_CHAT_MODEL=llama3.2 FEATURE_BG_REMOVAL=false FEATURE_TRANSLATION=false FEATURE_VOICE=false \
    FEATURE_IMAGES=false "# <<< Lumen setup <<<" >>"$SB/ai-service/.env"
  touch "$SB_STATE/img.pgvector_pgvector_pg16" "$SB_STATE/img.searxng_searxng_2026.10.24-ef0ec03da"
  printf '%s\n' "llama3.2:latest 2019393189" "embeddinggemma:latest 621000000" >"$SB_STATE/models"
}

# ------------------------------------------------------------------ running the scripts

# The environment every run gets: nothing from this computer's shell, fake tools first in PATH, facts faked.
# E (space list of NAME=value) adds to it or overrides it, for one call.
sandbox_env() {
  ENVV=(HOME="$SB_HOME" PATH="$T_DIR/shims:/usr/bin:/bin:/usr/sbin:/sbin" TERM=dumb LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
    TMPDIR="$T_TMP/case$N/tmp" USER="$(id -un)" LOGNAME="$(id -un)"
    LUMEN_TEST=1 SHIM_STATE="$SB_STATE" SHIM_DIR="$T_DIR/shims" LUMEN_FAKE_MISSING_FILE="$SB_STATE/missing"
    LUMEN_FAKE_OS=Darwin LUMEN_FAKE_ARCH=arm64 LUMEN_FAKE_MACOS=15.4 LUMEN_FAKE_MEM_MB=16384 LUMEN_FAKE_DISK_MB=60000
    LUMEN_FAKE_CORES=10 LUMEN_FAKE_OLLAMA_APP="$SB_OLLAMA_APP" LUMEN_WATCH_SECONDS=1 LUMEN_ASK_SECONDS=5
    LUMEN_DOCKER_WAIT=6 LUMEN_DOCKER_FIRST_WAIT=6 LUMEN_OLLAMA_WAIT=4 LUMEN_AI_WAIT=8 LUMEN_BACKEND_WAIT=8 LUMEN_WEB_WAIT=8 LUMEN_DB_WAIT=6)
  # shellcheck disable=SC2206
  [ -n "${E:-}" ] && ENVV+=($E)
  return 0
}

# lumen <setup|start> [args…]: runs the script in the sandbox (no keyboard; answers through LUMEN_ANSWERS in E);
# OUT holds its output, RC its exit code. A run that takes over 90 seconds is stopped (RC 124).
lumen() {
  local script=$1
  shift
  OUT_FILE="$T_TMP/case$N/out.txt"
  sandbox_env
  env -i "${ENVV[@]}" bash "$SB/$script.sh" "$@" >"$OUT_FILE" 2>&1 </dev/null &
  local pid=$! i=0
  while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 900 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; RC=124
  else wait "$pid"; RC=$?; fi
  OUT=$(cat "$OUT_FILE")
}

# lumen_bg <setup|start> [args…]: the same in the background, in its own process group (so a Ctrl+C can be sent
# to it the way a terminal does: to the whole group); BG_PID. Read the output with bg_out.
lumen_bg() {
  local script=$1
  shift
  OUT_FILE="$T_TMP/case$N/out-bg.txt"
  sandbox_env
  set -m
  env -i "${ENVV[@]}" bash "$SB/$script.sh" "$@" >"$OUT_FILE" 2>&1 </dev/null &
  BG_PID=$!
  set +m
}
bg_out() { OUT=$(cat "$OUT_FILE"); }
ctrl_c() { kill -INT -- "-$BG_PID" 2>/dev/null; }   # what the terminal sends: SIGINT to the whole group

# unit <bash code>: runs the code with the libraries loaded (LUMEN_ROOT = the sandbox) in the same clean
# environment. In the code, `ck <what> <command…>` reports a failed check.
unit() {
  local f="$T_TMP/case$N/unit.sh" line
  {
    echo 'LUMEN_ROOT=$1; cd "$LUMEN_ROOT" || exit 1'
    echo 'for f in common features envfile scan tools run install; do . "$LUMEN_ROOT/scripts/lib/$f.sh"; done; init_output'
    echo 'ck() { local d=$1; shift; "$@" || echo "UNIT-FAIL: $d"; }'
    printf '%s\n' "$1"
  } >"$f"
  OUT_FILE="$T_TMP/case$N/unit-out.txt"
  sandbox_env
  env -i "${ENVV[@]}" bash "$f" "$SB" >"$OUT_FILE" 2>&1 </dev/null
  RC=$?
  OUT=$(cat "$OUT_FILE")
  while IFS= read -r line; do
    case $line in "UNIT-FAIL: "*) bad "${line#UNIT-FAIL: }" ;; esac
  done <"$OUT_FILE"
  return 0
}

wait_for_output() { # <text> <seconds>: waits until the background run printed the text
  local i=0
  while [ "$i" -lt $(($2 * 10)) ]; do
    grep -qF "$1" "$OUT_FILE" 2>/dev/null && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

wait_gone() { # <pid> <seconds>
  local i=0
  while kill -0 "$1" 2>/dev/null && [ "$i" -lt $(($2 * 10)) ]; do sleep 0.1; i=$((i + 1)); done
  ! kill -0 "$1" 2>/dev/null
}

# ------------------------------------------------------------------ assertions

case_begin() { CASE_NAME=$1 CASE_OK=1; }
bad() {
  CASE_OK=0
  printf '    ✗ %s: %s\n' "$CASE_NAME" "$1"
}
case_end() {
  if [ "$CASE_OK" = 1 ]; then PASS=$((PASS + 1)); printf '  ✓ %s\n' "$CASE_NAME"
  else FAIL=$((FAIL + 1)); FAILED="$FAILED
  - $CASE_NAME (output: $OUT_FILE)"; fi
  # every fake server of this case is ended, whatever happened
  for f in "$SB_STATE"/port.*; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; done
  return 0
}
expect_rc() { [ "$RC" = "$1" ] || bad "exit code $RC, expected $1"; }
expect_out() { local t; for t in "$@"; do printf '%s' "$OUT" | grep -qF -- "$t" || bad "output lacks: $t"; done; }
expect_no_out() { local t; for t in "$@"; do printf '%s' "$OUT" | grep -qF -- "$t" && bad "output has: $t"; done; return 0; }
expect_call() { grep -qE -- "$1" "$SB_STATE/calls.log" 2>/dev/null || bad "no call matching: $1"; }
expect_no_call() { grep -qE -- "$1" "$SB_STATE/calls.log" 2>/dev/null && bad "unexpected call: $(grep -E -- "$1" "$SB_STATE/calls.log" | head -n 1)"; return 0; }
expect_file() { [ -e "$1" ] || bad "missing file: ${1#"$SB"/}"; }
expect_no_file() { [ -e "$1" ] && bad "unexpected file: ${1#"$SB"/}"; return 0; }
expect_line() { grep -qxF -- "$2" "$1" 2>/dev/null || bad "${1#"$SB"/} lacks the line: $2"; }
expect_no_line() { grep -qxF -- "$2" "$1" 2>/dev/null && bad "${1#"$SB"/} has the line: $2"; return 0; }
calls_reset() { : >"$SB_STATE/calls.log"; }
calls_count() { grep -cE -- "$1" "$SB_STATE/calls.log" 2>/dev/null || true; }
port_pid() { [ -f "$SB_STATE/port.$1" ] && kill -0 "$(cat "$SB_STATE/port.$1" 2>/dev/null)" 2>/dev/null && cat "$SB_STATE/port.$1" 2>/dev/null; }
expect_port_down() { local p; for p in "$@"; do [ -n "$(port_pid "$p")" ] && bad "port $p still served"; done; return 0; }
expect_port_up() { local p; for p in "$@"; do [ -n "$(port_pid "$p")" ] || bad "port $p not served"; done; return 0; }
BB='# >>> Lumen setup: written by ./setup.sh. Change features with ./setup.sh, not here. >>>'
BE='# <<< Lumen setup <<<'
block_of() { awk -v b="$BB" -v e="$BE" '$0 == b { on = 1; next } $0 == e { on = 0; next } on' "$SB/ai-service/.env"; }
# fake_server <port> <dir> <shim> <args…>: a program this test starts itself (not through Lumen), in another group
fake_server() {
  local port=$1 dir=$2
  shift 2
  # the whole background group goes to /dev/null, so no subshell keeps the caller's $(…) pipe open
  (cd "$dir" && exec env -i HOME="$SB_HOME" PATH="$T_DIR/shims:/usr/bin:/bin" SHIM_STATE="$SB_STATE" SHIM_DIR="$T_DIR/shims" "$@") >/dev/null 2>&1 </dev/null &
  local i=0
  while [ -z "$(port_pid "$port")" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
  port_pid "$port"
}
never_forbidden() { [ -s "$SB_STATE/forbidden.log" ] && bad "forbidden command: $(head -n 1 "$SB_STATE/forbidden.log")"; return 0; }

# ------------------------------------------------------------------ run

echo "Lumen script tests (sandboxes in $T_TMP)"
echo ""
echo "Syntax (bash -n):"
for f in "$T_ROOT/setup.sh" "$T_ROOT/start.sh" "$T_ROOT"/scripts/lib/*.sh "$T_DIR"/shims/* "$T_DIR"/fake-* "$T_DIR"/cases/*.sh; do
  if bash -n "$f" 2>/dev/null; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); FAILED="$FAILED
  - bash -n ${f#"$T_ROOT"/}"; echo "  ✗ bash -n ${f#"$T_ROOT"/}"; fi
done
echo "  checked $(ls "$T_ROOT/setup.sh" "$T_ROOT/start.sh" "$T_ROOT"/scripts/lib/*.sh "$T_DIR"/shims/* "$T_DIR"/fake-* "$T_DIR"/cases/*.sh | wc -l | tr -d ' ') files"
echo "Syntax (sh -n, the POSIX installer and the lumen command):"
for f in "$T_ROOT/install.sh" "$T_ROOT/scripts/lumen"; do
  if sh -n "$f" 2>/dev/null; then PASS=$((PASS + 1)); echo "  ✓ sh -n ${f#"$T_ROOT"/}"; else FAIL=$((FAIL + 1)); FAILED="$FAILED
  - sh -n ${f#"$T_ROOT"/}"; echo "  ✗ sh -n ${f#"$T_ROOT"/}"; fi
done
if command -v shellcheck >/dev/null 2>&1; then
  echo "shellcheck:"
  if shellcheck -s bash -S warning "$T_ROOT/setup.sh" "$T_ROOT/start.sh" "$T_ROOT"/scripts/lib/*.sh &&
     shellcheck -s sh -S warning "$T_ROOT/install.sh" "$T_ROOT/scripts/lumen"; then PASS=$((PASS + 1)); echo "  ✓ no warnings"
  else FAIL=$((FAIL + 1)); FAILED="$FAILED
  - shellcheck"; fi
else
  echo "shellcheck: not installed, skipped"
fi

for cf in "$T_DIR"/cases/*.sh; do
  case $(basename "$cf") in *"${1:-}"*) ;; *) continue ;; esac
  echo ""
  echo "$(basename "$cf" .sh):"
  # shellcheck source=/dev/null
  . "$cf"
done

echo ""
echo "Passed: $PASS   Failed: $FAIL"
[ -n "$FAILED" ] && printf 'Failed:%s\n' "$FAILED"
if [ -z "${KEEP:-}" ] && [ "$FAIL" = 0 ]; then rm -rf "$T_TMP"; else echo "Sandboxes kept in $T_TMP"; fi
[ "$FAIL" = 0 ]

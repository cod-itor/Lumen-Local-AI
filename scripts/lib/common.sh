# Shared helpers for setup.sh and start.sh. Sourced by the two entry scripts, never run on its own.
# Rules: bash 3.2 (macOS) and BSD or GNU tools; no bash 4 features, no timeout/free/ss/nproc/flock.
# LUMEN_ROOT is set by the entry script before this file is sourced.

LUMEN_STATE_DIR="${LUMEN_STATE_DIR:-$LUMEN_ROOT/.lumen}"
LUMEN_LOG_DIR="${LUMEN_LOG_DIR:-$LUMEN_ROOT/logs}"
LUMEN_ADDRESS="http://localhost:3000"
LUMEN_PORTS="3000 8080 8001 5433 8888 11434"
LUMEN_ASK_SECONDS="${LUMEN_ASK_SECONDS:-600}"   # no question waits forever
export LC_NUMERIC=C LC_COLLATE=C
# An exported GREP_OPTIONS (old dotfiles) would add colour codes to text we cut out of files; CDPATH can send cd elsewhere.
unset GREP_OPTIONS GREP_COLOR GREP_COLORS CDPATH

# ---------------------------------------------------------------- output

init_output() {
  LUMEN_COLOR=0
  if [ -z "${NO_COLOR:-}" ] && [ "${LUMEN_NO_COLOR:-0}" != 1 ] && [ -t 1 ] && [ "${TERM:-dumb}" != dumb ]; then
    LUMEN_COLOR=1
  fi
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
    *[Uu][Tt][Ff]-8* | *[Uu][Tt][Ff]8*) LUMEN_UTF8=1 ;;
    *) LUMEN_UTF8=0 ;;
  esac
  [ -n "${LUMEN_FAKE_UTF8:-}" ] && LUMEN_UTF8=$LUMEN_FAKE_UTF8
  if [ "$LUMEN_UTF8" = 1 ]; then
    M_OK='✓' M_WARN='!' M_BAD='✗' M_INFO='·' M_SEL='▸'
  else
    M_OK='[ok]' M_WARN='[!]' M_BAD='[x]' M_INFO='[.]' M_SEL='>'
  fi
  if [ "$LUMEN_COLOR" = 1 ]; then
    C_OK=$'\033[32m' C_WARN=$'\033[33m' C_BAD=$'\033[31m' C_DIM=$'\033[2m' C_B=$'\033[1m' C_0=$'\033[0m'
  else
    C_OK='' C_WARN='' C_BAD='' C_DIM='' C_B='' C_0=''
  fi
}

say() { printf '%s\n' "$*"; }
title() { printf '\n%s%s%s\n' "$C_B" "$*" "$C_0"; }
line_ok() { printf '  %s%s%s %s\n' "$C_OK" "$M_OK" "$C_0" "$*"; }
line_warn() { printf '  %s%s%s %s\n' "$C_WARN" "$M_WARN" "$C_0" "$*"; }
line_bad() { printf '  %s%s%s %s\n' "$C_BAD" "$M_BAD" "$C_0" "$*"; }
line_info() { printf '  %s%s%s %s\n' "$C_DIM" "$M_INFO" "$C_0" "$*"; }

# A row with an aligned label: row <mark: ok|warn|bad|info> <label> <text>
row() {
  local mark=$1 label=$2
  shift 2
  case $mark in
    ok) line_ok "$(printf '%-20s %s' "$label" "$*")" ;;
    warn) line_warn "$(printf '%-20s %s' "$label" "$*")" ;;
    bad) line_bad "$(printf '%-20s %s' "$label" "$*")" ;;
    *) line_info "$(printf '%-20s %s' "$label" "$*")" ;;
  esac
}

mb_to_gb() { awk -v m="${1:-0}" 'BEGIN { printf "%.1f", m / 1024 }'; }

# ---------------------------------------------------------------- problems
# Every problem has a stable code (README lists them) and three parts: what happened, why, what to do.
# Levels: stop = Lumen cannot be installed here; fix = must be fixed before Lumen can run; warn = works, but worse.

P_LEVEL=() P_CODE=() P_WHAT=() P_WHY=() P_DO=()

problem() {
  local i
  for i in ${P_CODE[@]+"${!P_CODE[@]}"}; do
    [ "${P_CODE[$i]}" = "$2" ] && return 0
  done
  P_LEVEL+=("$1") P_CODE+=("$2") P_WHAT+=("$3") P_WHY+=("$4") P_DO+=("$5")
}

problems_reset() { P_LEVEL=() P_CODE=() P_WHAT=() P_WHY=() P_DO=(); }

problem_drop() { # <code>: forget a problem that does not matter here (for example a tool nothing chosen needs)
  local i l=() c=() w=() y=() d=()
  for i in ${P_CODE[@]+"${!P_CODE[@]}"}; do
    [ "${P_CODE[$i]}" = "$1" ] && continue
    l+=("${P_LEVEL[$i]}") c+=("${P_CODE[$i]}") w+=("${P_WHAT[$i]}") y+=("${P_WHY[$i]}") d+=("${P_DO[$i]}")
  done
  P_LEVEL=(${l[@]+"${l[@]}"}) P_CODE=(${c[@]+"${c[@]}"}) P_WHAT=(${w[@]+"${w[@]}"}) P_WHY=(${y[@]+"${y[@]}"}) P_DO=(${d[@]+"${d[@]}"})
}

problem_count() { # <level>
  local i n=0
  for i in ${P_LEVEL[@]+"${!P_LEVEL[@]}"}; do
    [ "${P_LEVEL[$i]}" = "$1" ] && n=$((n + 1))
  done
  echo "$n"
}

has_problem() { # <code>
  local c
  for c in ${P_CODE[@]+"${P_CODE[@]}"}; do
    [ "$c" = "$1" ] && return 0
  done
  return 1
}

print_problem() { # <index>
  local i=$1 mark color
  case ${P_LEVEL[$i]} in
    warn) mark=$M_WARN color=$C_WARN ;;
    *) mark=$M_BAD color=$C_BAD ;;
  esac
  printf '\n  %s%s %s%s  %s\n' "$color" "$mark" "${P_CODE[$i]}" "$C_0" "${P_WHAT[$i]}"
  printf '      Why:  %s\n' "${P_WHY[$i]}"
  printf '%s\n' "${P_DO[$i]}" | awk 'NR == 1 { print "      Do:   " $0; next } { print "            " $0 }'
}

print_problems() { # [levels…] (default: all, worst first)
  local lv i levels=${*:-stop fix warn}
  for lv in $levels; do
    for i in ${P_LEVEL[@]+"${!P_LEVEL[@]}"}; do
      [ "${P_LEVEL[$i]}" = "$lv" ] && print_problem "$i"
    done
  done
}

# ---------------------------------------------------------------- facts that tests can fake

lumen_os() { echo "${LUMEN_FAKE_OS:-$(uname -s 2>/dev/null)}"; }
lumen_arch() { echo "${LUMEN_FAKE_ARCH:-$(uname -m 2>/dev/null)}"; }
lumen_uid() { echo "${LUMEN_FAKE_UID:-$(id -u)}"; }

# Tests set LUMEN_TEST=1: then nothing outside PATH is looked at (no /Applications, no /opt/homebrew).
real_paths() { [ -z "${LUMEN_TEST:-}" ]; }

# fake_missing <tool>: listed in LUMEN_FAKE_MISSING (comma list) or in the file LUMEN_FAKE_MISSING_FILE (one per line)
fake_missing() {
  local file=''
  [ -n "${LUMEN_FAKE_MISSING_FILE:-}" ] && [ -f "$LUMEN_FAKE_MISSING_FILE" ] && file=$(tr '\n' ',' <"$LUMEN_FAKE_MISSING_FILE")
  case ",${LUMEN_FAKE_MISSING:-},$file," in *",$1,"*) return 0 ;; esac
  return 1
}

# have <tool>: on PATH and not faked as missing
have() {
  fake_missing "$1" && return 1
  command -v "$1" >/dev/null 2>&1
}

mem_mb() {
  if [ -n "${LUMEN_FAKE_MEM_MB:-}" ]; then echo "$LUMEN_FAKE_MEM_MB"; return; fi
  case $(lumen_os) in
    Darwin) echo $(($(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1048576)) ;;
    *) awk '/^MemTotal:/ { print int($2 / 1024); f = 1 } END { if (!f) print 0 }' /proc/meminfo 2>/dev/null || echo 0 ;;
  esac
}

cpu_cores() { echo "${LUMEN_FAKE_CORES:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)}"; }

disk_free_mb() { # <path> — free MB on the disk that holds path (nearest existing parent)
  local p=$1
  if [ -n "${LUMEN_FAKE_DISK_MB:-}" ]; then echo "$LUMEN_FAKE_DISK_MB"; return; fi
  while [ ! -e "$p" ] && [ "$p" != / ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'
}

disk_device() { # <path> — filesystem device, to add up needs per disk
  local p=$1
  [ -n "${LUMEN_FAKE_DISK_MB:-}" ] && { echo fake-disk; return; }
  while [ ! -e "$p" ] && [ "$p" != / ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR == 2 { print $1 }'
}

temp_dir() { local t=${TMPDIR:-/tmp}; echo "${t%/}"; }

file_mode() { stat -f %Lp "$1" 2>/dev/null || stat -c %a "$1" 2>/dev/null; }
file_owner() { stat -f %Su "$1" 2>/dev/null || stat -c %U "$1" 2>/dev/null; }
file_mtime() { stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0; }
# iso_epoch <2026-12-02T03:41:05.123Z>: seconds since 1970 (UTC times as Docker gives them); fails when unreadable
iso_epoch() {
  local t=${1%%.*}
  t=${t%Z}
  date -u -j -f '%Y-%m-%dT%H:%M:%S' "$t" +%s 2>/dev/null || date -u -d "${t}Z" +%s 2>/dev/null
}
file_ctime() { stat -f %c "$1" 2>/dev/null || stat -c %Z "$1" 2>/dev/null || echo 0; }

# port_owner <port>: empty when free; "<pid> <command>" when held; "? another user or the system" when the
# port answers but lsof cannot see the program. LUMEN_FAKE_PORT_BUSY=3000,8080 (or 3000:name) fakes a holder.
port_owner() {
  local p=$1 fake out
  for fake in $(printf '%s' "${LUMEN_FAKE_PORT_BUSY:-}" | tr ',' ' '); do
    case $fake in
      "$p") echo "4242 other-app"; return ;;
      "$p":*) echo "4242 ${fake#*:}"; return ;;
    esac
  done
  if have lsof; then
    out=$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -Fpc 2>/dev/null | awk '/^p/ { pid = substr($0, 2) } /^c/ { print pid, substr($0, 2); exit }')
    [ -n "$out" ] && { echo "$out"; return; }
  fi
  real_paths || return 0   # tests never probe this computer's real ports
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then
    echo "? another user's program or the system"
  fi
}

# with_timeout <seconds> <command…>: runs the command and stops it after the limit (exit 124), with no GNU timeout
with_timeout() {
  local secs=$1 pid i=0
  shift
  "$@" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$i" -ge $((secs * 10)) ]; then
      kill "$pid" 2>/dev/null
      sleep 0.3
      kill -9 "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      return 124
    fi
    sleep 0.1
    i=$((i + 1))
  done
  wait "$pid"
}

# ---------------------------------------------------------------- versions

# ver_ge <have> <need>: true when have >= need, compared number by number (no sort -V)
ver_ge() {
  local a b i x y
  IFS=. read -r -a a <<<"$(printf '%s' "${1#v}" | sed -E 's/[^0-9.].*$//')"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2 3; do
    x=${a[$i]:-0} y=${b[$i]:-0}
    x=$((10#${x:-0})) y=$((10#${y:-0}))
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
  done
  return 0
}

# ---------------------------------------------------------------- questions
# Answers can come from LUMEN_ANSWERS (comma list, used in order; the word "enter" is an empty answer)
# so tests need no keyboard.
# Every question gives up after LUMEN_ASK_SECONDS; a question that leads to a download never answers itself.

LUMEN_ANSWER_I=0

can_ask() {
  [ -n "${LUMEN_ANSWERS+x}" ] && return 0
  [ -t 0 ] && [ -t 1 ]
}

# ask <prompt>: sets REPLY; returns 1 on timeout, Ctrl+D or no keyboard
ask() {
  REPLY=''
  if [ -n "${LUMEN_ANSWERS+x}" ]; then
    local IFS=, list
    read -r -a list <<<"$LUMEN_ANSWERS"
    if [ "$LUMEN_ANSWER_I" -ge "${#list[@]}" ]; then
      printf '%s<no answer left>\n' "$1"
      return 1
    fi
    REPLY=${list[$LUMEN_ANSWER_I]}
    [ "$REPLY" = enter ] && REPLY=''
    LUMEN_ANSWER_I=$((LUMEN_ANSWER_I + 1))
    printf '%s%s\n' "$1" "$REPLY"
  else
    can_ask || return 1
    printf '%s' "$1"
    if ! read -r -t "$LUMEN_ASK_SECONDS" REPLY; then
      printf '\n'
      return 1
    fi
  fi
  REPLY=$(normalize_answer "$REPLY")
  return 0
}

# Khmer keyboard: digits ០–៩ count as 0–9, and the keys where y, n and q sit (យ ន ឆ) count as those letters.
normalize_answer() {
  local r=$1
  r=${r//០/0} r=${r//១/1} r=${r//២/2} r=${r//៣/3} r=${r//៤/4}
  r=${r//៥/5} r=${r//៦/6} r=${r//៧/7} r=${r//៨/8} r=${r//៩/9}
  case $r in
    យ) r=y ;; ន) r=n ;; ឆ) r=q ;;
  esac
  printf '%s' "$r" | tr '[:upper:]' '[:lower:]' | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//'
}

# ask_yes_no <prompt> <default y|n>: 0 = yes. No answer (timeout, Ctrl+D) is "no".
ask_yes_no() {
  local hint='[Y/n] '
  [ "$2" = n ] && hint='[y/N] '
  while :; do
    ask "$1 $hint" || return 1
    case $REPLY in
      '') [ "$2" = y ] && return 0 || return 1 ;;
      y | yes) return 0 ;;
      n | no | q) return 1 ;;
      *) say "  Please type y or n." ;;
    esac
  done
}

# menu_pick <prompt> <default index> <items…>: sets PICK (1-based). Arrow keys on a real terminal,
# numbers otherwise. Returns 1 on quit, timeout or Ctrl+D.
menu_pick() {
  local prompt=$1 def=$2
  shift 2
  local n=$# i
  if [ -z "${LUMEN_ANSWERS+x}" ] && [ -t 0 ] && [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && [ "${LUMEN_SIMPLE_MENU:-0}" != 1 ]; then
    menu_pick_keys "$prompt" "$def" "$@"
    return
  fi
  say "$prompt"
  i=1
  for item in "$@"; do
    printf '  %s %d  %s\n' "$([ "$i" = "$def" ] && printf '%s' "$M_SEL" || printf ' ')" "$i" "$item"
    i=$((i + 1))
  done
  while :; do
    ask "Type a number (Enter = $def, q = quit): " || return 1
    case $REPLY in
      '') PICK=$def; return 0 ;;
      q) return 1 ;;
      *[!0-9]*) say "  Please type a number from 1 to $n." ;;
      *) if [ "$REPLY" -ge 1 ] && [ "$REPLY" -le "$n" ]; then PICK=$REPLY; return 0; fi
         say "  Please type a number from 1 to $n." ;;
    esac
  done
}

menu_pick_keys() {
  local prompt=$1 cur=$2
  shift 2
  local n=$# i key rest
  say "$prompt"
  say "  ${C_DIM}↑/↓ move · Enter choose · or type the number · q quit${C_0}"
  while :; do
    i=1
    for item in "$@"; do
      if [ "$i" = "$cur" ]; then
        printf '\r\033[K  %s%s %d  %s%s\n' "$C_B" "$M_SEL" "$i" "$item" "$C_0"
      else
        printf '\r\033[K    %d  %s\n' "$i" "$item"
      fi
      i=$((i + 1))
    done
    IFS= read -rsn1 -t "$LUMEN_ASK_SECONDS" key || return 1
    case $key in
      $'\033')
        read -rsn2 -t 1 rest
        case $rest in '[A') [ "$cur" -gt 1 ] && cur=$((cur - 1)) ;; '[B') [ "$cur" -lt "$n" ] && cur=$((cur + 1)) ;; esac ;;
      '') PICK=$cur; return 0 ;;
      q | Q) return 1 ;;
      [1-9]) [ "$key" -le "$n" ] && { PICK=$key; return 0; } ;;
    esac
    printf '\033[%dA' "$n"
  done
}

# ---------------------------------------------------------------- running commands

LUMEN_DRY_RUN="${LUMEN_DRY_RUN:-0}"

# run_logged <log file> <command…>: runs the command with its output in the log (or prints it in a dry run).
# LUMEN_FAKE_FAIL=<word> makes every command whose text contains that word fail, for tests.
run_logged() {
  local log=$1
  shift
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    # the command without its environment prefix (env -u NAME … NAME=value)
    printf '    [dry run] %s\n' "$(printf '%s ' "$@" | sed -E 's/^env ((-u [^ ]+|[A-Za-z_][A-Za-z0-9_]*=[^ ]*) )*//; s/ $//')"
    case " $* " in *"${LUMEN_FAKE_FAIL:-@@none@@}"*) return 1 ;; esac
    return 0
  fi
  mkdir -p "$(dirname "$log")"
  "$@" >>"$log" 2>&1
}

# ---------------------------------------------------------------- saved state (.lumen/)
# Files of key=value lines. Read as data with a loop, never sourced; values keep to [A-Za-z0-9._:/,+@-].

state_file() { echo "$LUMEN_STATE_DIR/$1"; }

state_get() { # <file> <key>
  local f k v
  f=$(state_file "$1")
  [ -f "$f" ] || return 1
  while IFS='=' read -r k v; do
    [ "$k" = "$2" ] && { printf '%s\n' "$v"; return 0; }
  done <"$f"
  return 1
}

state_put() { # <file> <key> <value> — atomic rewrite of that one key
  local f tmp v
  f=$(state_file "$1")
  v=$(printf '%s' "$3" | tr -cd 'A-Za-z0-9._:/,+@ -')
  mkdir -p "$LUMEN_STATE_DIR"
  tmp=$(mktemp "$LUMEN_STATE_DIR/.tmp.XXXXXX") || return 1
  [ -f "$f" ] && awk -F= -v k="$2" '$1 != k' "$f" >"$tmp"
  printf '%s=%s\n' "$2" "$v" >>"$tmp"
  mv "$tmp" "$f"
}

# Build stamps are dated when a build starts, so a file edited while it runs still counts as newer than the build.
# stamp_begin <name> before the build, stamp_commit <name> after it worked, stamp_drop <name> after it failed.
stamp_begin() { mkdir -p "$(state_file stamps)" && : >"$(state_file "stamps/$1.new")"; }
stamp_commit() { mv -f "$(state_file "stamps/$1.new")" "$(state_file "stamps/$1")" 2>/dev/null || : >"$(state_file "stamps/$1")"; }
stamp_drop() { rm -f "$(state_file "stamps/$1.new")"; }

# ---------------------------------------------------------------- lock (two setups at once must not collide)

LUMEN_LOCKED=0

lock_take() {
  local d="$LUMEN_STATE_DIR/lock" pid
  mkdir -p "$LUMEN_STATE_DIR" || return 2
  if mkdir "$d" 2>/dev/null; then
    echo "$$" >"$d/pid"
    LUMEN_LOCKED=1
    return 0
  fi
  pid=$(cat "$d/pid" 2>/dev/null)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    LOCK_HOLDER=$pid
    return 1
  fi
  if [ -z "$pid" ] && [ $(($(date +%s) - $(file_mtime "$d"))) -lt 10 ]; then
    LOCK_HOLDER='another setup that is just starting'
    return 1
  fi
  rm -rf "$d"
  if mkdir "$d" 2>/dev/null; then
    echo "$$" >"$d/pid"
    LUMEN_LOCKED=1
    return 0
  fi
  LOCK_HOLDER=unknown
  return 1
}

lock_release() {
  [ "$LUMEN_LOCKED" = 1 ] || return 0
  rm -rf "$LUMEN_STATE_DIR/lock"
  LUMEN_LOCKED=0
}

# ---------------------------------------------------------------- secrets

# redact: removes anything that looks like a secret from log lines before they are shown.
redact() {
  sed -E \
    -e 's#((postgres|postgresql|jdbc:postgresql|mysql|redis)://)[^[:space:]"]*#\1<removed>#g' \
    -e 's/((TOKEN|Token|token|SECRET|Secret|secret|PASSWORD|Password|password|PASSWD|KEY|Key|_key|JWT)[A-Za-z_]*["]?[[:space:]]*[=:][[:space:]]*["]?)[^[:space:]",}]+/\1<removed>/g' \
    -e 's/(Bearer|bearer)[[:space:]]+[^[:space:]]+/\1 <removed>/g' \
    -e 's/(generated security password:)[[:space:]]*[^[:space:]]+/\1 <removed>/g' \
    -e 's/[A-Za-z0-9+_=-]{32,}/<removed>/g'
}

# Values of a settings key, for comparisons inside the script only. Never print what these return.
# ai-service/.env is a dotenv file (the last line wins, " #" starts a comment, quotes are removed);
# backend/.env is read as a Java properties file (the whole rest of the line is the value).
env_value() { # <file> <KEY>  (dotenv)
  [ -f "$1" ] || return 1
  awk -v k="$2" '
    { sub(/\r$/, "") }
    index($0, k "=") == 1 {
      v = substr($0, length(k) + 2); found = 1
      if (v ~ /^"/) { sub(/^"/, "", v); sub(/".*$/, "", v) }
      else if (v ~ /^\047/) { sub(/^\047/, "", v); sub(/\047.*$/, "", v) }
      else { sub(/[[:space:]]+#.*$/, "", v); sub(/[[:space:]]+$/, "", v) }
    }
    END { if (!found) exit 1; print v }' "$1"
}

env_value_props() { # <file> <KEY>  (Java properties: last line wins, leading spaces trimmed)
  [ -f "$1" ] || return 1
  awk -v k="$2" '
    { sub(/\r$/, "") }
    match($0, "^[[:space:]]*" k "[[:space:]]*[=:]") { v = substr($0, RLENGTH + 1); sub(/^[[:space:]]+/, "", v); sub(/[[:space:]]+$/, "", v); found = 1 }
    END { if (!found) exit 1; print v }' "$1"
}

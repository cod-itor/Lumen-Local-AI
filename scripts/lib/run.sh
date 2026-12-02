# Starting, watching and stopping Lumen's parts. Only what this run started is ever stopped, and nothing here
# can download: uv runs frozen and offline, the website and the jar are started directly, compose never pulls.

RUN_FILE=$(state_file run/started)
BACKEND_MEMORY=${LUMEN_BACKEND_MEMORY:-1g}
AI_WAIT=${LUMEN_AI_WAIT:-240} BACKEND_WAIT=${LUMEN_BACKEND_WAIT:-180} WEB_WAIT=${LUMEN_WEB_WAIT:-90} DB_WAIT=${LUMEN_DB_WAIT:-90}

# The environment Lumen's own programs get: no shell variable that the services also read, localhost never proxied,
# and never an OLLAMA_ORIGINS from the shell.
clean_env_args() {
  local v
  CLEAN_ENV=(-u OLLAMA_ORIGINS)
  for v in $(hazard_vars_set); do CLEAN_ENV+=(-u "$v"); done
  CLEAN_ENV+=("NO_PROXY=localhost,127.0.0.1,::1${NO_PROXY:+,$NO_PROXY}" "no_proxy=localhost,127.0.0.1,::1${no_proxy:+,$no_proxy}")
}

lumen_compose() {
  [ -n "${CLEAN_ENV+x}" ] || clean_env_args
  env -u COMPOSE_PROJECT_NAME -u COMPOSE_FILE -u COMPOSE_PROFILES "${CLEAN_ENV[@]}" \
    docker compose --project-directory "$LUMEN_ROOT" -f "$LUMEN_ROOT/docker-compose.yml" "$@"
}

# ------------------------------------------------------------------ the record of what this run started

pid_start_time() { ps -o lstart= -p "$1" 2>/dev/null | awk '{ $1 = $1; gsub(/ /, "_"); print }'; }

started_add() { # pid <pid> <name> | container <service> | app <name> | owner <pid>
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  mkdir -p "$(dirname "$RUN_FILE")"
  case $1 in
    pid | owner) printf '%s %s %s %s\n' "$1" "$2" "${3:--}" "$(pid_start_time "$2")" >>"$RUN_FILE" ;;
    *) printf '%s %s\n' "$1" "$2" >>"$RUN_FILE" ;;
  esac
}

# Parts are recorded by a short id (no spaces); this is the name shown to the person
part_title() { case $1 in ai-service) echo "AI service" ;; frontend) echo website ;; ollama) echo "Ollama server" ;; *) echo "$1" ;; esac; }

# pid_ours <pid> <start time>: still the very process we started (a reused pid has another start time)
pid_ours() { [ -n "$2" ] && [ "$(pid_start_time "$1")" = "$2" ]; }

pid_tree() { # <pid>: the pid and every descendant
  local p
  echo "$1"
  for p in $(pgrep -P "$1" 2>/dev/null); do pid_tree "$p"; done
}

run_owner() { # prints the pid of the start.sh that owns the record, when it still runs
  local kind pid name st
  [ -f "$RUN_FILE" ] || return 1
  while read -r kind pid name st; do
    [ "$kind" = owner ] && pid_ours "$pid" "$st" && { echo "$pid"; return 0; }
  done <"$RUN_FILE"
  return 1
}

recorded_pid() { # <name>: pid of a part this run started, when it still runs
  local kind pid name st
  [ -f "$RUN_FILE" ] || return 1
  while read -r kind pid name st; do
    [ "$kind" = pid ] && [ "$name" = "$1" ] && pid_ours "$pid" "$st" && { echo "$pid"; return 0; }
  done <"$RUN_FILE"
  return 1
}

# start_bg <id> <log> <dir> <command…>: starts a part in the background, its output in its own log
# (the previous run's log is kept as <name>.1.log), and records it
start_bg() {
  local name=$1 log=$2 dir=$3 pid
  shift 3
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    printf '    [dry run] in %s: %s\n' "${dir#"$LUMEN_ROOT"/}" "$*"
    return 0
  fi
  [ -n "${CLEAN_ENV+x}" ] || clean_env_args
  mkdir -p "$(dirname "$log")"
  [ -f "$log" ] && mv -f "$log" "${log%.log}.1.log"
  (cd "$dir" && exec env "${CLEAN_ENV[@]}" "$@") >"$log" 2>&1 </dev/null &
  pid=$!
  started_add pid "$pid" "$name"
}

# stop_pid <pid> <start time> <label>: TERM to the part and its children, 15 s, then KILL; only our own pids
stop_pid() {
  local pid=$1 st=$2 label=$3 tree p i=0 alive=''
  pid_ours "$pid" "$st" || return 0
  tree=$(pid_tree "$pid")
  kill -TERM $tree 2>/dev/null
  while [ "$i" -lt 150 ]; do
    alive=''
    for p in $tree; do kill -0 "$p" 2>/dev/null && alive="$alive $p"; done
    [ -z "$alive" ] && { line_ok "stopped $label"; return 0; }
    sleep 0.1
    i=$((i + 1))
  done
  kill -KILL $alive 2>/dev/null
  line_warn "stopped $label (it did not stop within 15 seconds, so it was ended)"
}

# stop_recorded: stops, newest first, everything this run recorded; leaves the apps running and says so
stop_recorded() {
  local kind id name st apps=''
  [ -f "$RUN_FILE" ] || return 0
  [ -n "${CLEAN_ENV+x}" ] || clean_env_args
  awk '{ l[NR] = $0 } END { for (i = NR; i > 0; i--) print l[i] }' "$RUN_FILE" | while read -r kind id name st; do
    case $kind in
      pid) stop_pid "$id" "$st" "$(part_title "$name")" ;;
      container)
        if [ "$LUMEN_DRY_RUN" = 1 ]; then printf '    [dry run] docker compose stop %s\n' "$id"
        elif lumen_compose stop "$id" >/dev/null 2>&1; then line_ok "stopped the $id container (its data stays)"
        else line_warn "could not stop the $id container; Docker may be closed already"; fi ;;
    esac
  done
  while read -r kind id; do [ "$kind" = app ] && apps="$apps, $id"; done <"$RUN_FILE"   # an app name may have spaces
  [ -n "$apps" ] && line_info "left running:${apps#,} (other programs may use them; quit them from the menu bar if you want)"
  rm -f "$RUN_FILE"
}

# ------------------------------------------------------------------ checks

ai_health() { # the AI service's /health body; the token goes to curl on stdin, never on the command line
  local tok
  tok=$(env_value "$ENV_AI" INTERNAL_TOKEN) || return 1
  printf 'header = "X-Internal-Token: %s"\n' "$tok" | curl -s -m 5 -K - http://127.0.0.1:8001/health 2>/dev/null
}

http_code() { curl -s -m 5 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null; }

part_answers() { # <part>: the part answers as Lumen's (not some other program on the port)
  case $1 in
    ai) ai_health | grep -q '"status"' ;;
    backend) curl -s -m 5 http://127.0.0.1:8080/actuator/health 2>/dev/null | grep -q '"status":"UP"' ;;
    web) [ "$(http_code http://127.0.0.1:3000/login)" = 200 ] ;;
    db) [ "$(docker inspect -f '{{.State.Health.Status}}' "$(lumen_compose ps -q postgres 2>/dev/null)" 2>/dev/null)" = healthy ] ;;
    search) [ "$(http_code http://127.0.0.1:8888/healthz)" = 200 ] || [ "$(http_code http://127.0.0.1:8888/)" = 200 ] ;;
    ollama) ollama_up ;;
  esac
}

port_is_ours() { # <port> <pid>: the port is held by that pid or one of its children
  local owner
  owner=$(port_owner "$1")
  owner=${owner%% *}
  [ -n "$owner" ] && pid_tree "$2" | grep -qx "$owner"
}

# wait_part <part> <seconds> <name in record>: waits until the part answers; fails early when the process ends
wait_part() {
  local part=$1 limit=$2 name=$3 i=0 pid
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  while [ "$i" -lt "$limit" ]; do
    if [ -n "$name" ]; then
      pid=$(recorded_pid "$name") || return 2   # it ended
    fi
    part_answers "$part" && return 0
    sleep 1
    i=$((i + 1))
    [ $((i % 30)) -eq 0 ] && say "    still starting ($i s)…"
  done
  return 1
}

# show_log_tail <log> [lines]: the last lines, with anything that looks like a secret removed
show_log_tail() {
  [ -f "$1" ] || return 0
  say "    Last lines of ${1#"$LUMEN_ROOT"/} (secrets removed):"
  tail -n "${2:-15}" "$1" | redact | cut -c1-220 | sed 's/^/      /'
}

# diagnose <part id> <log>: the cause and its solution from known log lines
diagnose() {
  local part=$1 log=$2
  DIAG_CODE='' DIAG_WHY='' DIAG_DO=''
  [ -f "$log" ] || return 0
  if grep -qiE 'address already in use|EADDRINUSE|Port [0-9]+ was already in use' "$log"; then
    DIAG_CODE=LUMEN-PORT-TAKEN DIAG_WHY="Another program took the port while Lumen was starting." DIAG_DO="Stop that program (./start.sh --status shows who holds which port), then run ./start.sh again."
  elif grep -qE 'RulesInvalid|missing YAML front matter' "$log"; then
    DIAG_CODE=LUMEN-RULES-INVALID DIAG_WHY="A file in rules/ does not pass the AI service's checks." DIAG_DO="Undo the change (git checkout -- rules/), or run ./setup.sh to see which file."
  elif grep -qE 'ModuleNotFoundError|No module named|ImportError' "$log"; then
    DIAG_CODE=LUMEN-VENV-BROKEN DIAG_WHY="The AI service's Python libraries are incomplete." DIAG_DO="Run ./setup.sh; it repairs them."
  elif grep -qE 'internal_token|ValidationError' "$log" && [ "$part" = ai-service ]; then
    DIAG_CODE=LUMEN-ENV-BAD-VALUE DIAG_WHY="A value in ai-service/.env is missing or has the wrong kind." DIAG_DO="Run ./setup.sh; it names the setting."
  elif grep -qE 'password authentication failed' "$log"; then
    DIAG_CODE=LUMEN-DB-PASSWORD DIAG_WHY="The database was made with another password than the one in backend/.env (a database keeps its first password)." \
      DIAG_DO="Put the first password back as DB_PASSWORD in backend/.env, or ask in the project how to reset the local database (that deletes its accounts and chats)."
  elif grep -qiE 'flyway.*(checksum|validate failed|failed migration)|Migration .* failed' "$log"; then
    DIAG_CODE=LUMEN-DB-MIGRATION DIAG_WHY="The database's tables do not match this version of the backend (a migration failed or was changed)." \
      DIAG_DO="Get the matching version of Lumen (git pull), then run ./start.sh again. The data is kept."
  elif grep -qE 'Connection to .*5433 refused|Connection refused.*5433|PSQLException.*Connection' "$log"; then
    DIAG_CODE=LUMEN-DB-DOWN DIAG_WHY="The database did not answer." DIAG_DO="Make sure Docker runs (docker compose ps should show postgres), then run ./start.sh again."
  elif grep -qE 'UnsupportedClassVersionError' "$log"; then
    DIAG_CODE=LUMEN-TOOL-JAVA DIAG_WHY="The Java that ran the backend is older than 21." DIAG_DO="Run ./setup.sh; it finds or installs Java 21."
  elif grep -qE 'OutOfMemoryError' "$log"; then
    DIAG_CODE=LUMEN-BACKEND-MEMORY DIAG_WHY="The backend ran out of its memory limit ($BACKEND_MEMORY)." DIAG_DO="Start with more: LUMEN_BACKEND_MEMORY=2g ./start.sh"
  elif grep -qE 'Could not find a production build|ENOENT.*\.next' "$log"; then
    DIAG_CODE=LUMEN-BUILD-MISSING DIAG_WHY="The website build is missing or incomplete." DIAG_DO="Run ./setup.sh; it builds the website again."
  elif grep -qiE 'ollama.*(connect|refused)|MODEL_UNAVAILABLE' "$log"; then
    DIAG_CODE=LUMEN-OLLAMA-NOT-RUNNING DIAG_WHY="The AI service could not reach Ollama while starting." DIAG_DO="Open Ollama, then run ./start.sh again."
  fi
}

# ------------------------------------------------------------------ builds start.sh may redo (offline only)

rebuild_website() { # 0 rebuilt, 1 failed (old build restored when there was one), 2 offline (nothing tried)
  local log old=frontend/.next.lumen-old
  log=$(state_file logs/website-build.log)
  if [ "$(curl -s -m 4 -o /dev/null -w '%{http_code}' https://fonts.googleapis.com/ 2>/dev/null)" = 000 ] && [ -z "${LUMEN_FAKE_ONLINE:-}" ]; then
    return 2
  fi
  say "  The website build is older than the code: rebuilding it now (1 to 3 minutes, nothing is installed)…"
  [ "$LUMEN_DRY_RUN" = 1 ] && { printf '    [dry run] next build\n'; return 0; }
  rm -rf "$old"
  [ -d frontend/.next ] && mv frontend/.next "$old"
  mkdir -p "$(dirname "$log")"
  stamp_begin frontend
  if (cd frontend && env -u NEXT_PUBLIC_LUMEN_DEMO -u NODE_ENV "${CLEAN_ENV[@]}" PATH="$(dirname "$S_NODE"):$PATH" ./node_modules/.bin/next build) >"$log" 2>&1; then
    rm -rf "$old"
    stamp_commit frontend
    return 0
  fi
  stamp_drop frontend
  rm -rf frontend/.next
  [ -d "$old" ] && mv "$old" frontend/.next
  grep -qiE 'fetch.*font|fonts\.(googleapis|gstatic)|ENOTFOUND|getaddrinfo' "$log" && return 2
  return 1
}

# build_error <log>: the first error line of a failed build, shortened and with secrets removed
build_error() {
  local l
  l=$(grep -m 1 -E '(^|[^A-Za-z])(error|ERROR|Error)([ :]|$)' "$1" 2>/dev/null | redact | sed -E 's/^[[:space:]]+//' | cut -c1-200)
  printf '%s' "${l:-see the log}"
}

rebuild_backend() { # 0 rebuilt, 1 failed (old jar kept), 2 needs the internet
  local log
  log=$(state_file logs/backend-build.log)
  say "  The backend build is older than the code: rebuilding it now (about 1 minute, nothing is installed)…"
  [ "$LUMEN_DRY_RUN" = 1 ] && { printf '    [dry run] sh ./mvnw -o -q -DskipTests package\n'; return 0; }
  mkdir -p "$(dirname "$log")"
  stamp_begin backend
  if (cd backend && env "${CLEAN_ENV[@]}" JAVA_HOME="$S_JAVA_HOME" sh ./mvnw -o -q -DskipTests package) >"$log" 2>&1; then
    stamp_commit backend
    return 0
  fi
  stamp_drop backend
  grep -qE 'offline mode|Cannot access .* in offline|could not be resolved' "$log" && return 2
  return 1
}

# ------------------------------------------------------------------ status

status_main() {
  local p part owner rec
  title "Lumen status"
  for p in 3000 8080 8001 5433 8888 11434; do
    owner=$(port_owner "$p")
    case $p in 3000) part=web ;; 8080) part=backend ;; 8001) part=ai ;; 5433) part=db ;; 8888) part=search ;; 11434) part=ollama ;; esac
    if [ -z "$owner" ]; then
      line_info "$(printf '%-11s port %-6s not running' "$(port_label "$p")" "$p")"
    elif part_answers "$part"; then
      line_ok "$(printf '%-11s port %-6s running (%s, pid %s)' "$(port_label "$p")" "$p" "${owner#* }" "${owner%% *}")"
    else
      line_warn "$(printf '%-11s port %-6s taken by %s (pid %s), which does not answer as Lumen' "$(port_label "$p")" "$p" "${owner#* }" "${owner%% *}")"
    fi
  done
  if rec=$(run_owner); then
    say ""
    say "  Started by ./start.sh (pid $rec). Stop it with Ctrl+C there, or here with: ./start.sh --stop"
  elif [ -f "$RUN_FILE" ]; then
    say ""
    say "  A ./start.sh ended without stopping everything it started. To stop the rest: ./start.sh --stop"
  fi
  [ "$(http_code http://127.0.0.1:3000/login)" = 200 ] && say "  Address: $LUMEN_ADDRESS"
  return 0
}

# ------------------------------------------------------------------ stop from another terminal

stop_main() {
  local owner i=0
  if owner=$(run_owner); then
    say "Stopping the Lumen that ./start.sh (pid $owner) started…"
    kill -TERM "$owner" 2>/dev/null
    while kill -0 "$owner" 2>/dev/null && [ "$i" -lt 300 ]; do sleep 0.1; i=$((i + 1)); done
    kill -0 "$owner" 2>/dev/null || { say "Stopped."; return 0; }
  fi
  if [ -f "$RUN_FILE" ]; then
    say "Stopping what ./start.sh started…"
    stop_recorded
    say "Stopped."
  else
    say "Nothing to stop: no ./start.sh of this Lumen folder has anything running."
    say "(Parts started another way, for example by hand, are never stopped by this script.)"
  fi
}

# ------------------------------------------------------------------ watch while running

W_SEEN=' '
warn_once() { # <code> <text> [key, default the code]: prints a watch problem once, until it clears
  local key=${3:-$1}
  case $W_SEEN in *" $key "*) return 0 ;; esac
  W_SEEN="$W_SEEN$key "
  printf '\n'
  line_warn "$(date '+%H:%M') $1  $2"
}

clear_once() { # <code> <text when it clears>
  case $W_SEEN in *" $1 "*) W_SEEN=${W_SEEN/ $1 / }; line_ok "$(date '+%H:%M') $2" ;; esac
}

free_mem_pct() {
  if [ -n "${LUMEN_FAKE_FREE_PCT:-}" ]; then echo "$LUMEN_FAKE_FREE_PCT"
  elif [ "$S_OS" = Darwin ]; then memory_pressure 2>/dev/null | awk -F': ' '/free percentage/ { gsub(/%/, "", $2); print $2 + 0 }'
  else awk '/^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 } END { if (t) print int(a * 100 / t) }' /proc/meminfo; fi
}

watch_loop() {
  local t=0 h0 h kind pid name st pct free log need_ollama=$1 need_search=$2 every=${LUMEN_WATCH_SECONDS:-10}
  h0=$(block_hash)
  while :; do
    sleep "$every" &
    wait $! 2>/dev/null
    t=$((t + every))
    while read -r kind pid name st; do
      [ "$kind" = pid ] || continue
      if ! pid_ours "$pid" "$st"; then
        log="$LUMEN_LOG_DIR/$name.log"
        case $W_SEEN in *" PART-$name "*) continue ;; esac
        warn_once LUMEN-PART-STOPPED "The $(part_title "$name") stopped unexpectedly." "PART-$name"
        show_log_tail "$log" 10
        diagnose "$name" "$log"
        [ -n "$DIAG_CODE" ] && say "    $DIAG_CODE  $DIAG_WHY" && say "    Do: $DIAG_DO"
        say "    Press Ctrl+C, then run ./start.sh again."
      fi
    done <"$RUN_FILE"
    h=$(block_hash)
    [ "$h" != "$h0" ] && warn_once LUMEN-RESTART-NEEDED "Feature choices changed. Restart Lumen: press Ctrl+C, then ./start.sh"
    [ $((t % (every * 3))) -eq 0 ] || continue   # the slower checks every third round (30 s)
    pct=$(free_mem_pct)
    if [ -n "$pct" ] && [ "$pct" -lt 10 ]; then
      warn_once LUMEN-MEM-LOW-NOW "Memory is almost full ($pct % free). Answers slow down and the computer may stall: close other apps or browser tabs."
    elif [ -n "$pct" ] && [ "$pct" -ge 20 ]; then
      clear_once LUMEN-MEM-LOW-NOW "Memory is fine again ($pct % free)."
    fi
    free=$(disk_free_mb "$LUMEN_ROOT")
    if [ "$free" -lt 2048 ]; then
      warn_once LUMEN-DISK-CRITICAL "Only $(mb_to_gb "$free") GB of disk is left. Uploads and the database stop working when it is full: free space now."
    elif [ "$free" -lt 5120 ]; then
      warn_once LUMEN-DISK-LOW-NOW "The disk is getting full ($(mb_to_gb "$free") GB left). Free some space soon."
    fi
    if docker_up; then clear_once LUMEN-DOCKER-GONE "Docker answers again; the database comes back by itself."
    else warn_once LUMEN-DOCKER-GONE "Docker is not running, so the database and Web search cannot be used. Open Docker Desktop again."; fi
    if [ "$need_ollama" = 1 ]; then
      if ollama_up; then clear_once LUMEN-OLLAMA-GONE "Ollama answers again."
      else warn_once LUMEN-OLLAMA-GONE "${OLLAMA_USERS:-Chat with the built-in model, Documents and Web search} cannot be used right now because Ollama is not running. Open Ollama again (or press Ctrl+C and run ./start.sh in the Lumen folder)."; fi
    fi
    if [ "$need_search" = 1 ] && docker_up; then
      if part_answers search; then clear_once LUMEN-SEARCH-GONE "The search service answers again."
      else warn_once LUMEN-SEARCH-GONE "Web search cannot be used right now because the search service is not running. Press Ctrl+C and run ./start.sh in the Lumen folder."; fi
    fi
    [ -n "${LUMEN_WATCH_ROUNDS:-}" ] && [ "$t" -ge $((LUMEN_WATCH_ROUNDS * every)) ] && return 0
  done
}

# ------------------------------------------------------------------ start

lumen_port() { case " ${S_PORTS_LUMEN:-} " in *" $1 "*) return 0 ;; esac; return 1; }

closing_lines() {
  say ""
  say "  Lumen:          $LUMEN_ADDRESS"
  say "  To stop it:     press Ctrl+C in this window (or run ./start.sh --stop in another one)"
  say "  To add a feature later: ./setup.sh"
}

START_CLEANED=0
start_cleanup() { # stops what this run started (once), releases the lock
  [ "$START_CLEANED" = 1 ] && return 0
  START_CLEANED=1
  trap - INT TERM HUP
  if [ -f "$RUN_FILE" ] && grep -qvE '^owner ' "$RUN_FILE" 2>/dev/null; then
    say ""
    say "Stopping Lumen (only what this ./start.sh started)…"
    stop_recorded
  fi
  rm -f "$RUN_FILE"
  lock_release
}

start_fail() { # <part id> <log> <code> <what>
  diagnose "$1" "$2"
  problem fix "${DIAG_CODE:-$3}" "$4" "${DIAG_WHY:-The log below shows why.}" "${DIAG_DO:-Fix what the log says, then run ./start.sh again. If it is unclear, run ./setup.sh: it checks everything again.}"
  print_problem $((${#P_CODE[@]} - 1))
  show_log_tail "$2"
  start_cleanup
  say ""
  say "Lumen was not started."
  exit 1
}

# start_part <id> <port> <wait> <dir> <answer check> <command…>: its log is logs/<id>.log
start_part() {
  local id=$1 port=$2 limit=$3 dir=$4 check=$5 rc pid name log
  shift 5
  name=$(part_title "$id") log="$LUMEN_LOG_DIR/$id.log"
  say "  Starting the ${name}…"
  start_bg "$id" "$log" "$dir" "$@"
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  wait_part "$check" "$limit" "$id"
  rc=$?
  [ "$rc" = 2 ] && start_fail "$id" "$log" "LUMEN-START-$(printf '%s' "$name" | tr '[:lower:] ' '[:upper:]-')" "The $name stopped while starting."
  [ "$rc" = 1 ] && start_fail "$id" "$log" "LUMEN-START-TIMEOUT" "The $name did not answer within $limit seconds."
  pid=$(recorded_pid "$id")
  if ! port_is_ours "$port" "$pid"; then
    start_fail "$id" "$log" "LUMEN-PORT-$port" "Port $port is answered by another program, not by the $name this run started."
  fi
  line_ok "$name is running"
}

# ollama_users <legacy 0|1>: the chosen features that need Ollama, for the "not running" message
ollama_users() {
  local f out=''
  for f in chat_builtin documents web; do
    { [ "$1" = 1 ] || chosen_has "$f"; } && out="$out, $(feat_name "$f")"
  done
  out=${out#, }
  case $out in *,*) out="${out%, *} and ${out##*, }" ;; esac
  printf '%s' "$out"
}

# first_run_setup: start.sh on a computer where setup never ran. On a terminal it runs ./setup.sh, then starts
# again with what was chosen; without one it asks nothing and stops. --check only says so.
first_run_setup() {
  local rc args=(--no-start)
  if [ "${OPT_CHECK:-0}" = 1 ]; then
    print_problems stop fix
    say ""
    say "Result: Lumen has not been set up on this computer yet. Next: ./setup.sh (on a terminal, ./start.sh runs it for you)"
    return 1
  fi
  if ! can_ask; then
    say ""
    line_bad "LUMEN-NEEDS-SETUP  Lumen has not been set up on this computer yet."
    say "      Why:  Setup asks which features to install, and there is no keyboard here to answer (a script, a pipe or CI)."
    say "      Do:   Run ./setup.sh in a terminal (or ./setup.sh --yes for the recommended choice without questions), then ./start.sh"
    say ""
    say "Lumen was not started."
    return 1
  fi
  say ""
  say "Lumen has not been set up on this computer yet, starting setup"
  [ "${LUMEN_NO_COLOR:-0}" = 1 ] && args+=(--no-color)
  [ "$LUMEN_DRY_RUN" = 1 ] && args+=(--dry-run)
  bash "$LUMEN_ROOT/setup.sh" "${args[@]}"
  rc=$?
  [ "$LUMEN_DRY_RUN" = 1 ] && return "$rc"
  if [ "$rc" != 0 ] || ! state_get choices features >/dev/null 2>&1; then
    say ""
    say "Setup did not finish, so Lumen was not started (nothing was started)."
    say "  Next: ./setup.sh (it repeats only what is missing), then ./start.sh"
    return 1
  fi
  say ""
  say "Setup is done. Starting Lumen…"
  exec bash "$LUMEN_ROOT/start.sh" ${START_ARGS[@]+"${START_ARGS[@]}"} --no-setup
}

# start_check_report <need_ollama> <need_search>: what ./start.sh would do now, without doing it (start.sh --check)
start_check_report() {
  local s
  title "Lumen start check (nothing is changed)"
  case $S_FRONT_BUILD in
    current) row ok Website "built, matches the code" ;;
    stale) row warn Website "older than the code: start rebuilds it (1 to 3 minutes; needs the internet once for fonts)" ;;
    *) row bad Website "not built" ;;
  esac
  case $S_JAR in
    current) row ok Backend "built, matches the code" ;;
    stale) row warn Backend "older than the code: start rebuilds it (about 1 minute, offline)" ;;
    *) row bad Backend "not built" ;;
  esac
  row info Starts "database$([ "$2" = 1 ] && echo ', search')$([ "$1" = 1 ] && echo ', Ollama'), AI service, backend, website"
  print_problems stop fix
  for s in ${P_LEVEL[@]+"${!P_LEVEL[@]}"}; do
    [ "${P_LEVEL[$s]}" = warn ] && case ${P_CODE[$s]} in LUMEN-NOT-RECORDED | LUMEN-MODEL-* | LUMEN-SEARCH-MISSING | LUMEN-SEARCH-SETTINGS-OLD | LUMEN-MEM-* | LUMEN-SWAP-HEAVY) print_problem "$s" ;; esac
  done
  say ""
  if [ "$(problem_count stop)" -gt 0 ] || [ "$(problem_count fix)" -gt 0 ]; then
    say "Result: ./start.sh would not start Lumen now: fix the problems marked $M_BAD above first."
    return 1
  fi
  say "Result: ./start.sh can start Lumen. Next: ./start.sh"
  return 0
}

start_main() {
  local need_ollama=0 need_search=0 choices services before s rc legacy=0 c log
  say "Lumen start: checking (a few seconds)…"
  problems_reset
  scan_computer
  scan_shell_env
  scan_tools
  scan_lumen quick
  scan_ports fix
  # Already running?
  if lumen_port 3000 && lumen_port 8080 && lumen_port 8001; then
    if c=$(run_owner); then say "Lumen is already running (started by ./start.sh, pid $c)."
    else say "Lumen is already running (started outside ./start.sh, which therefore never stops it)."; fi
    say "  Open: $LUMEN_ADDRESS"
    say "  Stop: Ctrl+C in the window where ./start.sh runs, or ./start.sh --stop"
    return 0
  fi
  for c in 3000 8080 8001; do
    lumen_port "$c" && problem fix LUMEN-PARTLY-RUNNING "Parts of Lumen are already running (port $c: $(port_label "$c"))." \
      "An earlier start was not stopped completely, or a part was started by hand." \
      "Stop them first: ./start.sh --stop (it only stops what ./start.sh started; stop parts started by hand where you started them)."
  done
  # What was chosen in setup
  if choices=$(state_get choices features) && [ -n "$choices" ]; then
    CHOSEN=$(printf '%s' "$choices" | tr ',' ' ')
    c=$(state_get choices chat_model) && [ -n "$c" ] && CHAT_MODEL=$c
  else
    legacy=1
    problem warn LUMEN-NOT-RECORDED "Setup's choices are not recorded in this folder." \
      "Lumen was installed by an older setup.sh, or .lumen/ was deleted." "Nothing to do now: start.sh starts what is installed. Run ./setup.sh once to record your choices."
  fi
  if [ "$legacy" = 1 ]; then
    { [ -n "${S_OLLAMA:-}" ] || [ "${S_OLLAMA_APP:-0}" = 1 ] || [ -n "${S_OLLAMA_SERVER_VER:-}" ]; } && need_ollama=1
    [ "${S_IMG_SEARCH:-unknown}" != missing ] && need_search=1
  else
    { chosen_has chat_builtin || chosen_has documents || chosen_has web; } && need_ollama=1
    chosen_has web && need_search=1
  fi
  # What must be there
  if [ "$S_ENV_AI" != ok ] || [ "$S_ENV_BACK" != ok ] || [ "$S_ENV_FRONT" != ok ] || [ "$S_VENV" = missing ] ||
     [ "$S_NODE_MODULES" = missing ] || [ "$S_FRONT_BUILD" = missing ] || [ "$S_JAR" = missing ]; then
    problem fix LUMEN-NOT-SET-UP "Lumen is not set up in this folder yet (settings, libraries or builds are missing)." \
      "start.sh only starts what setup installed; it never downloads." "Run ./setup.sh first."
  fi
  [ "$S_VENV" = stale ] || [ "$S_VENV" = broken ] || [ "$S_NODE_MODULES" = stale ] && problem fix LUMEN-LIBS-CHANGED \
    "Lumen's libraries changed since setup (a new version was pulled, or the folder was moved)." "start.sh never downloads, so it cannot update them." \
    "Run ./setup.sh; it updates only what changed."
  [ "$S_JAR" = broken ] && problem fix LUMEN-BUILD-MISSING "The backend build is incomplete." "A build was cut off." "Run ./setup.sh; it builds it again."
  [ "${S_IMG_DB:-unknown}" = missing ] && problem fix LUMEN-NOT-SET-UP "The database's Docker image is not downloaded." \
    "start.sh only starts what setup installed; it never downloads." "Run ./setup.sh first."
  [ "$need_search" = 1 ] && [ "${S_IMG_SEARCH:-unknown}" = missing ] && [ "$legacy" = 0 ] && problem warn LUMEN-SEARCH-MISSING \
    "Web search is chosen, but its Docker image is not downloaded." "Web search stays off until it is." "Run ./setup.sh with Web search ticked."
  if [ "$need_ollama" = 1 ] && [ -n "${S_OLLAMA_LIST+x}" ] && [ "$legacy" = 0 ]; then
    chosen_has chat_builtin && ! ollama_has "$CHAT_MODEL" && problem warn LUMEN-MODEL-MISSING "The chat model $CHAT_MODEL is not in Ollama." \
      "Chat with the built-in model stays off until it is." "Run ./setup.sh with Chat with the built-in model ticked."
    chosen_has documents && ! ollama_has "$EMBED_MODEL" && problem warn LUMEN-MODEL-MISSING-EMBED "The model $EMBED_MODEL is not in Ollama." \
      "Documents and Web search stay off until it is." "Run ./setup.sh with Documents ticked."
  fi
  # Problems that do not block a start: start opens Docker itself, and a tool nothing chosen needs is not missing
  problem_drop LUMEN-DOCKER-NEVER-OPENED
  [ "$need_ollama" = 0 ] && problem_drop LUMEN-TOOL-OLLAMA
  [ "$S_JAR" = current ] && problem_drop LUMEN-JAVA-NO-JDK
  # Setup never ran here (no record of it, and what it makes is missing): setup runs first. A record that exists,
  # or an older install with everything in place, keeps the messages below.
  if [ "$legacy" = 1 ] && has_problem LUMEN-NOT-SET-UP && [ "${OPT_NO_SETUP:-0}" != 1 ] && [ "$(problem_count stop)" = 0 ]; then
    first_run_setup
    return $?
  fi
  [ "${OPT_CHECK:-0}" = 1 ] && { start_check_report "$need_ollama" "$need_search"; return $?; }
  if [ "$(problem_count stop)" -gt 0 ] || [ "$(problem_count fix)" -gt 0 ]; then
    print_problems stop fix
    for s in ${P_LEVEL[@]+"${!P_LEVEL[@]}"}; do [ "${P_LEVEL[$s]}" = warn ] && case ${P_CODE[$s]} in LUMEN-NOT-RECORDED | LUMEN-MODEL-* | LUMEN-SEARCH-MISSING | LUMEN-SEARCH-SETTINGS-OLD) print_problem "$s" ;; esac; done
    say ""
    say "Lumen was not started."
    return 1
  fi
  for s in ${P_LEVEL[@]+"${!P_LEVEL[@]}"}; do
    case ${P_CODE[$s]} in LUMEN-NOT-RECORDED | LUMEN-MODEL-* | LUMEN-SEARCH-MISSING | LUMEN-SEARCH-SETTINGS-OLD | LUMEN-MEM-* | LUMEN-SWAP-HEAVY | LUMEN-ENV-OLLAMA-ORIGINS) print_problem "$s" ;; esac
  done
  if ! lock_take; then
    say "./setup.sh or another ./start.sh is busy in this folder (pid ${LOCK_HOLDER:-?}). Wait for it to finish, then run ./start.sh again."
    return 1
  fi
  clean_env_args
  trap 'start_cleanup; exit 130' INT
  trap 'start_cleanup; exit 143' TERM
  trap 'start_cleanup; exit 129' HUP
  trap 'say ""; say "  Ctrl+Z would pause Lumen in the background. Use Ctrl+C to stop it."' TSTP
  [ -f "$RUN_FILE" ] && rm -f "$RUN_FILE"
  started_add owner $$

  # Builds that are older than the code (offline rebuild, after saying so). A build that fails never leaves the person
  # with nothing: the previous build is kept and started, with a warning naming the error (no question, so this also
  # works without a terminal). Only when there is no previous build does start stop.
  if [ "$S_FRONT_BUILD" = stale ]; then
    rebuild_website
    rc=$?
    if [ "$rc" = 0 ]; then line_ok "Website rebuilt"
    else
      log=$(state_file logs/website-build.log)
      if [ "$rc" = 2 ]; then
        problem warn LUMEN-BUILD-OFFLINE "The website needs rebuilding, and that needs the internet once (it fetches its fonts)." \
          "The code changed since the last build, and this computer is offline." "Connect to the internet and restart Lumen (it tries the build again)."
      else
        problem warn LUMEN-BUILD-FAILED "The website could not be rebuilt: $(build_error "$log")" \
          "The code changed since the last build and does not build now (or it was being edited during the build)." \
          "See the whole error: tail -n 40 \"$log\". Fix it, then restart Lumen (it tries the build again)."
      fi
      print_problem $((${#P_CODE[@]} - 1))
      if [ -f frontend/.next/BUILD_ID ]; then
        line_warn "Starting the previous version of the website (built before the latest changes)."
      else
        start_cleanup; say "There is no previous website build to start instead. Lumen was not started."; return 1
      fi
    fi
  fi
  if [ "$S_JAR" = stale ]; then
    rebuild_backend
    rc=$?
    if [ "$rc" = 0 ]; then line_ok "Backend rebuilt"
    else
      log=$(state_file logs/backend-build.log)
      if [ "$rc" = 2 ]; then
        problem warn LUMEN-BUILD-OFFLINE-BACKEND "The backend needs rebuilding, and that needs the internet once (new libraries)." \
          "The code changed since the last build." "Connect to the internet and run ./setup.sh."
      else
        problem warn LUMEN-BUILD-FAILED-BACKEND "The backend could not be rebuilt: $(build_error "$log")" \
          "The code changed since the last build and does not build now (or it was being edited during the build)." \
          "See the whole error: tail -n 40 \"$log\". Fix it, then restart Lumen (it tries the build again)."
      fi
      print_problem $((${#P_CODE[@]} - 1))
      if [ -f "$S_JAR_PATH" ]; then
        line_warn "Starting the previous version of the backend (built before the latest changes)."
      else
        start_cleanup; say "There is no previous backend build to start instead. Lumen was not started."; return 1
      fi
    fi
  fi

  # Docker and the containers
  if ! docker_up; then
    docker_start || { print_problems fix; start_cleanup; say "Lumen was not started."; return 1; }
    [ "${S_DOCKER_KIND:-}" = desktop ] && started_add app "Docker Desktop"
  fi
  services=postgres
  [ "$need_search" = 1 ] && [ "${S_IMG_SEARCH:-unknown}" != missing ] && services="postgres searxng"
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    printf '    [dry run] docker compose up -d --pull never %s\n' "$services"
  else
    before=$(lumen_compose ps --status running --services 2>/dev/null)
    case $services in *searxng) say "  Starting the database and the search service…" ;; *) say "  Starting the database…" ;; esac
    mkdir -p "$LUMEN_LOG_DIR"
    lumen_compose up -d --pull never $services >"$LUMEN_LOG_DIR/docker.log" 2>&1 ||
      start_fail database "$LUMEN_LOG_DIR/docker.log" LUMEN-START-DATABASE "Docker could not start the database."
    for s in $services; do printf '%s\n' "$before" | grep -qx "$s" || started_add container "$s"; done
    wait_part db "$DB_WAIT" '' || start_fail database "$LUMEN_LOG_DIR/docker.log" LUMEN-START-DATABASE "The database did not become ready within $DB_WAIT seconds."
    line_ok "database is running"
  fi
  if [ "$need_ollama" = 1 ]; then
    if ! ollama_up; then
      ollama_start || { print_problems fix; start_cleanup; say "Lumen was not started."; return 1; }
      [ "${S_OLLAMA_APP:-0}" = 1 ] && [ "$S_OS" = Darwin ] && started_add app "the Ollama app"
    fi
  fi

  mkdir -p "$LUMEN_LOG_DIR"
  start_part ai-service 8001 "$AI_WAIT" "$LUMEN_ROOT/ai-service" ai \
    env UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv run --frozen --no-sync uvicorn app.main:app --host 127.0.0.1 --port 8001
  case $BACKEND_MEMORY in [0-9]*[mMgG]) ;; *) line_warn "LUMEN_BACKEND_MEMORY must look like 1g or 1536m; using 1g."; BACKEND_MEMORY=1g ;; esac
  start_part backend 8080 "$BACKEND_WAIT" "$LUMEN_ROOT/backend" backend \
    "$S_JAVA" "-Xmx$BACKEND_MEMORY" -jar "$LUMEN_ROOT/$S_JAR_PATH" --server.address=127.0.0.1
  start_part frontend 3000 "$WEB_WAIT" "$LUMEN_ROOT/frontend" web \
    env PATH="$(dirname "${S_NODE:-node}"):$PATH" NODE_OPTIONS=--max-http-header-size=65536 ./node_modules/.bin/next start -H 127.0.0.1 -p 3000
  lock_release

  say ""
  line_ok "${C_B}Lumen is running.${C_0}"
  closing_lines
  if [ "${OPT_NO_OPEN:-0}" != 1 ]; then
    if [ "$LUMEN_DRY_RUN" = 1 ]; then say "    [dry run] open $LUMEN_ADDRESS"
    elif [ "$S_OS" = Darwin ]; then open "$LUMEN_ADDRESS" >/dev/null 2>&1
    elif have xdg-open && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then xdg-open "$LUMEN_ADDRESS" >/dev/null 2>&1
    elif have wslview; then wslview "$LUMEN_ADDRESS" >/dev/null 2>&1; fi
  fi
  if [ "$LUMEN_DRY_RUN" = 1 ] || [ "${LUMEN_NO_WATCH:-0}" = 1 ]; then
    start_cleanup
    return 0
  fi
  say ""
  say "Watching Lumen (problems are shown here)…"
  OLLAMA_USERS=$(ollama_users "$legacy")
  watch_loop "$need_ollama" "$need_search"
  start_cleanup
}

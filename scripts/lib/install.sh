# setup.sh's main flow: scan, report, missing tools, the choice of features, one confirmation, then every step
# without questions. Each step has its own log in .lumen/logs/; one failure does not stop the others.

STEP_IDS=() STEP_LABELS=() STEP_RESULTS=() STEP_LOGS=() STEP_RETRY=() STEP_SECS=()

step_log() { state_file "logs/$1.log"; }

# step <id> <label> <retry command> <function> [args…]: runs one step and records how it went
step() {
  local id=$1 label=$2 retry=$3 rc t0 log
  shift 3
  log=$(step_log "$id")
  STEP_N=$((STEP_N + 1))
  say ""
  say "  ${C_B}Step $STEP_N of $STEP_TOTAL · $label${C_0}"
  t0=$(date +%s)
  STEP_SKIP_REASON=''
  "$@"
  rc=$?
  STEP_IDS+=("$id") STEP_LABELS+=("$label") STEP_LOGS+=("$log") STEP_RETRY+=("$retry") STEP_SECS+=($(($(date +%s) - t0)))
  if [ "$rc" = 0 ]; then
    STEP_RESULTS+=(ok)
    line_ok "done ($(duration $(($(date +%s) - t0))))"
  elif [ "$rc" = 4 ]; then
    STEP_RESULTS+=(ok)
    line_ok "$STEP_SKIP_REASON"
    rc=0
  elif [ "$rc" = 3 ]; then
    STEP_RESULTS+=("skipped: $STEP_SKIP_REASON")
    line_info "skipped: $STEP_SKIP_REASON"
  else
    STEP_RESULTS+=(failed)
    line_bad "failed (LUMEN-STEP-FAILED). Log: ${log#"$LUMEN_ROOT"/}"
    [ -f "$log" ] && tail -n 8 "$log" | redact | cut -c1-200 | sed 's/^/      /'
  fi
  return "$rc"
}

step_ok() { # <id>: that step ran and worked (or was not needed)
  local i
  for i in ${STEP_IDS[@]+"${!STEP_IDS[@]}"}; do
    [ "${STEP_IDS[$i]}" = "$1" ] && { [ "${STEP_RESULTS[$i]}" = ok ]; return; }
  done
  return 0
}

skip_because() { STEP_SKIP_REASON=$1; return 3; }   # blocked by an earlier failed step
not_needed() { STEP_SKIP_REASON=$1; return 4; }     # nothing to do: counts as done

duration() { [ "$1" -ge 60 ] && echo "$(($1 / 60)) min $(($1 % 60)) s" || echo "$1 s"; }

# ------------------------------------------------------------------ the steps

do_settings() {
  local log
  log=$(step_log settings)
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    say "    [dry run] make the missing settings files with fresh secrets"
  else
    make_env_files || { echo "could not write the settings files" >>"$log"; return 1; }
    [ -n "$ENV_MADE" ] && say "    made: $ENV_MADE (fresh secrets, readable only by you)"
  fi
  if [ "${FIX_TOKENS:-0}" = 1 ]; then
    if [ "$LUMEN_DRY_RUN" = 1 ]; then say "    [dry run] copy the AI service's token into backend/.env"
    else fix_tokens || return 1; say "    backend/.env: AI_SERVICE_TOKEN now matches (nothing else changed)"; fi
  fi
  if [ -n "${FIX_QUARANTINE:-}" ]; then
    run_logged "$log" xattr -d com.apple.quarantine $FIX_QUARANTINE
  fi
  return 0
}

do_python() {
  local args="--frozen"
  { chosen_has images || [ "${S_VENV_IMAGES:-no}" = yes ]; } && [ "$S_PLATFORM" = mac-arm ] && args="$args --group images"
  [ "${S_MOVED:-0}" = 1 ] && args="$args --reinstall"
  say "    uv sync $args (Python 3.12 and the AI service's libraries)"
  # shellcheck disable=SC2086
  (cd ai-service && run_logged "$(step_log python)" env "${CLEAN_ENV[@]}" uv sync $args)
}

do_rules() {
  step_ok python || { skip_because "the Python libraries are not installed"; return; }
  [ "$LUMEN_DRY_RUN" = 1 ] && { say "    [dry run] validate_rules.py"; return 0; }
  (cd ai-service && run_logged "$(step_log rules)" env "${CLEAN_ENV[@]}" .venv/bin/python -I scripts/validate_rules.py)
}

do_npm() {
  say "    npm ci (the website's libraries, exactly as in package-lock.json)"
  (cd frontend && run_logged "$(step_log website-libraries)" env -u NODE_ENV "${CLEAN_ENV[@]}" PATH="$(dirname "$S_NODE"):$PATH" \
    npm ci --no-audit --no-fund)
}

do_website_build() {
  step_ok website-libraries || { skip_because "the website's libraries are not installed"; return; }
  say "    next build (the website; fetches its fonts once)"
  [ "$LUMEN_DRY_RUN" = 1 ] || stamp_begin frontend
  if (cd frontend && run_logged "$(step_log website-build)" env -u NEXT_PUBLIC_LUMEN_DEMO -u NODE_ENV "${CLEAN_ENV[@]}" \
    PATH="$(dirname "$S_NODE"):$PATH" ./node_modules/.bin/next build); then
    [ "$LUMEN_DRY_RUN" = 1 ] || stamp_commit frontend
    return 0
  fi
  stamp_drop frontend
  grep -qiE 'fetch.*font|fonts\.(googleapis|gstatic)' "$(step_log website-build)" 2>/dev/null &&
    say "    The website's fonts could not be downloaded: check the internet connection (LUMEN-BUILD-OFFLINE)."
  return 1
}

do_backend() {
  local jar
  say "    mvnw package (the backend; Maven fetches its libraries the first time)"
  [ "$LUMEN_DRY_RUN" = 1 ] || stamp_begin backend
  (cd backend && run_logged "$(step_log backend)" env "${CLEAN_ENV[@]}" JAVA_HOME="$S_JAVA_HOME" sh ./mvnw -q -DskipTests package) || { stamp_drop backend; return 1; }
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  jar=$(ls -t backend/target/*.jar 2>/dev/null | grep -vE -- '-plain\.jar$' | head -n 1)
  [ -n "$jar" ] || { stamp_drop backend; echo "no jar in backend/target after the build" >>"$(step_log backend)"; return 1; }
  state_put builds jar "$jar"
  stamp_commit backend
  S_JAR_PATH=$jar
}

do_docker_images() {
  local want=''
  if ! docker_up; then
    docker_start "${JUST_INSTALLED_DOCKER:-}" || { print_problems fix; return 1; }
    [ "${S_DOCKER_KIND:-}" = desktop ] && started_add app "Docker Desktop"
  fi
  [ "${S_IMG_DB:-unknown}" = present ] || want=postgres
  chosen_has web && [ "${S_IMG_SEARCH:-unknown}" != present ] && want="$want searxng"
  [ -z "$want" ] && { not_needed "the images are already downloaded"; return; }
  say "    docker compose pull$( [ -n "$want" ] && printf ' %s' $want)"
  # shellcheck disable=SC2086
  run_logged "$(step_log docker-images)" lumen_compose pull $want
}

do_database() {
  local before
  step_ok docker-images || { skip_because "Docker or its images are not ready"; return; }
  [ "$LUMEN_DRY_RUN" = 1 ] && { say "    [dry run] docker compose up -d --pull never postgres (and wait until it is ready)"; return 0; }
  before=$(lumen_compose ps --status running --services 2>/dev/null)
  run_logged "$(step_log database)" lumen_compose up -d --pull never postgres || return 1
  printf '%s\n' "$before" | grep -qx postgres || started_add container postgres
  say "    waiting for the database (up to $DB_WAIT seconds)…"
  wait_part db "$DB_WAIT" '' || { lumen_compose logs --tail 30 postgres >>"$(step_log database)" 2>&1; return 1; }
}

do_ollama_pull() { # <model>
  if ! ollama_up; then
    ollama_start || { print_problems fix; return 1; }
    [ "${S_OLLAMA_APP:-0}" = 1 ] && [ "$S_OS" = Darwin ] && started_add app "the Ollama app"
  fi
  say "    ollama pull $1 (about $(mb_to_gb "$(model_size_mb "$1")") GB)"
  run_logged "$(step_log "model-$1")" env "${CLEAN_ENV[@]}" ollama pull "$1"
}

do_piece() { # <flag of download_models.py>
  step_ok python || { skip_because "the Python libraries are not installed"; return; }
  (cd ai-service && run_logged "$(step_log "files${1#-}")" env "${CLEAN_ENV[@]}" .venv/bin/python -I scripts/download_models.py "$1")
}

do_finish() {
  local f list=''
  for f in $CHOSEN; do list="$list,$f"; done
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    say "    [dry run] write the feature block in ai-service/.env:"
    block_lines | sed 's/^/      /'
    return 0
  fi
  block_write "$(block_lines)" || return 1
  state_put choices features "${list#,}"
  state_put choices chat_model "$CHAT_MODEL"
  state_put choices root "$LUMEN_ROOT"
  state_put choices preset "${PRESET:-custom}"
  [ -f "$(state_file stamps/venv)" ] || { mkdir -p "$(state_file stamps)"; }
  step_ok python && : >"$(state_file stamps/venv)"
  say "    ai-service/.env: feature block written (every other line unchanged)"
}

# ------------------------------------------------------------------ the plan of steps

piece_flag() { case $1 in voice_en) echo --voice-en ;; voice_km) echo --voice-km ;; translation) echo --translation ;; bg) echo --background ;; images) echo --images ;; esac; }

run_steps() {
  local f n=0 pieces=''
  local need_py=0 need_npm=0 need_build=0 need_jar=0 need_chat=0 need_embed=0
  { [ "$S_VENV" != ok ] || [ "${S_MOVED:-0}" = 1 ] || { chosen_has images && [ "${S_VENV_IMAGES:-no}" != yes ]; }; } && need_py=1
  [ "$S_NODE_MODULES" != ok ] && need_npm=1
  { [ "$S_FRONT_BUILD" != current ] || [ "$need_npm" = 1 ]; } && need_build=1
  [ "$S_JAR" != current ] && need_jar=1
  chosen_has chat_builtin && [ "$(feat_state chat_builtin)" != installed ] && need_chat=1
  chosen_has documents && [ "$(feat_state documents)" != installed ] && need_embed=1
  for f in bg voice_en voice_km translation images; do
    chosen_has "$f" && [ "$(feat_state "$f")" != installed ] && pieces="$pieces $f"
  done
  # settings, docker images, database and finish always run; the rest only when needed
  STEP_TOTAL=$((4 + need_py * 2 + need_npm + need_build + need_jar + need_chat + need_embed))
  for f in $pieces; do STEP_TOTAL=$((STEP_TOTAL + 1)); done
  STEP_N=0
  step settings "Settings files" "./setup.sh" do_settings
  [ "$need_py" = 1 ] && step python "Python libraries for the AI service (about 350 MB)" "cd ai-service && uv sync --frozen" do_python
  [ "$need_py" = 1 ] && step rules "Check the rules files" "cd ai-service && .venv/bin/python scripts/validate_rules.py" do_rules
  [ "$need_npm" = 1 ] && step website-libraries "Website libraries (about 300 MB)" "cd frontend && npm ci" do_npm
  [ "$need_build" = 1 ] && step website-build "Build the website" "cd frontend && ./node_modules/.bin/next build" do_website_build
  [ "$need_jar" = 1 ] && step backend "Build the backend (about 200 MB the first time)" "cd backend && sh ./mvnw -DskipTests package" do_backend
  step docker-images "Docker: database$(chosen_has web && echo ' and search') images" "docker compose pull" do_docker_images
  step database "Check the database starts" "docker compose up -d postgres" do_database
  [ "$need_chat" = 1 ] && step "model-$CHAT_MODEL" "Chat model $CHAT_MODEL (about $(mb_to_gb "$(model_size_mb "$CHAT_MODEL")") GB)" "ollama pull $CHAT_MODEL" do_ollama_pull "$CHAT_MODEL"
  [ "$need_embed" = 1 ] && step "model-$EMBED_MODEL" "Documents model $EMBED_MODEL (about 0.6 GB)" "ollama pull $EMBED_MODEL" do_ollama_pull "$EMBED_MODEL"
  for f in $pieces; do
    step "files$(piece_flag "$f" | sed 's/^-//')" "$(feat_name "$f") (download $(mb_to_gb "$(feat_download_mb "$f")") GB, keeps $(mb_to_gb "$(feat_kept_mb "$f")") GB)" \
      "cd ai-service && .venv/bin/python scripts/download_models.py $(piece_flag "$f")" do_piece "$(piece_flag "$f")"
  done
  step finish "Save the choices" "./setup.sh" do_finish
}

summary() {
  local i failed=0 r
  title "Summary"
  for i in ${STEP_IDS[@]+"${!STEP_IDS[@]}"}; do
    r=${STEP_RESULTS[$i]}
    case $r in
      ok) line_ok "$(printf '%-60s %s' "${STEP_LABELS[$i]}" "$(duration "${STEP_SECS[$i]}")")" ;;
      skipped*) line_info "$(printf '%-60s %s' "${STEP_LABELS[$i]}" "$r")" ;;
      *) failed=$((failed + 1))
         line_bad "$(printf '%-60s failed' "${STEP_LABELS[$i]}")"
         say "      Log:   ${STEP_LOGS[$i]#"$LUMEN_ROOT"/}"
         say "      Retry: ./setup.sh   (it repeats only what is missing; by hand: ${STEP_RETRY[$i]})" ;;
    esac
  done
  SETUP_FAILED=$failed
  if [ -n "${TURNED_OFF:-}" ]; then
    say ""
    for i in $TURNED_OFF; do line_info "$(feat_name "$i") is now off; its files are kept."; done
  fi
  [ "$failed" -gt 0 ] && { say ""; say "  $failed step(s) failed (LUMEN-STEP-FAILED). Everything else is installed; the features of failed steps stay off."; }
  return 0
}

# Files of features that were turned off: offered for deletion, after showing their size (default: keep)
offer_delete_files() {
  local f size path
  for f in $TURNED_OFF; do
    case $f in voice_en | voice_km | translation | bg | images) ;; *) continue ;; esac
    eval "path=\${S_PIECEPATH_$( [ "$f" = bg ] && echo background || echo "$f"):-} size=\${S_PIECESIZE_$( [ "$f" = bg ] && echo background || echo "$f"):-0}"
    [ -n "$path" ] && [ -e "$path" ] || continue
    case $path in "$LUMEN_ROOT"/ai-service/models/* | "$HOME"/.u2net/*) ;; *) continue ;; esac
    if ask_yes_no "  Delete the files of $(feat_name "$f") ($(mb_to_gb "$size") GB in ${path#"$LUMEN_ROOT"/})?" n; then
      if [ "$LUMEN_DRY_RUN" = 1 ]; then say "    [dry run] rm -rf $path"; else rm -rf "$path" && line_ok "deleted"; fi
    fi
  done
}

# ------------------------------------------------------------------ the choice of features

suggestion_line() {
  local f out=''
  preset_features recommended
  for f in $CHOSEN; do out="$out, $(feat_name "$f")"; done
  printf 'Suggested for this computer (%s GB, %s): %s.' "$((S_MEM_MB / 1024))" "${S_CHIP:-$S_ARCH}" "${out#, }"
}

preset_label() { # <preset>: name, sizes split into the AI download and the programs every choice needs
  local saved_chosen=$CHOSEN saved_notes=$CHOSEN_NOTES saved_model=$CHAT_MODEL f names=''
  preset_features "$1"
  plan_sizes
  for f in $CHOSEN; do names="$names, $(feat_name "$f")"; done
  PRESET_TEXT="${names#, }"
  PRESET_SIZE="$(mb_to_gb "$PLAN_AI_DL") GB of AI files + $(mb_to_gb "$PLAN_PROG_DL") GB of programs"
  CHOSEN=$saved_chosen CHOSEN_NOTES=$saved_notes CHAT_MODEL=$saved_model
}

choose_features() {
  local items=() p f
  if [ -n "${OPT_FEATURES:-}" ]; then
    CHOSEN='' CHOSEN_NOTES=''
    for p in $(printf '%s' "$OPT_FEATURES" | tr ',' ' '); do
      f=$(feat_from_word "$p") || { say "Unknown feature in --features: $p (known: chat, own, documents, web, translation, voice-en, voice-km, background, images)"; return 1; }
      chosen_add "$f"
    done
    PRESET=custom
    fit_to_disk
    return 0
  fi
  if [ -n "${OPT_PRESET:-}" ]; then
    case $OPT_PRESET in normal | recommended | everything) preset_features "$OPT_PRESET"; PRESET=$OPT_PRESET; return 0 ;;
      *) say "Unknown --preset: $OPT_PRESET (use normal, recommended or everything)"; return 1 ;; esac
  fi
  if [ -n "${SAVED_CHOSEN:-}" ] && [ "${OPT_YES:-0}" = 1 ]; then
    CHOSEN=$SAVED_CHOSEN CHOSEN_NOTES='' PRESET=${SAVED_PRESET:-custom}
    fit_to_disk
    return 0
  fi
  if [ "${OPT_YES:-0}" = 1 ]; then preset_features recommended; PRESET=recommended; return 0; fi
  title "Choose what to install"
  say "  $(suggestion_line)"
  for p in recommended normal everything; do
    preset_label "$p"
    case $p in
      recommended) items+=("Recommended for this computer: $PRESET_TEXT · $PRESET_SIZE") ;;
      normal) items+=("Normal chatbot: $PRESET_TEXT · $PRESET_SIZE") ;;
      everything) items+=("Everything this computer can run: $PRESET_TEXT · $PRESET_SIZE") ;;
    esac
  done
  [ -n "${SAVED_CHOSEN:-}" ] && items+=("Keep my current choice: $(for p in $SAVED_CHOSEN; do printf '%s, ' "$(feat_name "$p")"; done | sed 's/, $//')")
  items+=("Let me choose")
  say ""
  menu_pick "How do you want to use Lumen?" 1 "${items[@]}" || { say "  Nothing was changed."; return 1; }
  case $PICK in
    1) preset_features recommended; PRESET=recommended ;;
    2) preset_features normal; PRESET=normal ;;
    3) preset_features everything; PRESET=everything ;;
    *)
      if [ -n "${SAVED_CHOSEN:-}" ] && [ "$PICK" = 4 ]; then
        CHOSEN=$SAVED_CHOSEN CHOSEN_NOTES='' PRESET=${SAVED_PRESET:-custom}; fit_to_disk
      else
        [ -n "${SAVED_CHOSEN:-}" ] && CHOSEN=$SAVED_CHOSEN || preset_features recommended
        PRESET=custom
        checklist || { say "  Nothing was changed."; return 1; }
        fit_to_disk
      fi ;;
  esac
  # The chat model: asked once when the built-in model is chosen but not there yet
  if chosen_has chat_builtin && [ "$(feat_state chat_builtin)" != installed ] && [ -z "${CHAT_MODEL_SET_BY_PERSON:-}" ] && [ "$PICK" -le 3 ]; then
    choose_chat_model || { say "  Nothing was changed."; return 1; }
    apply_dependencies
    fit_to_disk
  fi
  return 0
}

confirm_plan() {
  local f warn line
  plan_sizes
  fits_on_disk
  title "This is what setup will do"
  for f in $CHOSEN; do
    line="$(feat_name "$f")"
    [ "$f" = chat_builtin ] && line="$line ($CHAT_MODEL)"
    warn=$(feat_fit "$f")
    case $(feat_state "$f") in
      installed) line_ok "$line: already installed" ;;
      none) line_ok "$line" ;;
      *) line_info "$line: download $(mb_to_gb "$(feat_download_mb "$f")") GB${warn:+ · $warn}" ;;
    esac
  done
  TURNED_OFF=''
  for f in $(printf '%s' "${SAVED_CHOSEN:-}"); do chosen_has "$f" || TURNED_OFF="$TURNED_OFF $f"; done
  for f in translation voice_en voice_km bg images; do
    chosen_has "$f" || { [ "$(feat_state "$f")" = installed ] && case " $TURNED_OFF " in *" $f "*) ;; *) TURNED_OFF="$TURNED_OFF $f" ;; esac; }
  done
  for f in $TURNED_OFF; do line_info "$(feat_name "$f"): off (its files are kept)"; done
  [ -n "$CHOSEN_NOTES" ] && printf '%s' "$CHOSEN_NOTES" | sed '/^$/d; s/^/  · /'
  say ""
  if [ "$PLAN_AI_DL" -gt 0 ] || [ "$PLAN_PROG_DL" -gt 0 ]; then
    say "  This downloads $(mb_to_gb "$PLAN_AI_DL") GB of AI models and files, plus $(mb_to_gb "$PLAN_PROG_DL") GB of programs that every choice needs."
    say "  Afterwards about $(mb_to_gb $((PLAN_AI_KEPT + PLAN_PROG_KEPT))) GB is used on disk ($(mb_to_gb "$FREE_MB") GB is free now)."
    [ "$PLAN_TEMP" -gt 0 ] && say "  While Khmer files are prepared, 6 GB more is needed for a short time."
  else
    say "  Nothing needs to be downloaded."
  fi
  [ "${S_POWER:-}" != '' ] && say "  The computer is $S_POWER: plug in the charger for the downloads."
  say "  Setup runs on its own from here; it takes a while (it keeps the Mac awake, but not with the lid closed)."
  [ "${OPT_YES:-0}" = 1 ] && return 0
  ask_yes_no "  Start?" y || { say "  Nothing was changed."; return 1; }
}

net_hosts() { # the download hosts the chosen steps need
  local h=''
  [ "$S_VENV" != ok ] && h="$h pypi.org files.pythonhosted.org github.com"
  [ "$S_NODE_MODULES" != ok ] && h="$h registry.npmjs.org"
  [ "$S_FRONT_BUILD" != current ] && h="$h fonts.googleapis.com fonts.gstatic.com"
  [ "$S_JAR" != current ] && h="$h repo.maven.apache.org"
  [ "${S_IMG_DB:-unknown}" != present ] && h="$h registry-1.docker.io"
  { chosen_has chat_builtin || chosen_has documents; } && h="$h registry.ollama.ai"
  for f in bg voice_en voice_km translation images; do chosen_has "$f" && [ "$(feat_state "$f")" != installed ] && { h="$h huggingface.co"; break; }; done
  printf '%s' "$h"
}

# ------------------------------------------------------------------ main

setup_usage() {
  cat <<'EOF'
Usage: ./setup.sh [options]

Checks this computer, installs what Lumen needs, and lets you choose the features. Run it again at any time to
add or remove features; a second run only does what is missing.

  --check            only check this computer and print the report (exit 0: Lumen can be installed and run here)
  --yes              no questions: keep the saved choice (or the recommended one) and start the downloads
  --install-tools    let setup install missing tools with Homebrew without asking (macOS)
  --preset NAME      normal, recommended or everything
  --features LIST    exactly these, for example: chat,documents,web,voice-en (also: own, translation, voice-km,
                     background, images)
  --images           add Image generation to the choice
  --no-start         do not offer to start Lumen at the end
  --no-color         plain text (NO_COLOR=1 works too)
  --verbose          the full report even when nothing is wrong
  --help             this text
EOF
}

setup_main() {
  local a f
  while [ $# -gt 0 ]; do
    case $1 in
      --check) OPT_CHECK=1 ;;
      --yes | -y) OPT_YES=1 ;;
      --install-tools) OPT_INSTALL_TOOLS=1 ;;
      --preset) shift; OPT_PRESET=${1:-} ;;
      --preset=*) OPT_PRESET=${1#*=} ;;
      --features) shift; OPT_FEATURES=${1:-} ;;
      --features=*) OPT_FEATURES=${1#*=} ;;
      --images) OPT_IMAGES=1 ;;
      --no-start) OPT_NO_START=1 ;;
      --no-color) LUMEN_NO_COLOR=1 ;;
      --verbose | -v) OPT_VERBOSE=1 ;;
      --dry-run) LUMEN_DRY_RUN=1 ;;
      --help | -h) init_output; setup_usage; return 0 ;;
      *) init_output; say "Unknown option: $1"; setup_usage; return 2 ;;
    esac
    shift
  done
  init_output
  cd "$LUMEN_ROOT" || return 1
  if [ "$(lumen_uid)" = 0 ]; then
    say "LUMEN-ROOT  Do not run setup with sudo or as root."
    say "      Why:  Every file it makes would belong to root, and Docker, Ollama and Homebrew refuse to run that way."
    say "      Do:   Run it as yourself: ./setup.sh"
    return 1
  fi
  if [ "${OPT_CHECK:-0}" != 1 ] && [ "${OPT_YES:-0}" != 1 ] && ! can_ask; then
    say "No keyboard is attached (for example in a script), so setup only checks. Use --yes to install without questions."
    OPT_CHECK=1
  fi
  say "${C_B}Lumen setup${C_0}: scanning this computer (nothing is changed)…"
  scan_all warn
  SAVED_CHOSEN=$(state_get choices features 2>/dev/null | tr ',' ' ') SAVED_PRESET=$(state_get choices preset 2>/dev/null)
  a=$(state_get choices chat_model 2>/dev/null) && [ -n "$a" ] && CHAT_MODEL=$a && CHAT_MODEL_SET_BY_PERSON=1

  if [ "${OPT_CHECK:-0}" = 1 ]; then
    scan_network pypi.org registry.npmjs.org repo.maven.apache.org registry-1.docker.io registry.ollama.ai huggingface.co github.com
    report_full
    print_problems
    say ""
    if scan_verdict; then
      if [ "$S_ENV_AI" = ok ] && [ "$S_ENV_BACK" = ok ] && [ "$S_ENV_FRONT" = ok ] && [ "$S_VENV" = ok ] && [ "$S_NODE_MODULES" = ok ] &&
         [ "$S_FRONT_BUILD" != missing ] && { [ "$S_JAR" = current ] || [ "$S_JAR" = stale ]; }; then
        a=''
        { [ "$S_FRONT_BUILD" = stale ] || [ "$S_JAR" = stale ]; } && a=' (it rebuilds what is older than the code first)'
        [ -z "$SAVED_CHOSEN" ] && a="$a; run ./setup.sh once to record your choices"
        say "Result: Lumen is installed on this computer. Next: ./start.sh$a"
      else
        say "Result: Lumen can be installed and run on this computer. Next: ./setup.sh"
      fi
      return 0
    fi
    say "Result: fix the problems marked $M_BAD above first."
    return 1
  fi
  if [ "$(problem_count stop)" -gt 0 ]; then
    report_full
    print_problems stop
    say ""
    say "Lumen cannot be installed on this computer (nothing was changed)."
    return 1
  fi
  if [ "$(problem_count fix)" -gt 0 ] || [ "$(problem_count warn)" -gt 0 ] || [ "${OPT_VERBOSE:-0}" = 1 ]; then
    report_full
    print_problems
  else
    say ""
    report_short
  fi

  # Missing tools
  if [ -n "$(tools_missing)$(tools_other)" ]; then
    tools_step || return 1
    say ""
    say "Checking again…"
    scan_all warn
    if [ -n "$(tools_missing)$(tools_other)" ]; then
      print_problems fix
      say ""
      say "Some tools are still missing (see above). Install them, then run ./setup.sh again."
      return 1
    fi
    report_short
  fi
  # What setup fixes itself, after asking
  FIX_TOKENS=0 FIX_QUARANTINE=''
  if has_problem LUMEN-TOKEN-MISMATCH; then
    if [ "${OPT_YES:-0}" = 1 ] || ask_yes_no "  The two internal tokens do not match. Copy the AI service's token into backend/.env (nothing is shown)?" y; then
      FIX_TOKENS=1
    fi
    problem_drop LUMEN-TOKEN-MISMATCH
    [ "$FIX_TOKENS" = 1 ] || problem fix LUMEN-TOKEN-MISMATCH "The two internal tokens do not match." "You chose to keep them." \
      "Run ./setup.sh again and answer yes, or make AI_SERVICE_TOKEN in backend/.env equal to INTERNAL_TOKEN in ai-service/.env."
  fi
  if [ -n "${S_QUARANTINED:-}" ]; then
    if [ "${OPT_YES:-0}" = 1 ] || ask_yes_no "  Remove the macOS download mark from:$S_QUARANTINED?" y; then
      for f in $S_QUARANTINED; do FIX_QUARANTINE="$FIX_QUARANTINE $LUMEN_ROOT/$f"; done
    fi
  fi
  problem_drop LUMEN-DOCKER-NEVER-OPENED   # setup opens Docker Desktop itself
  if [ "$(problem_count fix)" -gt 0 ]; then
    say ""
    say "Fix the problems marked $M_BAD above, then run ./setup.sh again (nothing was changed)."
    return 1
  fi

  choose_features || return 1
  [ "${OPT_IMAGES:-0}" = 1 ] && { chosen_add images; apply_dependencies; fit_to_disk; }
  confirm_plan || return 1

  # From here on: no questions until the summary
  if ! lock_take; then
    say "Another ./setup.sh or ./start.sh is busy in this folder (pid ${LOCK_HOLDER:-?}). Wait for it to finish, then run ./setup.sh again."
    return 1
  fi
  RUN_FILE=$(state_file run/setup-started)
  clean_env_args
  trap 'setup_cleanup; exit 130' INT
  trap 'setup_cleanup; exit 143' TERM
  trap 'setup_cleanup; exit 129' HUP
  trap 'say ""; say "  Ctrl+Z would leave setup paused with the downloads half done. Use Ctrl+C to stop it."' TSTP
  if [ "$S_OS" = Darwin ] && [ "$LUMEN_DRY_RUN" != 1 ] && have caffeinate; then caffeinate -i -w $$ >/dev/null 2>&1 & fi
  a=$(net_hosts)
  if [ -n "$a" ]; then
    # shellcheck disable=SC2086
    scan_network $a
    for f in LUMEN-NET-OFFLINE LUMEN-NET-CAPTIVE LUMEN-NET-DNS LUMEN-NET-TLS LUMEN-NET-BLOCKED LUMEN-CLOCK; do print_problem_code "$f"; done
    if has_problem LUMEN-NET-OFFLINE || has_problem LUMEN-NET-CAPTIVE || has_problem LUMEN-NET-DNS; then
      [ "${OPT_YES:-0}" = 1 ] || ask_yes_no "  The downloads will probably fail. Continue anyway?" n || { setup_cleanup; say "  Nothing was changed."; return 1; }
    fi
  fi
  run_steps
  setup_cleanup
  summary
  [ -n "${TURNED_OFF:-}" ] && can_ask && [ "${OPT_YES:-0}" != 1 ] && offer_delete_files
  scan_ports warn >/dev/null 2>&1
  if lumen_port 3000 || lumen_port 8001; then
    say ""
    line_warn "LUMEN-RESTART-NEEDED  Lumen is running with the old choices. Restart it: press Ctrl+C where ./start.sh runs, then ./start.sh"
    closing_lines
    return 0
  fi
  for f in settings python website-libraries website-build backend docker-images database finish; do
    step_ok "$f" || {
      say ""
      say "Lumen cannot start until the failed step \"$f\" works: fix what its log says, then run ./setup.sh again."
      return 1
    }
  done
  closing_lines
  if [ "${OPT_NO_START:-0}" != 1 ] && [ "${OPT_YES:-0}" != 1 ] && can_ask && [ "$LUMEN_DRY_RUN" != 1 ]; then
    say ""
    if ask_yes_no "Start Lumen now?" y; then
      exec bash "$LUMEN_ROOT/start.sh"
    fi
  fi
  [ "${SETUP_FAILED:-0}" -eq 0 ]
}

SETUP_CLEANED=0
setup_cleanup() { # stops what setup itself started (the database check, an ollama serve), releases the lock
  [ "$SETUP_CLEANED" = 1 ] && return 0
  SETUP_CLEANED=1
  trap - INT TERM HUP
  stop_recorded >/dev/null
  lock_release
}

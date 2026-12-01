# Missing tools: one question, then Homebrew installs them (macOS), or the commands are shown (Linux, or on request).
# Also starts Docker and Ollama in whatever form is installed, with a time limit on every wait.

BREW_ENV="HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_UPGRADE=1 HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_NO_ANALYTICS=1"
DOCKER_WAIT=${LUMEN_DOCKER_WAIT:-120} DOCKER_FIRST_WAIT=${LUMEN_DOCKER_FIRST_WAIT:-300} OLLAMA_WAIT=${LUMEN_OLLAMA_WAIT:-30}

tool_label() {
  case $1 in
    docker) echo "Docker Desktop" ;; ollama) echo Ollama ;; java) echo "Java 21 (Temurin JDK)" ;; uv) echo uv ;; node) echo Node.js ;;
  esac
}

tool_why() {
  case $1 in
    docker) echo "runs Lumen's database and web search" ;;
    ollama) echo "runs the chat and embedding models" ;;
    java) echo "builds and runs the backend" ;;
    uv) echo "installs the AI service's Python and libraries" ;;
    node) echo "builds and runs the website" ;;
  esac
}

tool_brew() { # <tool>: "cask <name>" or "formula <name>", the names confirmed with brew info on 2026-11-30
  case $1 in
    docker) echo "cask docker-desktop" ;; ollama) echo "cask ollama-app" ;; java) echo "cask temurin@21" ;;
    uv) echo "formula uv" ;; node) echo "formula node" ;;
  esac
}

tool_size() { # rough download size, for the question
  case $1 in docker) echo "about 600 MB" ;; ollama) echo "about 200 MB" ;; java) echo "about 190 MB" ;; uv) echo "about 20 MB" ;; node) echo "about 60 MB" ;; esac
}

tool_needs_password() { case $1 in docker | java) return 0 ;; esac; return 1; }

# tools_missing: the tools setup can install, from the scan's problems (Docker that only needs opening is not missing)
tools_missing() {
  local out=''
  has_problem LUMEN-TOOL-DOCKER && [ "${S_DOCKER_KIND:-none}" = none ] && out="$out docker"
  has_problem LUMEN-TOOL-OLLAMA && out="$out ollama"
  { has_problem LUMEN-TOOL-JAVA || has_problem LUMEN-JAVA-NO-JDK; } && out="$out java"
  has_problem LUMEN-TOOL-UV && [ -z "${S_UV:-}" ] && out="$out uv"
  has_problem LUMEN-TOOL-NODE && out="$out node"
  printf '%s' "${out# }"
}

# tools_other: problems with tools that no installer fixes (shown with their solutions, setup stops after them)
tools_other() {
  local c out=''
  for c in LUMEN-TOOL-CURL LUMEN-TOOL-LSOF LUMEN-TOOL-COMPOSE LUMEN-OLLAMA-OLD LUMEN-DOCKER-GROUP; do has_problem "$c" && out="$out $c"; done
  has_problem LUMEN-TOOL-UV && [ -n "${S_UV:-}" ] && out="$out LUMEN-TOOL-UV"
  has_problem LUMEN-TOOL-DOCKER && [ "${S_DOCKER_KIND:-none}" != none ] && out="$out LUMEN-TOOL-DOCKER"
  printf '%s' "${out# }"
}

print_problem_code() { # <code>
  local i
  for i in ${P_CODE[@]+"${!P_CODE[@]}"}; do [ "${P_CODE[$i]}" = "$1" ] && print_problem "$i"; done
}

tools_show_commands() { # <tools…>
  local t
  say ""
  say "  Install these, then run ./setup.sh again:"
  for t in "$@"; do say "    $(tool_label "$t"): $(tool_hint "$t")"; done
}

# brew_confirm <tool>: Homebrew still knows the name (read-only, no update)
brew_confirm() {
  local kind name
  read -r kind name <<<"$(tool_brew "$1")"
  if [ "$kind" = cask ]; then
    env $BREW_ENV brew info --json=v2 --cask "$name" >/dev/null 2>&1
  else
    env $BREW_ENV brew info --json=v2 --formula "$name" >/dev/null 2>&1
  fi
}

# brew_install <tool>: one install with its own log; prints the result line
brew_install() {
  local t=$1 kind name log
  read -r kind name <<<"$(tool_brew "$t")"
  log=$(state_file "logs/tool-$t.log")
  mkdir -p "$(dirname "$log")"
  if ! brew_confirm "$t"; then
    line_bad "$(tool_label "$t"): Homebrew does not know \"$name\" (LUMEN-BREW-NAME)"
    problem fix LUMEN-BREW-NAME "Homebrew does not know the package name $name." "The name changed in Homebrew, or Homebrew is very old." \
      "Update Homebrew (brew update) and run ./setup.sh again, or install by hand: $(tool_hint "$t")"
    return 1
  fi
  tool_needs_password "$t" && say "    Homebrew will ask for your Mac password (the one you log in with). Nothing shows while you type; that is normal."
  say "    Installing $(tool_label "$t") with Homebrew ($(tool_size "$t"))…"
  if [ "$kind" = cask ]; then
    run_logged "$log" env $BREW_ENV brew install --cask "$name"   # a password prompt goes to the terminal, not the log
  else
    run_logged "$log" env $BREW_ENV brew install --formula "$name" </dev/null
  fi
  if [ $? -eq 0 ]; then
    line_ok "$(tool_label "$t") installed"
    return 0
  fi
  line_bad "$(tool_label "$t") was not installed (LUMEN-TOOL-INSTALL-FAILED). Last lines of $log:"
  tail -n 8 "$log" 2>/dev/null | redact | sed 's/^/      /'
  problem fix LUMEN-TOOL-INSTALL-FAILED "Homebrew could not install $(tool_label "$t")." "See the lines above; the full log is $log." \
    "Fix what the log says (often: no internet, or a wrong password), then run ./setup.sh again. By hand: $(tool_hint "$t")"
  return 1
}

# xcode_tools: Homebrew needs Apple's command line tools; Apple's own window asks before it downloads
xcode_tools() {
  [ "${S_XCODE:-installed}" = installed ] && return 0
  say ""
  say "  Homebrew needs Apple's command line tools (a 1 to 2 GB download from Apple)."
  ask_yes_no "  Open Apple's installer now?" y || return 1
  run_logged "$(state_file logs/xcode.log)" xcode-select --install
  say "  In the window that opened, click Install and accept the licence. Setup waits up to 30 minutes."
  local i=0
  while [ "$i" -lt 360 ]; do
    if [ "$LUMEN_DRY_RUN" = 1 ] || xcode-select -p >/dev/null 2>&1; then S_XCODE=installed; line_ok "Command line tools installed"; return 0; fi
    sleep 5
    i=$((i + 1))
  done
  problem fix LUMEN-XCODE-TIMEOUT "The command line tools were not installed within 30 minutes." "The download is large, or the window was closed." \
    "Run xcode-select --install, finish it, then run ./setup.sh again."
  return 1
}

# homebrew_install: the official installer, only after asking; it asks for the password itself
homebrew_install() {
  say ""
  say "  Homebrew is not installed. It is the usual way to install developer tools on a Mac (https://brew.sh)."
  say "  Its official installer is: /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""
  say "  It asks for your Mac password and for Enter, then takes a few minutes."
  ask_yes_no "  Run it now?" y || return 1
  if [ "$LUMEN_DRY_RUN" = 1 ]; then
    say "    [dry run] Homebrew installer"
  else
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || {
      problem fix LUMEN-BREW-INSTALL-FAILED "The Homebrew installer did not finish." "See its messages above." "Fix what it says, then run ./setup.sh again."
      return 1
    }
  fi
  local b
  real_paths && for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && { PATH="$(dirname "$b"):$PATH"; S_BREW=$b; }; done
  have brew && S_BREW=$(command -v brew)
  [ "$LUMEN_DRY_RUN" = 1 ] && S_BREW=brew
  [ -n "$S_BREW" ] || return 1
  say "  To use brew in new terminals too, run once: echo 'eval \"\$($S_BREW shellenv)\"' >> ~/.zprofile"
}

# tools_step: returns 0 when every tool is there (or now installed), 1 when setup has to stop
tools_step() {
  local missing other t c
  missing=$(tools_missing) other=$(tools_other)
  [ -z "$missing" ] && [ -z "$other" ] && return 0
  title "Missing tools"
  for t in $missing; do line_bad "$(printf '%-24s %s' "$(tool_label "$t")" "$(tool_why "$t")")"; done
  for c in $other; do print_problem_code "$c"; done
  if [ -z "$missing" ]; then
    say ""
    say "  Fix the problem above, then run ./setup.sh again."
    return 1
  fi
  # shellcheck disable=SC2086
  if [ "$S_OS" != Darwin ]; then
    tools_show_commands $missing
    return 1
  fi
  if [ -n "$other" ]; then
    tools_show_commands $missing
    return 1
  fi
  local how=all
  if [ "${OPT_INSTALL_TOOLS:-0}" = 1 ]; then
    how=all
  elif [ "${OPT_YES:-0}" = 1 ] || ! can_ask; then
    tools_show_commands $missing
    say "  (Or run ./setup.sh --install-tools to let setup install them with Homebrew.)"
    return 1
  else
    menu_pick "  How should setup get them?" 1 \
      "Install all of them now with Homebrew (recommended)" \
      "Ask me for each one" \
      "Show me the commands; I install them myself" || { say "  Nothing was changed."; return 1; }
    case $PICK in 1) how=all ;; 2) how=each ;; 3) tools_show_commands $missing; return 1 ;; esac
  fi
  if [ -z "${S_BREW:-}" ]; then
    homebrew_install || { tools_show_commands $missing; return 1; }
  fi
  xcode_tools || { tools_show_commands $missing; return 1; }
  scan_network github.com ghcr.io formulae.brew.sh
  if has_problem LUMEN-NET-OFFLINE || has_problem LUMEN-NET-CAPTIVE || has_problem LUMEN-NET-DNS; then
    for c in LUMEN-NET-OFFLINE LUMEN-NET-CAPTIVE LUMEN-NET-DNS; do print_problem_code "$c"; done
    return 1
  fi
  local failed=''
  for t in $missing; do
    if [ "$how" = each ]; then
      ask_yes_no "  Install $(tool_label "$t") ($(tool_size "$t"))?" y || { failed="$failed $t"; continue; }
    fi
    brew_install "$t" || failed="$failed $t"
    [ "$t" = docker ] && [ -z "$failed" ] && JUST_INSTALLED_DOCKER=1
  done
  if [ -n "$failed" ]; then
    # shellcheck disable=SC2086
    tools_show_commands $failed
    return 1
  fi
  return 0
}

# ------------------------------------------------------------------ Docker and Ollama: start and wait

docker_up() { [ -n "$(docker_answers)" ]; }

# docker_start [first]: opens the installed engine and waits; prints exactly what to click on a first launch
docker_start() {
  local kind=${S_DOCKER_KIND:-none} limit=$DOCKER_WAIT i=0 first=${1:-} c
  docker_up && return 0
  case $kind in
    desktop)
      if [ "$S_OS" = Darwin ]; then
        if [ -n "$first" ] || [ -z "${S_DOCKER:-}" ] || [ ! -d "$HOME/Library/Group Containers/group.com.docker" ]; then
          limit=$DOCKER_FIRST_WAIT
          say "  Docker Desktop opens for the first time. In its window:"
          say "    1. Click Accept (Docker Subscription Service Agreement)."
          say "    2. Choose \"Use recommended settings\", click Finish, and type your Mac password if it asks."
          say "    3. Signing in is optional: click Skip (or \"Continue without signing in\"), and skip the survey."
          say "  Waiting up to $((limit / 60)) minutes for Docker…"
        else
          say "  Starting Docker Desktop (waiting up to $limit seconds)…"
        fi
        run_logged "$(state_file logs/docker-open.log)" open -g -a Docker || run_logged "$(state_file logs/docker-open.log)" open -a Docker
      else
        say "  Start Docker Desktop on Windows (it serves WSL too); setup waits up to $limit seconds…"
      fi ;;
    orbstack) say "  Starting OrbStack (waiting up to $limit seconds)…"; run_logged "$(state_file logs/docker-open.log)" open -g -a OrbStack ;;
    rancher) say "  Starting Rancher Desktop (waiting up to $limit seconds)…"; run_logged "$(state_file logs/docker-open.log)" open -g -a "Rancher Desktop" ;;
    colima)
      if [ -d "$HOME/.colima/default" ]; then
        say "  Starting Colima (waiting up to $limit seconds)…"
        run_logged "$(state_file logs/docker-open.log)" colima start
      else
        problem fix LUMEN-DOCKER-NOT-RUNNING "Colima is installed but was never set up." "Its first start downloads a virtual machine image." \
          "Run: colima start --memory 4, then run ./setup.sh again."
        return 1
      fi ;;
    engine)
      problem fix LUMEN-DOCKER-NOT-RUNNING "Docker is installed but not running." "Lumen's database and web search run in Docker." \
        "Start it: sudo systemctl start docker (setup never runs sudo), then run the same command again."
      return 1 ;;
    *) return 1 ;;
  esac
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  while [ "$i" -lt "$limit" ]; do
    if [ -z "${S_DOCKER:-}" ]; then   # the docker command appears once Docker Desktop has run
      if have docker; then S_DOCKER=$(command -v docker)
      elif real_paths; then
        for c in /usr/local/bin/docker "$HOME/.docker/bin/docker" /Applications/Docker.app/Contents/Resources/bin/docker; do
          [ -x "$c" ] && { S_DOCKER=$c; PATH="$(dirname "$c"):$PATH"; break; }
        done
      fi
    fi
    [ -n "${S_DOCKER:-}" ] && docker_up && { line_ok "Docker is running"; S_DOCKER_UP=1; return 0; }
    sleep 3
    i=$((i + 3))
    [ $((i % 30)) -eq 0 ] && say "    still waiting for Docker ($i s)…"
  done
  problem fix LUMEN-DOCKER-NOT-STARTING "Docker did not answer within $limit seconds." \
    "Docker Desktop may be waiting for you (terms not accepted, a question in its window), still starting, or out of disk space." \
    "Look at the Docker Desktop window and answer it. When the whale icon in the menu bar stops moving, run the same command again."
  return 1
}

ollama_up() { [ -n "$(ollama_api /api/version 2)" ]; }

# ollama_start: the app if installed, else `ollama serve` as our child (recorded so stop can end it)
ollama_start() {
  local i=0
  ollama_up && return 0
  if [ "$S_OS" = Darwin ] && [ "${S_OLLAMA_APP:-0}" = 1 ]; then
    say "  Starting the Ollama app (waiting up to $OLLAMA_WAIT seconds)…"
    run_logged "$(state_file logs/ollama-open.log)" open -g -a Ollama
  elif [ "$S_OS" = Linux ] && systemctl list-unit-files ollama.service >/dev/null 2>&1 && systemctl list-unit-files ollama.service 2>/dev/null | grep -q ollama; then
    problem fix LUMEN-OLLAMA-NOT-RUNNING "Ollama is installed as a system service but not running." "Lumen's chat and embedding models run in Ollama." \
      "Start it: sudo systemctl start ollama (setup never runs sudo), then run the same command again."
    return 1
  elif [ -n "${S_OLLAMA:-}" ]; then
    say "  Starting Ollama (ollama serve; waiting up to $OLLAMA_WAIT seconds)…"
    start_bg ollama "$LUMEN_LOG_DIR/ollama.log" "$LUMEN_ROOT" "$S_OLLAMA" serve || return 1
  else
    return 1
  fi
  [ "$LUMEN_DRY_RUN" = 1 ] && return 0
  while [ "$i" -lt "$OLLAMA_WAIT" ]; do
    ollama_up && { line_ok "Ollama is running"; return 0; }
    sleep 1
    i=$((i + 1))
  done
  problem fix LUMEN-OLLAMA-NOT-STARTING "Ollama did not answer within $OLLAMA_WAIT seconds." \
    "It may be updating itself, or another program holds port 11434." \
    "Open Ollama from Applications (or run ollama serve in another terminal) and run the same command again.$( [ -f "$LUMEN_LOG_DIR/ollama.log" ] && printf ' Its log: %s' "$LUMEN_LOG_DIR/ollama.log")"
  return 1
}

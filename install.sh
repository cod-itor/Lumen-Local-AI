#!/bin/sh
# Lumen's one-line installer:
#
#   curl -fsSL https://raw.githubusercontent.com/cod-itor/Lumen-Local-AI/main/install.sh | sh
#
# Puts a copy of Lumen in ~/lumen (LUMEN_HOME changes it) and the command `lumen` in ~/.local/bin, then offers
# to run `lumen setup`. It never uses sudo and never deletes anything. Questions are read from the terminal
# (/dev/tty), so it works when piped; without a terminal it asks nothing and prints the next step.
#
#   LUMEN_HOME      where Lumen goes (default ~/lumen)
#   LUMEN_REPO_URL  where it is cloned from (default the GitHub repository)
#
# POSIX sh. The whole script is one function, called on the last line, so a download cut off halfway runs nothing.

lumen_install() {
  repo=${LUMEN_REPO_URL:-https://github.com/cod-itor/Lumen-Local-AI.git}
  url=https://raw.githubusercontent.com/cod-itor/Lumen-Local-AI/main/install.sh
  home=${HOME:-}
  [ -n "$home" ] || { echo "LUMEN-NO-HOME  HOME is not set, so there is nowhere to install Lumen. Run this from your own login."; return 1; }
  dest=${LUMEN_HOME:-$home/lumen}
  bindir=$home/.local/bin
  need_mb=${LUMEN_INSTALL_NEED_MB:-500}

  say() { printf '%s\n' "$*"; }
  fail() { # <code> <what> <do>
    say ""
    say "$1  $2"
    say "      Do:   $3"
    say ""
    say "Nothing was changed."
    return 1
  }
  have() {
    case ",${LUMEN_FAKE_MISSING:-}," in *",$1,"*) return 1 ;; esac
    command -v "$1" >/dev/null 2>&1
  }

  # Answers come only from the terminal. LUMEN_TTY (tests) names another file to read them from; "none" = no terminal.
  tty=${LUMEN_TTY:-/dev/tty}
  can_ask=0
  if [ "$tty" != none ] && { [ -n "${LUMEN_TTY:-}" ] || { [ -c /dev/tty ] && (exec </dev/tty) 2>/dev/null; }; }; then
    exec 3<"$tty" && can_ask=1
  fi
  ask() { # <question> <default y|n>: 0 = yes. No terminal, Ctrl+D or no answer = the default.
    if [ "$can_ask" != 1 ]; then [ "$2" = y ]; return; fi
    if [ "$2" = y ]; then printf '%s [Y/n] ' "$1"; else printf '%s [y/N] ' "$1"; fi
    if ! IFS= read -r ans <&3; then echo; [ "$2" = y ]; return; fi
    [ -n "${LUMEN_TTY:-}" ] && echo "$ans"
    case $ans in
      [Yy] | [Yy][Ee][Ss]) return 0 ;;
      [Nn] | [Nn][Oo]) return 1 ;;
      *) [ "$2" = y ] ;;
    esac
  }

  say "Lumen installer"

  # ---- the computer
  os=${LUMEN_FAKE_OS:-$(uname -s 2>/dev/null)}
  case $os in
    Darwin) kind=macOS ;;
    Linux)
      kind=Linux
      if [ -n "${LUMEN_FAKE_WSL:-}" ] || grep -qi microsoft /proc/version 2>/dev/null; then kind="Linux (WSL)"; fi ;;
    *)
      say ""
      say "LUMEN-OS  This computer runs $os. Lumen runs on macOS and Linux only."
      say "      Do:   On Windows, use WSL (Linux inside Windows): open PowerShell as administrator, run"
      say "              wsl --install"
      say "            restart, open Ubuntu from the Start menu, and run the same line there."
      say ""
      say "Nothing was changed."
      return 1 ;;
  esac
  say "  This computer: $kind"

  if ! have git; then
    case $kind in
      macOS) gdo="Install Apple's command line tools (they include git): xcode-select --install, then run this line again." ;;
      *) gdo="Install git with your package manager (Ubuntu/Debian: sudo apt install git; Fedora: sudo dnf install git), then run this line again." ;;
    esac
    fail LUMEN-NO-GIT "git is not installed; Lumen is downloaded with git." "$gdo"
    return 1
  fi
  if ! have bash; then
    fail LUMEN-NO-BASH "bash is not installed; Lumen's setup and start scripts need it." \
      "Install bash with your package manager (Ubuntu/Debian: sudo apt install bash), then run this line again."
    return 1
  fi
  bv=$(bash -c 'echo "${BASH_VERSINFO[0]:-0}.${BASH_VERSINFO[1]:-0}"' 2>/dev/null)
  bmaj=${bv%%.*} bmin=${bv#*.}
  case $bmaj$bmin in '' | *[!0-9]*) bmaj=0 bmin=0 ;; esac
  if [ "$bmaj" -lt 3 ] || { [ "$bmaj" = 3 ] && [ "$bmin" -lt 2 ]; }; then
    fail LUMEN-OLD-BASH "bash ${bv:-?} is too old; Lumen's scripts need bash 3.2 or newer (macOS comes with 3.2)." \
      "Install a newer bash (macOS: brew install bash; Linux: your package manager), then run this line again."
    return 1
  fi

  # ---- the folder
  if [ -e "$dest" ] && [ ! -d "$dest" ]; then
    fail LUMEN-FOLDER-TAKEN "$dest exists and is a file, not a folder." \
      "Move it away, or install somewhere else: curl -fsSL $url | LUMEN_HOME=\$HOME/other-folder sh"
    return 1
  fi
  if [ -d "$dest" ] && [ -n "$(ls -A "$dest" 2>/dev/null)" ]; then
    if [ -f "$dest/start.sh" ] && [ -f "$dest/setup.sh" ] && [ -f "$dest/scripts/lumen" ] && [ -d "$dest/.git" ]; then
      say "  Lumen is already installed in $dest."
      if ask "  Update it now (git pull --ff-only)?" n; then
        if [ -n "$(git -C "$dest" status --porcelain 2>/dev/null)" ]; then
          say "  Not updated: $dest has local changes (git status shows them). Keep or undo them, then run: lumen update"
        elif git -C "$dest" pull --ff-only -q; then
          say "  Updated to $(git -C "$dest" log -1 --format='%h (%cd)' --date=short 2>/dev/null)."
        else
          say "  The update did not work (see the git message above). Lumen is unchanged; try again later with: lumen update"
        fi
      else
        say "  Left as it is (update later with: lumen update)."
      fi
    else
      fail LUMEN-FOLDER-TAKEN "$dest already exists and is not a copy of Lumen." \
        "Move it away, or install somewhere else: curl -fsSL $url | LUMEN_HOME=\$HOME/other-folder sh"
      return 1
    fi
  else
    parent=$(dirname "$dest")
    if ! mkdir -p "$parent" 2>/dev/null || [ ! -w "$parent" ]; then
      fail LUMEN-NO-WRITE "You cannot write to $parent." \
        "Install in a folder of your own: curl -fsSL $url | LUMEN_HOME=\$HOME/lumen sh (never with sudo)."
      return 1
    fi
    free=${LUMEN_FAKE_DISK_MB:-$(df -Pk "$parent" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }')}
    if [ -n "$free" ] && [ "$free" -lt "$need_mb" ]; then
      fail LUMEN-DISK "Only $free MB is free on the disk that holds $parent; the download needs about $need_mb MB." \
        "Free some space (setup needs several GB more for the models), then run this line again."
      return 1
    fi
    say "  Checking $repo …"
    if ! GIT_TERMINAL_PROMPT=0 git ls-remote --heads "$repo" main >/dev/null 2>&1; then
      fail LUMEN-NO-NETWORK "Could not reach $repo." \
        "Check the internet connection (a proxy or firewall can block GitHub), then run this line again."
      return 1
    fi
    say "  Downloading Lumen into $dest …"
    if ! GIT_TERMINAL_PROMPT=0 git clone -q --depth 1 --branch main "$repo" "$dest"; then
      fail LUMEN-CLONE "The download did not finish (see git's message above)." \
        "Run this line again. If a half-finished folder $dest was left, move it away first."
      return 1
    fi
  fi

  # ---- the command
  if [ ! -f "$dest/scripts/lumen" ]; then
    fail LUMEN-INCOMPLETE "$dest has no scripts/lumen, so it is an older or incomplete copy of Lumen." \
      "Update it (cd \"$dest\" && git pull --ff-only), then run this line again."
    return 1
  fi
  chmod +x "$dest/scripts/lumen" 2>/dev/null
  link_ok=1
  if ! mkdir -p "$bindir" 2>/dev/null; then
    say "  Could not make $bindir; use Lumen through its folder: $dest/scripts/lumen"
    link_ok=0
  elif [ -e "$bindir/lumen" ] && [ ! -L "$bindir/lumen" ]; then
    say "  $bindir/lumen already exists and is not Lumen's link; it was left alone. Use: $dest/scripts/lumen"
    link_ok=0
  else
    ln -sfn "$dest/scripts/lumen" "$bindir/lumen" || link_ok=0
  fi
  cmd=lumen
  [ "$link_ok" = 1 ] || cmd="$dest/scripts/lumen"

  # ---- PATH
  path_line='export PATH="$HOME/.local/bin:$PATH"'
  if [ "$link_ok" = 1 ]; then
    case ":${PATH:-}:" in
      *":$bindir:"*) ;;
      *)
        say ""
        say "  $bindir is not on your PATH yet, so the shell cannot find the command lumen."
        say "  Add it with the line for your shell:"
        say "    zsh:   echo '$path_line' >> ~/.zshrc"
        say "    bash:  echo '$path_line' >> ~/.bashrc$([ "$kind" = macOS ] && echo '   (macOS: ~/.bash_profile)')"
        say "    fish:  fish_add_path ~/.local/bin"
        sh_name=$(basename "${SHELL:-sh}")
        rc=''
        case $sh_name in
          zsh) rc=$home/.zshrc ;;
          bash) if [ "$kind" = macOS ]; then rc=$home/.bash_profile; else rc=$home/.bashrc; fi ;;
          fish) rc=$home/.config/fish/config.fish ;;
        esac
        if [ -n "$rc" ] && ask "  Add it to ${rc#"$home"/} for you?" n; then
          if [ "$sh_name" = fish ]; then add='fish_add_path $HOME/.local/bin'; else add=$path_line; fi
          mkdir -p "$(dirname "$rc")"
          if grep -qxF "$add" "$rc" 2>/dev/null; then say "  It is already in ${rc#"$home"/}."
          else printf '\n# Lumen\n%s\n' "$add" >>"$rc" && say "  Added to ${rc#"$home"/}. Open a new terminal for it to count."; fi
        else
          cmd="$bindir/lumen"
        fi ;;
    esac
  fi

  # ---- setup now?
  ran=0
  if [ "$can_ask" = 1 ] && [ -z "${LUMEN_TTY:-}" ]; then
    say ""
    if ask "Run lumen setup now (it checks this computer and asks what to install)?" y; then
      ran=1
      "$dest/scripts/lumen" setup </dev/tty
    fi
  elif [ "$can_ask" = 1 ]; then
    ask "Run lumen setup now (it checks this computer and asks what to install)?" n && { ran=1; "$dest/scripts/lumen" setup <&3; }
  fi
  [ "$ran" = 1 ] || { say ""; say "Next: set Lumen up with: $cmd setup"; }

  say ""
  say "Installed in: $dest"
  say "Set it up:    $cmd setup"
  say "Start it:     $cmd"
  return 0
}

lumen_install "$@"

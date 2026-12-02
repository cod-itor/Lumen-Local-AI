# install.sh (the one-line installer) and the lumen command: a fake HOME per case and a local bare repository
# (made in the test folder from this copy's scripts), so nothing is downloaded and the real ~/.local/bin is untouched.

I_TMP="$T_TMP/install"
I_WORK="$I_TMP/work"
I_REPO="$I_TMP/repo.git"
i_git() { git -c user.name=test -c user.email=test@example.com -c init.defaultBranch=main "$@"; }
mkdir -p "$I_WORK/scripts" "$I_WORK/ai-service"
(cd "$T_ROOT" && cp -p install.sh setup.sh start.sh "$I_WORK/" && cp -p scripts/lumen "$I_WORK/scripts/" && cp -Rp scripts/lib "$I_WORK/scripts/")
chmod +x "$I_WORK/install.sh" "$I_WORK/setup.sh" "$I_WORK/start.sh" "$I_WORK/scripts/lumen"
echo 'version = 1' >"$I_WORK/ai-service/uv.lock"
(cd "$I_WORK" && i_git init -q && i_git add -A && i_git commit -qm one && i_git clone -q --bare . "$I_REPO" && i_git remote add origin "$I_REPO")

# a new commit in the bare repository: i_push <file> <text>
i_push() { (cd "$I_WORK" && mkdir -p "$(dirname "$1")" && echo "$2" >"$1" && i_git add -A && i_git commit -qm "$2" && i_git push -q origin main); }

i_new_home() { N=$((N + 1)); IH="$T_TMP/case$N/home"; mkdir -p "$IH"; OUT_FILE="$T_TMP/case$N/out.txt"; }
I_PATH="/usr/bin:/bin:/usr/sbin:/sbin"
# inst: the installer as the README runs it (piped into sh), no terminal unless E sets LUMEN_TTY to an answers file
inst() {
  # shellcheck disable=SC2086
  env -i HOME="$IH" PATH="$I_PATH" SHELL=/bin/zsh TERM=dumb LUMEN_TTY=none LUMEN_REPO_URL="file://$I_REPO" ${E:-} \
    sh -c 'cat "$1" | sh' _ "$I_WORK/install.sh" >"$OUT_FILE" 2>&1 </dev/null
  RC=$?
  OUT=$(cat "$OUT_FILE")
}
# lm <args…>: the lumen command through its link
lm() {
  # shellcheck disable=SC2086
  env -i HOME="$IH" PATH="$I_PATH" TERM=dumb LUMEN_TTY=none ${E:-} "${LM:-$IH/.local/bin/lumen}" "$@" >"$OUT_FILE" 2>&1 </dev/null
  RC=$?
  OUT=$(cat "$OUT_FILE")
}
answers() { printf '%s\n' "$@" >"$T_TMP/case$N/answers"; echo "LUMEN_TTY=$T_TMP/case$N/answers"; }

case_begin "piped, no terminal: clones, links lumen, prints the PATH lines and the three closing lines"
i_new_home
inst
expect_rc 0
[ -f "$IH/lumen/start.sh" ] && [ -d "$IH/lumen/.git" ] || bad "Lumen was not cloned into ~/lumen"
[ -L "$IH/.local/bin/lumen" ] || bad "no link in ~/.local/bin"
[ "$(git -C "$IH/lumen" rev-parse --is-shallow-repository 2>/dev/null)" = true ] || bad "the clone is not shallow"
expect_out "is not on your PATH yet" "zsh:   echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc" \
  "bash:  echo" "fish:  fish_add_path ~/.local/bin" "Next: set Lumen up with: $IH/.local/bin/lumen setup" \
  "Installed in: $IH/lumen" "Set it up:    $IH/.local/bin/lumen setup" "Start it:     $IH/.local/bin/lumen"
[ -e "$IH/.zshrc" ] && bad ".zshrc was written without asking"
case_end

case_begin "lumen help, where, version; an unknown word shows help"
lm help
expect_rc 0
expect_out "Usage: lumen [command]" "lumen uninstall"
lm where
expect_out "Lumen folder:   $IH/lumen" "Command link:   $IH/.local/bin/lumen" "(never shown here)"
lm version
expect_out "Lumen " "from "
lm frobnicate
expect_rc 2
expect_out "Unknown command: frobnicate" "Usage: lumen"
case_end

case_begin "run again without a terminal: says it is installed, pulls nothing"
i_push extra.txt two
inst
expect_rc 0
expect_out "Lumen is already installed in $IH/lumen." "Left as it is"
[ -f "$IH/lumen/extra.txt" ] && bad "it pulled without asking"
case_end

case_begin "run again on a terminal: the update is offered and done with --ff-only"
E="$(answers y n n)" inst
expect_rc 0
expect_out "Update it now (git pull --ff-only)? [y/N] y" "Updated to"
expect_file "$IH/lumen/extra.txt"
case_end

case_begin "lumen update: refused with local changes; then pulls; says lumen setup when libraries changed"
echo changed >>"$IH/lumen/setup.sh"
lm update
expect_rc 1
expect_out LUMEN-LOCAL-CHANGES "Not updated" "setup.sh"
git -C "$IH/lumen" checkout -q -- setup.sh
i_push ai-service/uv.lock "version = 2"
lm update
expect_rc 0
expect_out "Updated to" "run lumen setup before the next start"
lm update
expect_out "Lumen is already up to date."
case_end

case_begin "a terminal answer adds the PATH line to the shell's file, once"
i_new_home
E="$(answers y n)" inst
expect_rc 0
expect_out "Added to .zshrc"
[ "$(grep -cxF 'export PATH="$HOME/.local/bin:$PATH"' "$IH/.zshrc")" = 1 ] || bad "the line is not in .zshrc once"
E="$(answers n y n)" inst
expect_out "It is already in .zshrc"
[ "$(grep -cxF 'export PATH="$HOME/.local/bin:$PATH"' "$IH/.zshrc")" = 1 ] || bad "the line was added twice"
E="PATH=$IH/.local/bin:$I_PATH" inst
expect_no_out "is not on your PATH"
expect_out "Start it:     lumen"
case_end

case_begin "the folder holds something else: stops, touches nothing"
i_new_home
mkdir -p "$IH/lumen" && echo mine >"$IH/lumen/notes.txt"
inst
expect_rc 1
expect_out LUMEN-FOLDER-TAKEN "is not a copy of Lumen" "LUMEN_HOME=" "Nothing was changed."
[ "$(cat "$IH/lumen/notes.txt")" = mine ] && [ ! -e "$IH/lumen/.git" ] || bad "the folder was changed"
[ -e "$IH/.local/bin/lumen" ] && bad "a link was made"
case_end

case_begin "no git, Windows, no network, no disk space, no write access: a plain message and the next step"
i_new_home
E="LUMEN_FAKE_MISSING=git LUMEN_FAKE_OS=Darwin" inst
expect_rc 1
expect_out LUMEN-NO-GIT "xcode-select --install" "Nothing was changed."
E="LUMEN_FAKE_MISSING=git LUMEN_FAKE_OS=Linux" inst
expect_out "sudo apt install git"
E="LUMEN_FAKE_OS=MINGW64_NT-10.0" inst
expect_rc 1
expect_out LUMEN-OS "Lumen runs on macOS and Linux only" "wsl --install"
E="LUMEN_REPO_URL=file:///nonexistent/lumen.git" inst
expect_rc 1
expect_out LUMEN-NO-NETWORK "Check the internet connection"
E="LUMEN_FAKE_DISK_MB=100" inst
expect_rc 1
expect_out LUMEN-DISK "Only 100 MB is free"
mkdir -p "$IH/locked" && chmod 555 "$IH/locked"
E="LUMEN_HOME=$IH/locked/lumen" inst
expect_rc 1
expect_out LUMEN-NO-WRITE "never with sudo"
chmod 755 "$IH/locked"
[ -e "$IH/lumen" ] && bad "something was cloned"
case_end

case_begin "lumen passes each command and its flags to start.sh and setup.sh; check runs both checks"
FAKE="$T_TMP/case$N/fake lumen"
mkdir -p "$FAKE/scripts" "$IH/.local/bin"
cp "$I_WORK/scripts/lumen" "$FAKE/scripts/lumen"
for s in setup start; do printf '#!/usr/bin/env bash\necho "%s.sh $*"\n' "$s" >"$FAKE/$s.sh"; done
ln -s "$FAKE/scripts/lumen" "$IH/.local/bin/lumen2"
ln -s "$IH/.local/bin/lumen2" "$IH/.local/bin/lumen3"
LM="$IH/.local/bin/lumen3"
lm; expect_out "start.sh "
lm --no-open; expect_out "start.sh --no-open"
lm start --no-setup; expect_out "start.sh --no-setup"
lm stop; expect_out "start.sh --stop"
lm status; expect_out "start.sh --status"
lm setup --yes; expect_out "setup.sh --yes"
lm check --no-color; expect_out "setup.sh --check --no-color" "start.sh --check --no-color"
LM=''
case_end

case_begin "lumen logs: lists the logs, shows one with secrets removed"
i_new_home
inst
mkdir -p "$IH/lumen/logs"
printf '%s\n' "started fine" "DB_PASSWORD=hunter2secret" "url jdbc:postgresql://learnai:pw@localhost:5433/learnai" >"$IH/lumen/logs/backend.log"
lm logs
expect_out "backend" "logs/backend.log"
lm logs backend
expect_rc 0
expect_out "started fine" "<removed>"
expect_no_out hunter2secret "learnai:pw"
lm logs nothing
expect_rc 1
expect_out "No log called nothing"
case_end

case_begin "lumen uninstall: without a terminal removes nothing; yes to the link removes only the link"
lm uninstall
expect_out "docker volume rm lumen_pgdata" "ollama rm llama3.2 embeddinggemma" "The command link is kept." "The folder is kept."
[ -L "$IH/.local/bin/lumen" ] || bad "the link was removed without a yes"
E="$(answers y n)" lm uninstall
expect_out "Removed $IH/.local/bin/lumen." "The folder is kept."
[ -e "$IH/.local/bin/lumen" ] && bad "the link is still there"
[ -f "$IH/lumen/start.sh" ] || bad "the folder was touched"
case_end

case_begin "the lumen command whose folder is gone says how to install again"
LM="$IH/lumen/scripts/lumen"
mv "$IH/lumen/start.sh" "$IH/lumen/start.sh.away"
lm where
expect_rc 1
expect_out LUMEN-NOT-FOUND "install.sh | sh"
mv "$IH/lumen/start.sh.away" "$IH/lumen/start.sh"
LM=''
case_end

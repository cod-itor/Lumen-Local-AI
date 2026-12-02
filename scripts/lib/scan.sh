# The setup scan: collects every fact and every problem without changing anything, then prints one report.
# Facts land in S_* variables; problems in the list in common.sh. Nothing here downloads, installs or writes,
# except a write test in a folder it makes and removes itself.

NEED_OLLAMA=0.11.10 NEED_JAVA=21 NEED_UV=0.5.0 NEED_NODE=20.9 NEED_MACOS=14

# Shell variables that would change what Lumen's services do. start.sh removes them for the services it starts;
# the scan only names them (never their values).
HAZARD_VARS="OLLAMA_HOST DATABASE_URL DB_URL DB_USERNAME DB_PASSWORD SERVER_PORT SERVER_ADDRESS PUBLIC_URL JWT_SECRET
JWT_ACCESS_MINUTES JWT_REFRESH_DAYS AI_SERVICE_URL AI_SERVICE_WS_URL AI_SERVICE_TOKEN INTERNAL_TOKEN STORAGE_DIR
AI_PROFILE APP_NAME OLLAMA_CHAT_MODEL OLLAMA_EMBED_MODEL OLLAMA_KEEP_ALIVE EMBED_DIM SEARXNG_URL MODELS_DIR RULES_DIR
TRANSLATION_MODEL_DIR WHISPER_EN_MODEL WHISPER_KM_MODEL_DIR IMAGE_BACKEND IMAGE_MODEL REMBG_MODEL IDLE_UNLOAD_MINUTES
LOG_PROMPTS HF_TOKEN HOST PORT BACKEND_URL NEXT_PUBLIC_WS_URL NEXT_PUBLIC_APP_ORIGIN NEXT_PUBLIC_LUMEN_DEMO NODE_ENV
JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS MAVEN_OPTS MAVEN_ARGS PYTHONPATH PYTHONHOME PYTHONSTARTUP
UV_PROJECT_ENVIRONMENT UV_PYTHON UV_SYSTEM_PYTHON UV_OFFLINE UV_NO_SYNC UV_FROZEN COMPOSE_PROJECT_NAME COMPOSE_FILE
COMPOSE_PROFILES COMPOSE_ENV_FILES DOCKER_DEFAULT_PLATFORM HF_HUB_OFFLINE TRANSFORMERS_OFFLINE HF_ENDPOINT
HF_HUB_ENABLE_HF_TRANSFER GUARD_CONTENT_CLASSIFIER GUARD_INJECTION_CLASSIFIER"

hazard_vars_set() { # names (never values) of exported hazard variables, plus any FEATURE_* or SPRING_*
  local names v out=''
  names=$(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p')
  for v in $names; do
    case " $(printf '%s' "$HAZARD_VARS" | tr '\n' ' ') " in
      *" $v "*) out="$out $v" ;;
      *) case $v in FEATURE_* | SPRING_*) out="$out $v" ;; esac ;;
    esac
  done
  printf '%s' "${out# }"
}

# ------------------------------------------------------------------ this computer

scan_computer() {
  local os arch v glibc swap_total swap_used
  os=$(lumen_os) arch=$(lumen_arch)
  S_OS=$os S_ARCH=$arch S_PLATFORM=other S_OS_LABEL=$os
  case $os in
    Darwin)
      S_MACOS=${LUMEN_FAKE_MACOS:-$(sw_vers -productVersion 2>/dev/null)}
      S_OS_LABEL="macOS $S_MACOS"
      S_CHIP=${LUMEN_FAKE_CHIP:-$(sysctl -n machdep.cpu.brand_string 2>/dev/null)}
      S_ROSETTA=${LUMEN_FAKE_ROSETTA:-$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)}
      if [ "$arch" = arm64 ]; then
        S_PLATFORM=mac-arm
      elif [ "$S_ROSETTA" = 1 ] || [ "${LUMEN_FAKE_ARM_CAPABLE:-$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)}" = 1 ]; then
        S_PLATFORM=mac-arm S_ROSETTA=1
      else
        S_PLATFORM=mac-intel
      fi
      if [ "$S_ROSETTA" = 1 ]; then
        problem stop LUMEN-ROSETTA "This terminal runs under Rosetta (as an Intel program) on an Apple Silicon Mac." \
          "Every tool would install and run its Intel version; the AI service cannot be installed that way." \
          "Quit this terminal. In Finder > Applications > Utilities, select Terminal, choose File > Get Info, untick
\"Open using Rosetta\", open Terminal again and run: ./setup.sh"
      fi
      if [ "$S_PLATFORM" = mac-intel ]; then
        problem stop LUMEN-MAC-INTEL "This Mac has an Intel processor." \
          "The AI service's model libraries (MLX, CTranslate2 builds, the pinned Python packages) exist only for Apple Silicon Macs." \
          "Use a Mac with an Apple chip (M1 or newer), or look at the demo version: cd frontend && npm ci && npm run dev:demo"
      fi
      if [ -n "$S_MACOS" ] && ! ver_ge "$S_MACOS" "$NEED_MACOS"; then
        problem stop LUMEN-MACOS-OLD "This Mac runs macOS $S_MACOS." \
          "Lumen's Python libraries and current Docker Desktop and Ollama need macOS 14 (Sonoma) or newer." \
          "Update macOS (Apple menu > System Settings > General > Software Update), then run ./setup.sh again.
Or look at the demo version: cd frontend && npm ci && npm run dev:demo"
      fi
      [ "${LUMEN_FAKE_VM:-$(sysctl -n kern.hv_vmm_present 2>/dev/null || echo 0)}" = 1 ] &&
        problem warn LUMEN-VM "Lumen runs inside a virtual machine." "Models run on the processor only and much slower; memory is what the VM was given." \
          "Give the VM at least 8 GB of memory, or run Lumen on the Mac itself."
      [ -n "${SSH_CONNECTION:-}" ] && [ -z "${LUMEN_FAKE_OS:-}" ] &&
        problem warn LUMEN-SSH "You are connected over SSH." "Docker Desktop and the Ollama app only start when someone is logged in at the Mac's screen." \
          "Log in at the Mac once (or use the command-line Ollama: brew install ollama). Open Lumen with an SSH tunnel: ssh -L 3000:localhost:3000 <this Mac>"
      ;;
    Linux)
      v=$(uname -r 2>/dev/null)
      case "${LUMEN_FAKE_WSL:-$v}" in
        *[Mm]icrosoft-standard* | *WSL2* | wsl2) S_PLATFORM=wsl2 S_OS_LABEL="Linux in WSL2" ;;
        *Microsoft* | wsl1) S_PLATFORM=wsl1 S_OS_LABEL="Linux in WSL1" ;;
        *) S_PLATFORM=linux S_OS_LABEL="Linux $(awk -F= '$1 == "PRETTY_NAME" { gsub(/"/, "", $2); print $2 }' /etc/os-release 2>/dev/null)" ;;
      esac
      if [ "$S_PLATFORM" = wsl1 ]; then
        problem stop LUMEN-WSL1 "This is WSL version 1." "Docker cannot run in WSL 1; Lumen needs WSL 2." \
          "In Windows PowerShell: wsl --set-version <your Ubuntu> 2 (turn on virtualization in the BIOS if it asks), then run ./setup.sh in that Ubuntu."
      fi
      glibc=${LUMEN_FAKE_GLIBC:-$(ldd --version 2>&1 | awk 'NR == 1 { print $NF }')}
      if ldd --version 2>&1 | grep -qi musl || [ "$glibc" = musl ]; then
        problem stop LUMEN-LINUX-MUSL "This Linux uses musl (for example Alpine)." "The Python, Java and Node builds Lumen uses need glibc." \
          "Use Ubuntu 22.04 or newer, or Debian 12."
      elif [ -n "$glibc" ] && printf '%s' "$glibc" | grep -Eq '^[0-9]+\.[0-9]+$' && ! ver_ge "$glibc" 2.28; then
        problem stop LUMEN-LINUX-OLD "This Linux is too old (glibc $glibc)." "Lumen's libraries need glibc 2.28 or newer." \
          "Use Ubuntu 22.04 or newer, or Debian 12."
      fi
      case $arch in
        x86_64) ;;
        aarch64 | arm64) problem warn LUMEN-LINUX-ARM "This is ARM64 Linux." "Lumen was built and tested on Apple Silicon Macs; ARM64 Linux has not been tested." "Expect rough edges; report what fails." ;;
      esac
      problem warn LUMEN-LINUX-UNTESTED "Linux is not tested." "Lumen was built and tested on macOS. setup.sh shows the install commands instead of running them." \
        "Install the missing tools with the commands shown. Image generation is not available on Linux."
      [ -n "${PREFIX:-}" ] && case $PREFIX in *com.termux*) S_PLATFORM=tablet ;; esac
      [ -e /dev/.cros_milestone ] && problem warn LUMEN-CHROMEBOOK "This is a Chromebook's Linux container." \
        "Its memory and disk are small, and Docker may not run in it." "Give the Linux container more disk (Settings > Developers > Linux), or use a Mac."
      [ "${CODESPACES:-}" = true ] || [ -n "${REMOTE_CONTAINERS:-}" ] && problem warn LUMEN-CODESPACES "This runs in a cloud or dev container." \
        "There is no GPU, and the website must be forwarded to your browser." "Forward port 3000 in your editor; expect slow answers."
      ;;
    MINGW* | MSYS* | CYGWIN* | Windows*)
      S_PLATFORM=windows S_OS_LABEL="Windows ($os)"
      problem stop LUMEN-OS-WINDOWS "This is Windows (Git Bash, MSYS2 or Cygwin)." \
        "Lumen's services need Linux or macOS; Docker, Ollama and the scripts do not run in Git Bash." \
        "Install WSL 2 with Ubuntu (in PowerShell: wsl --install), clone Lumen inside Ubuntu's home folder and run ./setup.sh there.
Or look at the demo version: cd frontend && npm ci && npm run dev:demo"
      ;;
    *)
      problem stop LUMEN-OS-UNKNOWN "This system ($os) is not supported." "Lumen runs on macOS (Apple Silicon) and, untested, on Linux." \
        "Use a Mac with an Apple chip. To look at the app only: cd frontend && npm ci && npm run dev:demo"
      ;;
  esac
  case $arch in
    arm64 | aarch64 | x86_64) ;;
    *)
      problem stop LUMEN-CPU-UNSUPPORTED "This processor type ($arch) is not supported." \
        "Lumen's libraries exist only for 64-bit ARM and x86 computers." "Use a 64-bit computer (an Apple Silicon Mac is the tested one)."
      ;;
  esac
  [ "$S_PLATFORM" = tablet ] && problem stop LUMEN-TABLET "This is a phone or tablet terminal (Termux or iSH)." \
    "Lumen needs Docker, Java and several GB of memory, which phones and tablets do not offer." \
    "Use a computer. Open the demo version on a computer to look at the app: cd frontend && npm ci && npm run dev:demo"

  # Memory, processor, swap
  S_MEM_MB=$(mem_mb) S_CORES=$(cpu_cores)
  if [ "$S_MEM_MB" -gt 0 ] && [ "$S_MEM_MB" -lt 3500 ]; then
    problem stop LUMEN-MEM-TOO-SMALL "This computer has $(mb_to_gb "$S_MEM_MB") GB of memory." \
      "Lumen's own services (database, search, backend, AI service, website) need about 4 to 6 GB before any model." \
      "Look at the demo version instead, which runs in the browser: cd frontend && npm ci && npm run dev:demo (http://localhost:3100)"
  elif [ "$S_MEM_MB" -gt 0 ] && [ "$S_MEM_MB" -lt 7000 ]; then
    problem warn LUMEN-MEM-SMALL "This computer has $(mb_to_gb "$S_MEM_MB") GB of memory." \
      "That is enough for Lumen's services, documents and search, but not for a chat model on this computer." \
      "Choose \"Chat with my own model only\" and add a browser model in Settings > Models. Close other apps while Lumen runs."
  elif [ "$S_MEM_MB" -gt 0 ] && [ "$S_MEM_MB" -lt 13000 ]; then
    problem warn LUMEN-MEM-8GB "This computer has $(mb_to_gb "$S_MEM_MB") GB of memory." \
      "The normal chat model and Lumen's services together leave little for your browser." \
      "Pick a smaller chat model or your own model; leave Image generation off; close other apps while Lumen runs."
  fi
  if [ "$S_CORES" -le 4 ]; then
    problem warn LUMEN-CPU-FEW "This computer has $S_CORES processor cores." "Voice input and the builds will be slow." \
      "Leave voice input off, or expect a delay of a few seconds while speaking."
  fi
  if [ "$S_OS" = Darwin ] && [ -z "${LUMEN_FAKE_MEM_MB:-}" ]; then
    S_MEM_FREE_PCT=$(memory_pressure 2>/dev/null | awk -F': ' '/free percentage/ { gsub(/%/, "", $2); print $2 }')
    read -r swap_total swap_used <<<"$(sysctl -n vm.swapusage 2>/dev/null | awk '{ gsub(/M/, ""); print int($3), int($6) }')"
  elif [ -r /proc/meminfo ] && [ -z "${LUMEN_FAKE_MEM_MB:-}" ]; then
    S_MEM_FREE_PCT=$(awk '/^MemTotal:/ { t = $2 } /^MemAvailable:/ { a = $2 } END { if (t) print int(a * 100 / t) }' /proc/meminfo)
    read -r swap_total swap_used <<<"$(awk '/^SwapTotal:/ { t = $2 } /^SwapFree:/ { f = $2 } END { print int(t / 1024), int((t - f) / 1024) }' /proc/meminfo)"
    [ "${swap_total:-0}" = 0 ] && [ "$S_MEM_MB" -lt 13000 ] && problem warn LUMEN-LINUX-NO-SWAP "This Linux has no swap." \
      "When memory runs out, Linux stops Ollama, Java or the AI service at once instead of slowing down." \
      "Add a swap file (for example 4 GB): sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile"
  fi
  swap_used=${LUMEN_FAKE_SWAP_USED_MB:-${swap_used:-0}} swap_total=${swap_total:-0}
  S_SWAP_USED_MB=$swap_used
  if [ "$swap_used" -gt 4096 ]; then
    problem warn LUMEN-SWAP-HEAVY "The computer already uses $(mb_to_gb "$swap_used") GB of swap." \
      "Memory is full before Lumen starts, so answers will be slow and the computer may stall." \
      "Close apps you do not need (browser tabs, other projects), or restart the computer, before you start Lumen."
  fi

  # Free disk: project, home folder, temp folder; files left on Linux
  S_DISK_FREE_MB=$(disk_free_mb "$LUMEN_ROOT") S_HOME_FREE_MB=$(disk_free_mb "$HOME") S_TMP_FREE_MB=$(disk_free_mb "$(temp_dir)")
  S_DISK_SAME=1
  [ "$(disk_device "$LUMEN_ROOT")" != "$(disk_device "$HOME")" ] && S_DISK_SAME=0
  if [ "${S_DISK_FREE_MB:-0}" -lt 2048 ]; then
    problem fix LUMEN-DISK-FULL "Only $(mb_to_gb "$S_DISK_FREE_MB") GB is free on the disk that holds Lumen." \
      "Lumen needs at least 4 GB for its programs, plus the features you choose." \
      "Free some space (empty the Trash, remove old downloads), then run ./setup.sh again.
On a Mac, deleted files can take a while to show as free (local snapshots): wait a few minutes or restart."
  fi
  if [ "$S_DISK_SAME" = 0 ] && [ "${S_HOME_FREE_MB:-0}" -lt 4096 ]; then
    problem warn LUMEN-DISK-HOME "Your home folder's disk has only $(mb_to_gb "$S_HOME_FREE_MB") GB free." \
      "Ollama models, Docker images and the download caches go to the home folder, not to Lumen's folder." \
      "Free space on that disk, or move Ollama's models: set OLLAMA_MODELS to a folder on the bigger disk before the Ollama server starts."
  fi
  if [ "$S_OS" = Linux ] && { [ "${LUMEN_FAKE_TMPFS:-}" = 1 ] || { real_paths && [ "$(stat -f -c %T "$(temp_dir)" 2>/dev/null)" = tmpfs ]; }; }; then
    problem warn LUMEN-TMP-RAM "The temporary folder ($(temp_dir)) is kept in memory (tmpfs)." \
      "Preparing Khmer translation or Khmer voice puts about 6 GB there, which would fill your memory." \
      "Use a folder on disk for that step: mkdir -p ~/lumen-tmp && TMPDIR=~/lumen-tmp ./setup.sh"
  fi
  if [ "$S_OS" = Linux ]; then
    v=${LUMEN_FAKE_INODES_PCT:-}
    [ -z "$v" ] && real_paths && v=$(df -Pi "$LUMEN_ROOT" 2>/dev/null | awk 'NR == 2 { gsub(/%/, "", $5); print $5 }')
    [ -n "$v" ] && [ "$v" != - ] && [ "$v" -ge 95 ] && problem fix LUMEN-DISK-INODES "The disk has almost no file entries left ($v % used)." \
      "Lumen's libraries are hundreds of thousands of small files; the disk runs out of entries before it runs out of space." \
      "Delete folders with many small files you do not need (old node_modules, caches: npm cache clean --force), then run ./setup.sh again."
  fi

  # Power
  S_POWER=''
  if [ "$S_OS" = Darwin ] || [ -n "${LUMEN_FAKE_BATTERY:-}" ]; then
    v=${LUMEN_FAKE_BATTERY:-$(pmset -g batt 2>/dev/null | awk 'NR == 1 && /Battery Power/ { b = 1 } NR == 2 { match($0, /[0-9]+%/); if (b) print substr($0, RSTART, RLENGTH - 1) }')}
    [ -n "$v" ] && S_POWER="on battery ($v %)"
    if [ -n "$v" ] && [ "$v" -lt 50 ]; then
      problem warn LUMEN-POWER-BATTERY "The computer is on battery ($v %)." \
        "Setup downloads several GB and builds two programs; that can take 30 minutes or more." "Plug in the charger, then continue."
    fi
    if [ "${LUMEN_FAKE_LOWPOWER:-$(pmset -g 2>/dev/null | awk '/lowpowermode/ { print $2 }')}" = 1 ]; then
      problem warn LUMEN-POWER-LOW "Low Power Mode is on." "It slows the processor and graphics chip, so answers and builds take longer." \
        "Turn it off in System Settings > Battery > Low Power Mode."
    fi
  fi
}

# ------------------------------------------------------------------ the project folder

scan_files() {
  local d fstype me owner list f bad
  me=$(id -un)
  # Disk format: symlinks and file modes must work (exFAT, FAT, NTFS and network shares cannot)
  d="$LUMEN_ROOT/.lumen-fs-test.$$"
  if [ -n "${LUMEN_FAKE_FS:-}" ]; then
    fstype=$LUMEN_FAKE_FS
  elif mkdir "$d" 2>/dev/null; then
    if ln -s x "$d/l" 2>/dev/null && : >"$d/f" && chmod 755 "$d/f" && [ -x "$d/f" ] && chmod 644 "$d/f" && [ ! -x "$d/f" ]; then
      fstype=ok
    else
      if [ "$S_OS" = Darwin ]; then
        fstype=$(mount | awk -v d="$(disk_device "$LUMEN_ROOT")" '$1 == d { sub(/^[^(]*\(/, ""); sub(/[,)].*/, ""); print; exit }')
      else
        fstype=$(df -PT "$LUMEN_ROOT" 2>/dev/null | awk 'NR == 2 { print $2 }')
      fi
      case ${fstype:-unknown} in apfs | hfs | ext[234] | xfs | btrfs | zfs | f2fs) fstype=ok ;; esac   # a native disk: not the format
      fstype=${fstype:-unknown}
    fi
    rm -rf "$d"
  else
    fstype=unwritable
  fi
  case $fstype in
    ok) ;;
    unwritable)
      if [ "$(disk_free_mb "$LUMEN_ROOT")" -lt 10 ]; then
        problem fix LUMEN-DISK-FULL "The disk is full ($(disk_free_mb "$LUMEN_ROOT") MB free)." "Nothing can be written in Lumen's folder." "Free some space, then run ./setup.sh again."
      elif [ "$(file_owner "$LUMEN_ROOT")" != "$me" ]; then
        owner=$(file_owner "$LUMEN_ROOT")
        problem fix LUMEN-FS-OWNER "Lumen's folder belongs to $owner, not to you ($me)." "Setup cannot write its settings files there." \
          "If the folder is yours, run: sudo chown -R \"$me\" \"$LUMEN_ROOT\""
      else
        problem fix LUMEN-FS-READONLY "Lumen's folder cannot be written." \
          "It is on a read-only place (a disk image, /Applications, a locked disk), or macOS privacy settings block this terminal from the folder." \
          "Copy Lumen to your home folder: cp -R \"$LUMEN_ROOT\" ~/Lumen && cd ~/Lumen && ./setup.sh
Or allow the terminal: System Settings > Privacy & Security > Files and Folders > Terminal."
      fi
      ;;
    *)
      problem stop LUMEN-FS-FOREIGN "This disk's format ($fstype) cannot hold Lumen's files." \
        "Lumen's libraries need symbolic links and file permissions, which exFAT, FAT, NTFS and network shares do not keep." \
        "Get a fresh copy on your computer's own disk: git clone <address> ~/Lumen && cd ~/Lumen && ./setup.sh
(If you copy this folder instead, on a Mac run dot_clean -m on the copy to remove the hidden ._ files.)"
      ;;
  esac
  # Files owned by root after `sudo ./setup.sh` (also in the home folder caches the tools use)
  list=''
  for d in "$LUMEN_ROOT" "$HOME/.npm" "$HOME/.cache/uv" "$HOME/.local/share/uv" "$HOME/.m2" "$HOME/.cache/huggingface" "$HOME/.u2net"; do
    [ -e "$d" ] || continue
    [ -n "$(find "$d" -maxdepth 3 ! -user "$me" -print 2>/dev/null | head -n 1)" ] && list="$list \"$d\""
  done
  [ -n "${LUMEN_FAKE_ROOT_FILES:-}" ] && list=" \"$LUMEN_ROOT\""
  [ -n "$list" ] && problem fix LUMEN-ROOT-FILES "Some of Lumen's files belong to another user (often root)." \
    "Setup was once run with sudo, so later runs cannot change those files." \
    "Give them back to yourself (asks for your password): sudo chown -R \"$me\":\"$(id -gn)\"$list"
  # macOS quarantine mark on the files Lumen runs (ZIP from a browser, AirDrop, Mail)
  S_QUARANTINED=''
  if [ "$S_OS" = Darwin ] && have xattr; then
    for f in setup.sh start.sh backend/mvnw; do
      xattr -p com.apple.quarantine "$LUMEN_ROOT/$f" >/dev/null 2>&1 && S_QUARANTINED="$S_QUARANTINED $f"
    done
  fi
  [ -n "${LUMEN_FAKE_QUARANTINE:-}" ] && S_QUARANTINED=" setup.sh start.sh"
  [ -n "$S_QUARANTINED" ] && problem warn LUMEN-QUARANTINE "macOS marked Lumen's start files as downloaded from the internet:$S_QUARANTINED." \
    "macOS may refuse to run them (\"operation not permitted\")." \
    "Setup can remove the mark from just these files (next question). By hand: xattr -d com.apple.quarantine$S_QUARANTINED"
  # Lost execute bits (ZIP, USB stick)
  bad=''
  for f in setup.sh start.sh; do [ -x "$LUMEN_ROOT/$f" ] || bad="$bad $f"; done
  [ -n "$bad" ] && problem warn LUMEN-NOT-EXECUTABLE "These files are not marked as programs:$bad." \
    "The copy lost its file permissions (ZIP download or USB stick), so ./setup.sh and ./start.sh are refused." \
    "Run: chmod +x setup.sh start.sh   (until then: bash setup.sh and bash start.sh work)"
  # Windows line endings and byte-order marks
  bad=$(cd "$LUMEN_ROOT" && LC_ALL=C grep -l $'\r' setup.sh start.sh backend/mvnw ai-service/.env.example backend/.env.example \
    frontend/.env.example docker-compose.yml infra/searxng/settings.yml 2>/dev/null | tr '\n' ' ')
  [ -n "$bad" ] && problem fix LUMEN-CRLF "These files have Windows line endings: $bad" \
    "They were copied or cloned on Windows (git autocrlf); bash and the services misread them." \
    "Convert them: cd \"$LUMEN_ROOT\" && perl -pi -e 's/\\r\$//' $bad"
  bad=$(cd "$LUMEN_ROOT" && for f in rules/system_prompt.md rules/modes/*.md rules/*.yaml rules/schemas/*.json; do
    [ -f "$f" ] && [ "$(head -c 3 "$f" | od -An -tx1 | tr -d ' \n')" = efbbbf ] && printf '%s ' "$f"; done)
  [ -n "$bad" ] && problem fix LUMEN-BOM "These rules files start with an invisible byte-order mark: $bad" \
    "The AI service then refuses to start (\"missing YAML front matter\"); the files were saved by a Windows editor." \
    "Remove the mark: cd \"$LUMEN_ROOT\" && perl -pi -e 's/^\\xEF\\xBB\\xBF// if \$. == 1' $bad"
  bad=$(find "$LUMEN_ROOT/rules" -name '._*' -print 2>/dev/null | head -n 5 | sed "s#^$LUMEN_ROOT/##" | tr '\n' ' ')
  [ -n "$bad" ] && problem fix LUMEN-DOTUNDERSCORE "macOS helper files (._name) are in rules/: $bad" \
    "The folder was on an external disk; the AI service tries to read these files as rules and stops." \
    "Remove them: dot_clean -m \"$LUMEN_ROOT\"   (or: find \"$LUMEN_ROOT\" -name '._*' -type f -delete)"
  # Cloud-synced folder
  case $LUMEN_ROOT in
    *"/Library/Mobile Documents/"* | *"/Library/CloudStorage/"* | *Dropbox* | *OneDrive* | *"Google Drive"*) S_CLOUD=1 ;;
    "$HOME/Desktop"* | "$HOME/Documents"*) [ -d "$HOME/Library/Mobile Documents/com~apple~CloudDocs/Desktop" ] && S_CLOUD=1 || S_CLOUD=0 ;;
    *) S_CLOUD=0 ;;
  esac
  [ -n "${LUMEN_FAKE_CLOUD:-}" ] && S_CLOUD=1
  [ "$S_CLOUD" = 1 ] && problem warn LUMEN-CLOUD-SYNC "Lumen's folder is synced to a cloud drive (iCloud, Dropbox, OneDrive or Google Drive)." \
    "The sync uploads gigabytes of models and libraries, and can remove local copies, which breaks Lumen." \
    "Move Lumen to a folder that is not synced, for example: mv \"$LUMEN_ROOT\" ~/Lumen (then cd ~/Lumen && ./setup.sh)"
  case $LUMEN_ROOT in
    *:*) problem warn LUMEN-PATH-CHARS "The folder path contains a colon (:)." "Docker cannot mount files from such a path, so web search does not start." \
           "Move Lumen to a path without : (for example ~/Lumen)." ;;
  esac
  # Folder moved since setup
  S_MOVED=0
  if f=$(state_get choices root) && [ -n "$f" ] && [ "$f" != "$(printf '%s' "$LUMEN_ROOT" | tr -cd 'A-Za-z0-9._:/,+@ -')" ]; then
    S_MOVED=1
    problem warn LUMEN-MOVED "Lumen's folder was moved or renamed since setup (it was $f)." \
      "The Python environment keeps the old path, so the AI service would not start." "Run ./setup.sh once; it repairs the libraries without new downloads."
  fi
}

# ------------------------------------------------------------------ shell variables that mislead Lumen

scan_shell_env() {
  local names np
  names=$(hazard_vars_set)
  S_HAZARD=$names
  [ -n "$names" ] && problem warn LUMEN-ENV-SHELL "Your shell sets variables that Lumen's services also read: $names" \
    "They come from another project or an old tutorial and would override Lumen's settings files." \
    "Nothing to do for Lumen: start.sh removes them for its own services. To clean your shell, remove them from ~/.zshrc or ~/.bashrc."
  case ${OLLAMA_HOST:-} in
    '' | 127.0.0.1:11434 | localhost:11434 | http://127.0.0.1:11434 | http://localhost:11434) ;;
    *) problem warn LUMEN-ENV-OLLAMA-HOST "OLLAMA_HOST is set in your shell to another address." \
         "The ollama command and the AI service would then talk to that address instead of the Ollama on this computer." \
         "setup.sh and start.sh ignore it for Lumen. To remove it: unset OLLAMA_HOST (and delete it from ~/.zshrc)." ;;
  esac
  [ "${OLLAMA_ORIGINS:-}" = '*' ] && problem warn LUMEN-ENV-OLLAMA-ORIGINS "OLLAMA_ORIGINS=* is set in your shell." \
    "It lets every website you visit use your Ollama. Lumen never needs it." \
    "Remove it: unset OLLAMA_ORIGINS, delete it from ~/.zshrc, and on a Mac: launchctl unsetenv OLLAMA_ORIGINS"
  np="${NO_PROXY:-}${no_proxy:-}"
  if [ -n "${http_proxy:-}${HTTP_PROXY:-}${https_proxy:-}${HTTPS_PROXY:-}${ALL_PROXY:-}${all_proxy:-}" ]; then
    case $np in *localhost*) ;; *)
      problem warn LUMEN-ENV-PROXY "A proxy is set in your shell without an exception for localhost." \
        "Lumen's parts talk to each other on localhost; through the proxy those requests fail." \
        "Nothing to do for Lumen: start.sh adds localhost to NO_PROXY for its services. For your shell: export NO_PROXY=localhost,127.0.0.1,::1" ;;
    esac
  fi
}

# ------------------------------------------------------------------ tools

# Finds the first java (JAVA_HOME, macOS java_home, PATH) that is 21 or newer. Sets S_JAVA, S_JAVA_VER, S_JAVAC.
find_java() {
  local c v cands='' jh stub_ok=1
  S_JAVA='' S_JAVA_VER='' S_JAVAC='' S_JAVA_HOME='' S_JAVA_FOUND_VER=''
  fake_missing java && return 1
  have java || [ -n "${JAVA_HOME:-}" ] || return 1
  [ -n "${JAVA_HOME:-}" ] && cands="$JAVA_HOME/bin/java"
  if [ "$S_OS" = Darwin ] && [ -x /usr/libexec/java_home ] && [ -z "${LUMEN_FAKE_OS:-}" ]; then
    if jh=$(/usr/libexec/java_home -v "$NEED_JAVA+" 2>/dev/null); then cands="$cands $jh/bin/java"
    else /usr/libexec/java_home >/dev/null 2>&1 || stub_ok=0; fi
  fi
  cands="$cands $(type -ap java 2>/dev/null | tr '\n' ' ')"
  for c in $cands; do
    [ -x "$c" ] || continue
    # /usr/bin/java on a Mac without any JDK only opens an "install Java" window
    [ "$c" = /usr/bin/java ] && { [ "$stub_ok" = 0 ] || ! real_paths; } && continue   # tests never use this Mac's Java
    v=$("$c" -version 2>&1 | awk -F'"' '/version/ { print $2; exit }')
    [ -z "$v" ] && continue
    v=${v#1.}   # 1.8.0 -> 8.0
    if [ -z "$S_JAVA_FOUND_VER" ]; then S_JAVA_FOUND_VER=$v; fi
    if ver_ge "$v" "$NEED_JAVA"; then
      S_JAVA=$c S_JAVA_VER=$v
      [ -x "$(dirname "$c")/javac" ] && S_JAVAC=$(dirname "$c")/javac
      S_JAVA_HOME=$(cd "$(dirname "$c")/.." 2>/dev/null && pwd -P)
      return 0
    fi
  done
  return 1
}

# Finds the first node that is 20.9 or newer (PATH order, then nvm's folder). Sets S_NODE, S_NODE_VER.
find_node() {
  local c v first=''
  S_NODE='' S_NODE_VER='' S_NODE_FIRST_VER=''
  fake_missing node && return 1
  for c in $(type -ap node 2>/dev/null) "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node; do
    [ -x "$c" ] || continue
    v=$("$c" -v 2>/dev/null)
    v=${v#v}
    [ -z "$v" ] && continue
    [ -z "$first" ] && first=$v S_NODE_FIRST_VER=$v S_NODE_FIRST=$c
    if ver_ge "$v" "$NEED_NODE"; then
      S_NODE=$c S_NODE_VER=$v
      return 0
    fi
  done
  return 1
}

docker_engine_kind() { # which engine is installed: desktop, orbstack, colima, rancher, podman, none
  [ -n "${LUMEN_FAKE_DOCKER_KIND:-}" ] && { echo "$LUMEN_FAKE_DOCKER_KIND"; return; }
  if have docker && docker --version 2>/dev/null | grep -qi podman; then echo podman; return; fi
  real_paths || { have docker && echo desktop || echo none; return; }
  if [ "$S_OS" = Darwin ]; then
    [ -d /Applications/Docker.app ] || [ -d "$HOME/Applications/Docker.app" ] && { echo desktop; return; }
    [ -d /Applications/OrbStack.app ] && { echo orbstack; return; }
    have colima && { echo colima; return; }
    [ -d "/Applications/Rancher Desktop.app" ] && { echo rancher; return; }
  else
    have dockerd || [ -S /var/run/docker.sock ] && { echo engine; return; }
    [ -d /mnt/c/Program\ Files/Docker ] && { echo desktop; return; }
  fi
  echo none
}

docker_answers() { with_timeout 10 docker info --format '{{.ServerVersion}}' 2>/dev/null; }

ollama_api() { curl -s -m "${2:-3}" "http://127.0.0.1:11434$1" 2>/dev/null; }

scan_tools() {
  local v out kind
  # Homebrew (macOS); found even when its folder is not on PATH yet
  S_BREW=''
  if [ "$S_OS" = Darwin ]; then
    if have brew; then S_BREW=$(command -v brew)
    elif real_paths; then
      for v in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$v" ] && { S_BREW=$v; PATH="$(dirname "$v"):$PATH"; break; }; done
    fi
    [ -n "$S_BREW" ] && S_BREW_VER=$("$S_BREW" --version 2>/dev/null | awk 'NR == 1 { print $2 }')
    if [ -n "$S_BREW" ] && [ "$(file_owner "$(dirname "$(dirname "$S_BREW")")")" != "$(id -un)" ] && [ -z "${LUMEN_FAKE_OS:-}" ]; then
      problem warn LUMEN-BREW-OWNER "Homebrew belongs to another account on this Mac ($(file_owner "$(dirname "$(dirname "$S_BREW")")"))." \
        "You cannot install tools with it." "Ask that account's owner to install the missing tools, or use the official installers shown below."
    fi
    if [ -z "${LUMEN_FAKE_OS:-}" ]; then
      xcode-select -p >/dev/null 2>&1 && S_XCODE=installed || S_XCODE=missing
    else
      S_XCODE=${LUMEN_FAKE_XCODE:-installed}
    fi
  fi
  # Basic commands
  for v in curl lsof; do
    have "$v" || problem fix "LUMEN-TOOL-$(printf '%s' "$v" | tr '[:lower:]' '[:upper:]')" "The $v command is missing." \
      "setup.sh and start.sh use it to check that Lumen's parts answer." \
      "$(tool_hint "$v")"
  done
  have openssl || problem warn LUMEN-TOOL-OPENSSL "The openssl command is missing." "Setup uses it to make fresh secrets (it falls back to /dev/urandom)." "$(tool_hint openssl)"

  # Docker
  S_DOCKER='' S_DOCKER_VER='' S_COMPOSE='' S_DOCKER_UP=0
  kind=$(docker_engine_kind 2>/dev/null)
  S_DOCKER_KIND=$kind
  if have docker; then
    S_DOCKER=$(command -v docker)
    S_DOCKER_VER=$(docker --version 2>/dev/null | sed -E 's/^[^0-9]*([0-9][0-9.]*).*/\1/')
    S_COMPOSE=$(docker compose version --short 2>/dev/null)
    [ -z "$S_COMPOSE" ] && problem fix LUMEN-TOOL-COMPOSE "Docker Compose v2 (docker compose) is missing." \
      "Lumen starts its database and search with docker compose; the old docker-compose v1 is not enough." "$(tool_hint compose)"
    [ "$kind" = podman ] && problem warn LUMEN-DOCKER-PODMAN "The docker command is Podman." "Lumen was tested with Docker; Podman's compose support differs." \
      "Install Docker (Docker Desktop, or Docker Engine on Linux) for a tested setup."
    v=$(docker_answers)
    if [ -n "$v" ]; then
      S_DOCKER_UP=1
      S_DOCKER_MEM_MB=$(with_timeout 10 docker info --format '{{.MemTotal}}' 2>/dev/null | awk '{ print int($1 / 1048576) }')
      [ -n "$S_DOCKER_MEM_MB" ] && [ "$S_DOCKER_MEM_MB" -gt 0 ] && [ "$S_DOCKER_MEM_MB" -lt 2000 ] &&
        problem warn LUMEN-DOCKER-MEMORY "Docker's virtual machine has only $(mb_to_gb "$S_DOCKER_MEM_MB") GB of memory." \
          "The database can be stopped for lack of memory." "Give Docker at least 2 GB: Docker Desktop > Settings > Resources > Memory."
    else
      out=$(with_timeout 10 docker info 2>&1 | tr '\n' ' ')
      case $out in
        *"permission denied"*)
          problem fix LUMEN-DOCKER-GROUP "Docker refuses this user (permission denied)." "On Linux only members of the docker group may use Docker without sudo." \
            "Run: sudo usermod -aG docker \"$(id -un)\", then log out and back in, then run ./setup.sh again (never run setup with sudo)." ;;
      esac
    fi
    if [ -n "${DOCKER_HOST:-}" ] || { v=$(docker context show 2>/dev/null) && [ -n "$v" ] && [ "$v" != default ] && [ "$v" != desktop-linux ] && [ "$v" != orbstack ] && [ "$v" != colima ]; }; then
      problem warn LUMEN-DOCKER-CONTEXT "The docker command points at another engine (${DOCKER_HOST:+DOCKER_HOST is set}${DOCKER_HOST:-context \"$v\"})." \
        "Lumen's database would be made there instead of in your Docker Desktop." "Switch back: unset DOCKER_HOST; docker context use default (or desktop-linux)"
    fi
  elif [ "$kind" = desktop ]; then
    problem warn LUMEN-DOCKER-NEVER-OPENED "Docker Desktop is installed but has never been opened." \
      "Its docker command is added to your PATH only when the app runs for the first time." \
      "Setup opens Docker Desktop for you in the next step (accept its terms in the window that appears)."
  fi

  # Ollama (app or command line); two installs; version of the running server
  S_OLLAMA='' S_OLLAMA_SERVER_VER='' S_OLLAMA_APP=0
  real_paths && { [ -d /Applications/Ollama.app ] || [ -d "$HOME/Applications/Ollama.app" ]; } && S_OLLAMA_APP=1
  [ -n "${LUMEN_FAKE_OLLAMA_APP:-}" ] && S_OLLAMA_APP=$LUMEN_FAKE_OLLAMA_APP
  if have ollama; then
    S_OLLAMA=$(command -v ollama)
  elif [ "$S_OLLAMA_APP" = 1 ] && [ -x /Applications/Ollama.app/Contents/Resources/ollama ] && real_paths; then
    S_OLLAMA=/Applications/Ollama.app/Contents/Resources/ollama
    PATH="/Applications/Ollama.app/Contents/Resources:$PATH"
  fi
  out=$(ollama_api /api/version)
  S_OLLAMA_SERVER_VER=$(printf '%s' "$out" | sed -nE 's/.*"version":"([^"]+)".*/\1/p')
  if [ -n "$S_OLLAMA" ]; then
    S_OLLAMA_VER=$(ollama --version 2>&1 | sed -nE 's/^(Warning: client version is|ollama version is) ([0-9.]+).*/\2/p' | tail -n 1)
  fi
  v=${S_OLLAMA_SERVER_VER:-$S_OLLAMA_VER}
  if [ -n "$v" ] && ! ver_ge "$v" "$NEED_OLLAMA"; then
    problem fix LUMEN-OLLAMA-OLD "Ollama $v is too old." "The embedding model and the options Lumen uses need Ollama $NEED_OLLAMA or newer." \
      "Update Ollama: menu-bar icon > Restart to update, or: brew upgrade ollama. Then run ./setup.sh again."
  fi
  if [ -n "$S_OLLAMA_SERVER_VER" ] && [ -n "${S_OLLAMA_VER:-}" ] && [ "$S_OLLAMA_SERVER_VER" != "$S_OLLAMA_VER" ]; then
    problem warn LUMEN-OLLAMA-TWO "Two Ollama versions are installed: the server runs $S_OLLAMA_SERVER_VER, the command ($S_OLLAMA) is $S_OLLAMA_VER." \
      "The app and the Homebrew command each bring their own; models may not match." "Keep one: quit the app, or: brew uninstall ollama"
  fi
  if [ -n "$S_OLLAMA_SERVER_VER" ]; then
    out=$(port_owner 11434)
    case $out in
      *com.docke* | *docker* | *vpnkit* | *ssh*) problem warn LUMEN-OLLAMA-NOT-NATIVE "Port 11434 is answered by ${out#* }, not by Ollama on this computer." \
        "An Ollama inside Docker or through a tunnel cannot use the Mac's graphics chip, so answers are slow." "Stop that container or tunnel and install Ollama on the Mac: brew install --cask ollama-app" ;;
    esac
  fi

  # Java, uv, Node
  if find_java; then :; else
    if [ -n "${S_JAVA_FOUND_VER:-}" ]; then
      problem fix LUMEN-TOOL-JAVA "Java $S_JAVA_FOUND_VER is installed, but Lumen needs Java $NEED_JAVA or newer." \
        "The backend is built for Java 21." "$(tool_hint java)"
    else
      problem fix LUMEN-TOOL-JAVA "Java was not found." "The backend is a Java program and needs Java $NEED_JAVA or newer (with javac to build it)." "$(tool_hint java)"
    fi
  fi
  if [ -n "$S_JAVA" ] && [ -z "$S_JAVAC" ]; then
    problem fix LUMEN-JAVA-NO-JDK "Java $S_JAVA_VER is only a runtime (no javac)." "Building the backend needs the full JDK." "$(tool_hint java)"
  fi
  if [ -n "${JAVA_HOME:-}" ] && [ ! -x "$JAVA_HOME/bin/java" ]; then
    problem warn LUMEN-JAVA-HOME "JAVA_HOME points to a folder without Java ($JAVA_HOME)." "Maven would use that folder to build the backend." \
      "Nothing to do for Lumen: setup uses the Java it found. To fix your shell, remove or correct JAVA_HOME in ~/.zshrc."
  fi
  S_UV='' S_UV_VER=''
  if ! have uv && ! fake_missing uv && [ -x "$HOME/.local/bin/uv" ]; then PATH="$HOME/.local/bin:$PATH"; fi
  if have uv; then
    S_UV=$(command -v uv)
    S_UV_VER=$(uv --version 2>/dev/null | awk '{ print $2 }')
    ver_ge "$S_UV_VER" "$NEED_UV" || problem fix LUMEN-TOOL-UV "uv $S_UV_VER is too old." "Lumen's Python project uses dependency groups (uv 0.5.0 or newer)." \
      "$(uv --version 2>/dev/null | grep -q Homebrew && echo 'brew upgrade uv' || echo 'uv self update')"
  else
    problem fix LUMEN-TOOL-UV "uv was not found." "uv installs the AI service's Python libraries and its Python 3.12." "$(tool_hint uv)"
  fi
  if find_node; then
    if [ -n "${S_NODE_FIRST:-}" ] && [ "$S_NODE_FIRST" != "$S_NODE" ]; then
      problem warn LUMEN-NODE-WRONG-FIRST "The first node on your PATH is $S_NODE_FIRST_VER ($S_NODE_FIRST)." "The website needs Node $NEED_NODE or newer." \
        "Nothing to do: Lumen uses $S_NODE ($S_NODE_VER). To make it your default: nvm alias default $S_NODE_VER, or fix the order in your PATH."
      PATH="$(dirname "$S_NODE"):$PATH"
    fi
  else
    if [ -n "${S_NODE_FIRST_VER:-}" ]; then
      problem fix LUMEN-TOOL-NODE "Node $S_NODE_FIRST_VER is too old ($S_NODE_FIRST)." "The website (Next.js 16) needs Node $NEED_NODE or newer." "$(tool_hint node)"
    else
      problem fix LUMEN-TOOL-NODE "Node was not found." "The website (Next.js 16) needs Node $NEED_NODE or newer." "$(tool_hint node)"
    fi
  fi
  if [ -z "$S_DOCKER" ] && [ "$kind" != desktop ]; then
    if [ "$kind" = none ]; then
      problem fix LUMEN-TOOL-DOCKER "Docker was not found." "Lumen's database and web search run in Docker." "$(tool_hint docker)"
    else
      problem fix LUMEN-TOOL-DOCKER "The docker command was not found ($kind is installed)." "Lumen's database and web search run in Docker." \
        "Open $kind once so it adds the docker command, then run ./setup.sh again."
    fi
  fi
  [ -n "$S_OLLAMA" ] || [ "$S_OLLAMA_APP" = 1 ] || [ -n "$S_OLLAMA_SERVER_VER" ] || problem fix LUMEN-TOOL-OLLAMA "Ollama was not found." \
    "Lumen runs its chat and embedding models with Ollama (needed for the built-in chat model, Documents and Web search)." "$(tool_hint ollama)"
  # Xcode command line tools: Homebrew needs them
  if [ "$S_OS" = Darwin ] && [ "${S_XCODE:-installed}" = missing ]; then
    problem warn LUMEN-TOOL-XCODE "The Xcode command line tools are missing." "Homebrew needs them to install tools (a 1 to 2 GB download from Apple)." \
      "Run: xcode-select --install, and click Install in the window that appears."
  fi
}

# Install hint per tool and platform (also used by tools.sh)
tool_hint() {
  case $S_OS in
    Darwin)
      case $1 in
        docker) echo "brew install --cask docker-desktop   (or download Docker Desktop from https://www.docker.com/products/docker-desktop/)" ;;
        compose) echo "Update Docker Desktop (it includes Compose v2), or: brew install docker-compose" ;;
        ollama) echo "brew install --cask ollama-app   (or download it from https://ollama.com/download)" ;;
        java) echo "brew install --cask temurin@21   (asks for your password; or download JDK 21 from https://adoptium.net)" ;;
        uv) echo "brew install uv   (or: curl -LsSf https://astral.sh/uv/install.sh | sh)" ;;
        node) echo "brew install node   (or download Node 22 LTS from https://nodejs.org)" ;;
        curl | lsof | openssl) echo "These come with macOS; reinstall the command line tools: xcode-select --install" ;;
      esac ;;
    *)
      case $1 in
        docker) echo "Install Docker Engine: https://docs.docker.com/engine/install/ (then: sudo usermod -aG docker \"$(id -un)\" and log in again)" ;;
        compose) echo "sudo apt install docker-compose-plugin   (Docker's own repository; see https://docs.docker.com/compose/install/linux/)" ;;
        ollama) echo "curl -fsSL https://ollama.com/install.sh | sh   (read it first: https://ollama.com/download/linux)" ;;
        java) echo "sudo apt install openjdk-21-jdk   (on Debian 12: use https://adoptium.net/installation/linux/)" ;;
        uv) echo "curl -LsSf https://astral.sh/uv/install.sh | sh" ;;
        node) echo "Install Node 22 with nvm: https://github.com/nvm-sh/nvm, then: nvm install 22   (apt's nodejs is too old)" ;;
        curl | lsof | openssl) echo "sudo apt install $1" ;;
      esac ;;
  esac
}

# ------------------------------------------------------------------ Lumen's own parts

scan_lumen() { # [quick]: start.sh's check skips the slow rules validation
  local v n f jar src stamp missing out
  cd "$LUMEN_ROOT" || return
  # Settings files
  for v in ENV_AI ENV_BACK ENV_FRONT; do
    eval "f=\$$v"
    if [ ! -f "$f" ]; then eval "S_$v=missing"; elif [ ! -s "$f" ]; then eval "S_$v=empty"; else eval "S_$v=ok"; fi
  done
  S_TOKENS=unknown
  if [ "$S_ENV_AI" = ok ] && [ "$S_ENV_BACK" = ok ]; then
    tokens_match
    case $? in
      0) S_TOKENS=match ;;
      1) S_TOKENS=nomatch
         problem fix LUMEN-TOKEN-MISMATCH "The two internal tokens do not match (ai-service/.env INTERNAL_TOKEN and backend/.env AI_SERVICE_TOKEN)." \
           "One settings file was made again or edited; the backend could not talk to the AI service." \
           "Setup can copy the AI service's token into backend/.env (next question; nothing is shown)." ;;
    esac
  fi
  for v in ai backend front; do
    case $v in ai) f=$ENV_AI; n=$S_ENV_AI ;; backend) f=$ENV_BACK; n=$S_ENV_BACK ;; front) f=$ENV_FRONT; n=$S_ENV_FRONT ;; esac
    [ "$n" = empty ] && problem fix LUMEN-ENV-EMPTY "${f#"$LUMEN_ROOT"/} is empty." "A write was cut off, or the file was cleared by hand." \
      "Move it away and let setup make a new one: mv \"$f\" \"$f.broken\" && ./setup.sh"
  done
  out=$(env_template_secrets)
  [ -n "$out" ] && problem warn LUMEN-ENV-TEMPLATE-SECRET "These secrets still have the public template value: $out" \
    "The file was made by hand with cp .env.example .env." \
    "For a computer only you use this is acceptable. To get fresh secrets: move the files away (mv backend/.env backend/.env.old; mv ai-service/.env ai-service/.env.old) and run ./setup.sh, then copy back your own changes."
  out=$(env_bad_values)
  [ -n "$out" ] && problem fix LUMEN-ENV-BAD-VALUE "These settings have a value of the wrong kind: $out" \
    "A service refuses to start with them (for example AI_PROFILE must be full or lite, FEATURE_* true or false)." \
    "Correct or delete those lines in the named files (features are set by ./setup.sh)."
  out=$(env_backend_comments)
  [ -n "$out" ] && problem warn LUMEN-ENV-BACKEND-COMMENT "backend/.env has a # comment after a value: $out" \
    "backend/.env is read as a Java properties file, which keeps the comment as part of the value." "Move the comment to its own line in backend/.env."
  out=$(env_has_crlf)
  [ -n "$out" ] && problem fix LUMEN-CRLF "These settings files have Windows line endings: $out" "Every value would end in a hidden character." \
    "Convert them: cd \"$LUMEN_ROOT\" && perl -pi -e 's/\\r\$//' $out"
  missing=$(env_missing_keys "$ENV_AI" ai-service/.env.example)
  [ -n "$missing" ] && problem warn LUMEN-ENV-OLD-KEYS "ai-service/.env lacks newer settings: $missing" "It was made by an older version; the AI service uses the defaults for them." \
    "Nothing to do. To see them, compare with ai-service/.env.example."
  missing=$(env_missing_keys "$ENV_BACK" backend/.env.example)
  [ -n "$missing" ] && problem warn LUMEN-ENV-OLD-KEYS-BACKEND "backend/.env lacks newer settings: $missing" "It was made by an older version; the backend uses the defaults for them." \
    "Nothing to do. To see them, compare with backend/.env.example."
  [ -f "$ENV_FRONT" ] && grep -q '^NEXT_PUBLIC_LUMEN_DEMO=' "$ENV_FRONT" && problem fix LUMEN-ENV-DEMO "frontend/.env.local switches on the demo version (NEXT_PUBLIC_LUMEN_DEMO)." \
    "The website would be built as the browser-only demo, with sample answers instead of the real app." \
    "Delete the NEXT_PUBLIC_LUMEN_DEMO line from frontend/.env.local, then run ./setup.sh."

  # Python libraries
  S_VENV=missing S_VENV_IMAGES=no
  if [ -x ai-service/.venv/bin/python ]; then
    if ai-service/.venv/bin/python -I -c 'import sys' >/dev/null 2>&1; then
      stamp=$(state_file stamps/venv)
      if [ -f "$stamp" ] && [ ! ai-service/uv.lock -nt "$stamp" ] && [ ! ai-service/pyproject.toml -nt "$stamp" ]; then
        S_VENV=ok
      elif [ -n "${S_UV:-}" ] && (cd ai-service && with_timeout 30 uv sync --frozen --offline --check $([ -d .venv/lib/python3.12/site-packages/mflux ] && echo --group images) >/dev/null 2>&1); then
        S_VENV=ok
      else
        S_VENV=stale
      fi
    else
      S_VENV=broken
    fi
    [ -d ai-service/.venv/lib/python3.12/site-packages/mflux ] && S_VENV_IMAGES=yes
  fi
  [ "$S_VENV" = broken ] && problem warn LUMEN-VENV-BROKEN "The AI service's Python environment does not run here." \
    "It was copied from another computer or the folder was moved." "Setup makes it again (next step); the downloads come from uv's cache when possible."
  # Website libraries and build
  S_NODE_MODULES=missing
  if [ -x frontend/node_modules/.bin/next ]; then
    if [ -f frontend/node_modules/.package-lock.json ] && [ frontend/package-lock.json -nt frontend/node_modules/.package-lock.json ]; then
      S_NODE_MODULES=stale
    else
      S_NODE_MODULES=ok
    fi
  fi
  S_FRONT_BUILD=missing
  if [ -f frontend/.next/BUILD_ID ]; then
    # The stamp is written when a build starts. A stamp newer than the build itself (touched by hand, or left by a
    # build that was cut off) counts for nothing: then the build's own BUILD_ID decides.
    stamp=$(state_file stamps/frontend)
    { [ -f "$stamp" ] && [ ! "$stamp" -nt frontend/.next/BUILD_ID ]; } || stamp=frontend/.next/BUILD_ID
    if [ -n "$(find frontend/src frontend/public frontend/package.json frontend/package-lock.json frontend/next.config.ts \
      frontend/tsconfig.json frontend/postcss.config.mjs frontend/.env.local frontend/.env.production \
      -newer "$stamp" -type f -print 2>/dev/null | head -n 1)" ]; then
      S_FRONT_BUILD=stale
    else
      S_FRONT_BUILD=current
    fi
  fi
  # Backend jar: exactly one, newer than its sources
  S_JAR=missing S_JAR_PATH=''
  n=0
  for jar in backend/target/*.jar; do
    [ -f "$jar" ] || continue
    case $jar in *-plain.jar | *.original) continue ;; esac
    n=$((n + 1))
    S_JAR_PATH=$jar
  done
  v=$(state_get builds jar) && [ -f "$v" ] && S_JAR_PATH=$v
  if [ "$n" -gt 1 ] && [ -z "$(state_get builds jar)" ]; then
    problem warn LUMEN-JAR-SEVERAL "backend/target holds $n jar files." "start.sh cannot tell which one is current." "Setup builds the backend again and records the right one."
    S_JAR=stale
  elif [ -n "$S_JAR_PATH" ]; then
    stamp=$(state_file stamps/backend)
    # As for the website: a stamp newer than the jar file itself is not trusted.
    if [ -f "$stamp" ] && [ "$(file_mtime "$stamp")" -le "$(file_ctime "$S_JAR_PATH")" ]; then
      src=$(find backend/src/main backend/pom.xml -type f -newer "$stamp" -print 2>/dev/null | head -n 1)
    else
      # Spring Boot dates the jar's contents 1980, so compare with the time the file itself was written (ctime).
      src=$(find backend/src/main backend/pom.xml -type f -newermc "$S_JAR_PATH" -print 2>/dev/null | head -n 1)
    fi
    if [ "$(wc -c <"$S_JAR_PATH" 2>/dev/null)" -lt 1000000 ]; then S_JAR=broken; elif [ -n "$src" ]; then S_JAR=stale; else S_JAR=current; fi
  fi

  # Docker images, database volume, a second copy using the same database
  S_IMG_DB=unknown S_IMG_SEARCH=unknown S_VOLUME=unknown
  if [ "${S_DOCKER_UP:-0}" = 1 ]; then
    v=$(awk '/^[[:space:]]+image:/ { print $2; exit }' docker-compose.yml)
    docker image inspect "$v" >/dev/null 2>&1 && S_IMG_DB=present || S_IMG_DB=missing
    v=$(awk '/^[[:space:]]+image:/ { n++; if (n == 2) { print $2; exit } }' docker-compose.yml)
    docker image inspect "$v" >/dev/null 2>&1 && S_IMG_SEARCH=present || S_IMG_SEARCH=missing
    docker volume inspect lumen_pgdata >/dev/null 2>&1 && S_VOLUME=present || S_VOLUME=missing
    v=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' lumen-postgres-1 2>/dev/null)
    if [ -n "$v" ] && [ "$v" != "$LUMEN_ROOT" ]; then
      problem warn LUMEN-SECOND-COPY "Lumen's database container was made by another copy of Lumen ($v)." \
        "Both copies use the Docker project name \"lumen\", so they share one database (accounts, chats, documents)." \
        "That is fine if the other copy is your old one. Its storage/ folder (uploaded files) stays in the old folder: copy it here if you need the files."
    fi
    # SearXNG reads its settings only when the container starts; start.sh leaves a running container as it is.
    v=$(docker inspect -f '{{ if .State.Running }}{{ .State.StartedAt }}{{ end }}' lumen-searxng-1 2>/dev/null)
    if [ -n "$v" ] && [ -f infra/searxng/settings.yml ] && v=$(iso_epoch "$v") &&
       [ "$(file_mtime infra/searxng/settings.yml)" -gt "$v" ]; then
      problem warn LUMEN-SEARCH-SETTINGS-OLD "The search service runs with old settings (infra/searxng/settings.yml changed after it started)." \
        "SearXNG reads its settings (for example which search engines it asks) only when it starts." \
        "Restart it once: cd \"$LUMEN_ROOT\" && docker compose restart searxng"
    fi
  fi
  # Ollama models: the running server's list, or the models folder when it is not running
  unset S_OLLAMA_LIST
  out=$(ollama_api /api/tags 5)
  if [ -n "$out" ]; then
    S_OLLAMA_LIST=$(printf '%s' "$out" | tr '{' '\n' | awk '
      /"name":"/ { n = $0; sub(/.*"name":"/, "", n); sub(/".*/, "", n)
                   s = $0; if (sub(/.*"size":/, "", s)) { sub(/[^0-9].*/, "", s); print n, int(s / 1048576) } }')
  elif [ -d "${OLLAMA_MODELS:-$HOME/.ollama/models}/manifests/registry.ollama.ai" ]; then
    S_OLLAMA_LIST=$(cd "${OLLAMA_MODELS:-$HOME/.ollama/models}/manifests/registry.ollama.ai" && find . -mindepth 3 -maxdepth 3 -type f 2>/dev/null |
      awk -F/ '{ n = ($2 == "library") ? $3 ":" $4 : $2 "/" $3 ":" $4; print n, 0 }')
  fi
  [ -n "${LUMEN_FAKE_OLLAMA_LIST+x}" ] && S_OLLAMA_LIST=$(printf '%s' "$LUMEN_FAKE_OLLAMA_LIST" | tr ',' '\n')
  # Model files (download_models.py --check needs the Python libraries; before that, only folders are looked at)
  local piece state size path
  for piece in voice-en voice-km translation background images; do eval "S_PIECE_$(printf '%s' "$piece" | tr - _)=unknown"; done
  if [ "$S_VENV" = ok ] || [ "$S_VENV" = stale ]; then
    out=$(cd ai-service && with_timeout 30 .venv/bin/python -I scripts/download_models.py --check 2>/dev/null)
  else
    out=''
  fi
  [ -n "${LUMEN_FAKE_PIECES:-}" ] && out=$(printf '%s' "$LUMEN_FAKE_PIECES" | tr ',' '\n' | tr ':' '\t')
  while IFS="$(printf '\t')" read -r piece state size path; do
    case $piece in voice-en | voice-km | translation | background | images) ;; *) continue ;; esac
    piece=$(printf '%s' "$piece" | tr - _)
    eval "S_PIECE_$piece=\$state S_PIECESIZE_$piece=\${size:-0} S_PIECEPATH_$piece=\$path"
  done <<EOF
$out
EOF
  if [ -z "$out" ]; then
    [ -d ai-service/models/faster-whisper-small ] || S_PIECE_voice_en=missing
    [ -d ai-service/models/whisper-small-khmer-ct2 ] || S_PIECE_voice_km=missing
    [ -d ai-service/models/nllb-200-distilled-600M-int8 ] || S_PIECE_translation=missing
    [ -f "$HOME/.u2net/isnet-general-use.onnx" ] || S_PIECE_background=missing
    [ -d ai-service/models/flux2-klein-4b-mflux-4bit ] || S_PIECE_images=missing
  fi
  for piece in voice_en voice_km translation background images; do
    eval "state=\$S_PIECE_$piece"
    [ "$state" = incomplete ] && problem warn "LUMEN-MODEL-INCOMPLETE-$(printf '%s' "$piece" | tr '[:lower:]_' '[:upper:]-')" \
      "The $(piece_label "$piece") files are incomplete." "A download or conversion was cut off; the feature stays off until it is complete." \
      "Run ./setup.sh and keep $(piece_label "$piece") ticked: setup repairs it."
  done
  [ "${S_PIECE_images:-}" = installed ] && [ "$S_PLATFORM" != mac-arm ] && problem warn LUMEN-IMAGES-UNSUPPORTED \
    "The image model folder is here, but this computer cannot run it." "Image generation needs an Apple Silicon Mac (MLX); the folder was copied from one." \
    "Nothing to do: start.sh does not load the image libraries here. To free 4.4 GB: rm -rf ai-service/models/flux2-klein-4b-mflux-4bit"
  # Rules files the AI service would refuse
  if [ "$S_VENV" = ok ] && [ "$S_ENV_AI" = ok ] && [ "${1:-}" != quick ]; then
    out=$(cd ai-service && with_timeout 60 .venv/bin/python -I scripts/validate_rules.py 2>&1)
    [ $? -ne 0 ] && problem fix LUMEN-RULES-INVALID "The rules files do not pass the AI service's checks." \
      "A file in rules/ was edited into an invalid state, or a stray copy sits there. First lines: $(printf '%s' "$out" | redact | tail -n 3 | tr '\n' ' ')" \
      "Undo the change (git checkout -- rules/ restores the original files), then run ./setup.sh again."
  fi
}

piece_label() {
  case $1 in
    voice_en) echo "Voice input, English" ;; voice_km) echo "Voice input, Khmer" ;; translation) echo "Khmer translation" ;;
    background) echo "Background removal" ;; images) echo "Image generation" ;;
  esac
}

# ------------------------------------------------------------------ ports

port_label() {
  case $1 in 3000) echo website ;; 8080) echo backend ;; 8001) echo "AI service" ;; 5433) echo database ;; 8888) echo search ;; 11434) echo Ollama ;; esac
}

# is_lumen_port <port> <owner line>: the holder is one of Lumen's own processes or containers
is_lumen_port() {
  local p=$1 pid=${2%% *} cmd
  if [ -f "$(state_file run/started)" ] && grep -q "^pid $pid " "$(state_file run/started)" 2>/dev/null; then return 0; fi
  cmd=$(ps -o command= -p "$pid" 2>/dev/null)
  case $p in
    11434) case $cmd in *ollama* | *Ollama*) return 0 ;; esac ;;
    5433 | 8888) [ "${S_DOCKER_UP:-0}" = 1 ] && docker port "lumen-$([ "$p" = 5433 ] && echo postgres || echo searxng)-1" 2>/dev/null | grep -q ":$p" && return 0 ;;
    8001) case $cmd in *uvicorn*app.main:app*) [ "$(proc_cwd "$pid")" = "$LUMEN_ROOT/ai-service" ] && return 0 ;; esac ;;
    8080) case $cmd in *backend-*.jar*) [ "$(proc_cwd "$pid")" = "$LUMEN_ROOT/backend" ] && return 0 ;; esac ;;
    3000) case $cmd in *next*) [ "$(proc_cwd "$pid")" = "$LUMEN_ROOT/frontend" ] && return 0 ;; esac ;;
  esac
  return 1
}

proc_cwd() { lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1; }

scan_ports() { # [level for a busy port: warn (setup) | fix (start)]
  local p owner level=${1:-warn}
  S_PORTS_LUMEN='' S_PORTS_BUSY=''
  for p in $LUMEN_PORTS; do
    owner=$(port_owner "$p")
    eval "S_PORT_$p=\$owner"
    [ -z "$owner" ] && continue
    if is_lumen_port "$p" "$owner"; then
      S_PORTS_LUMEN="$S_PORTS_LUMEN $p"
      continue
    fi
    [ "$p" = 11434 ] && continue   # another Ollama is handled with the tools
    S_PORTS_BUSY="$S_PORTS_BUSY $p"
    case $p in
      3000 | 8080)
        problem "$level" "LUMEN-PORT-$p" "Port $p ($(port_label "$p")) is used by another program: ${owner#* } (pid ${owner%% *})." \
          "Lumen's website and backend must use ports 3000 and 8080 (both are built into the website)." \
          "Stop that program (if it is another project of yours: stop it there), then run ./start.sh again." ;;
      *)
        problem "$level" "LUMEN-PORT-$p" "Port $p ($(port_label "$p")) is used by another program: ${owner#* } (pid ${owner%% *})." \
          "Lumen's $(port_label "$p") listens on port $p." \
          "Stop that program, then run ./start.sh again$([ "$p" = 8888 ] && echo " (Jupyter uses 8888: start it with --port 8889)")." ;;
    esac
  done
}

# ------------------------------------------------------------------ network (only before downloads, and in --check)

scan_network() { # <hosts…>
  local out rc h blocked='' tls='' date_s now
  [ -n "${LUMEN_FAKE_OFFLINE:-}" ] && { S_NET=offline; problem warn LUMEN-NET-OFFLINE "There is no internet connection." \
    "Setup downloads libraries and models." "Connect to the internet, then run ./setup.sh again."; return; }
  out=$(curl -s -m 5 http://captive.apple.com/hotspot-detect.html 2>/dev/null)
  rc=$?
  case $rc:$out in
    0:*Success*) S_NET=ok ;;
    6:*) S_NET=dns; problem warn LUMEN-NET-DNS "Website names do not resolve (DNS)." "The internet may work, but names like pypi.org cannot be found." \
           "Try another network, turn the VPN off or on, or set the DNS server to 1.1.1.1 in your network settings." ;;
    0:*) S_NET=captive; problem warn LUMEN-NET-CAPTIVE "The network shows a login page (hotel, school or cafe Wi-Fi)." \
           "Every download would receive that page instead of the file." "Open a browser, log in to the Wi-Fi, then run ./setup.sh again." ;;
    *) S_NET=offline; problem warn LUMEN-NET-OFFLINE "There is no internet connection (or it is very slow)." "Setup downloads libraries and models." \
         "Connect to the internet, then run ./setup.sh again." ;;
  esac
  [ "$S_NET" = ok ] || return
  for h in "$@"; do
    curl -s -m 5 -o /dev/null -I "https://$h/" 2>/dev/null
    rc=$?
    case $rc in
      0 | 22) ;;
      35 | 51 | 58 | 60) tls="$tls $h" ;;
      *) blocked="$blocked $h" ;;
    esac
  done
  [ -n "$tls" ] && problem warn LUMEN-NET-TLS "Secure connections to$tls fail with a certificate error." \
    "A company firewall or an antivirus replaces website certificates with its own." \
    "Use another network, or ask your IT team for their certificate and set it: export SSL_CERT_FILE=<file> NODE_EXTRA_CA_CERTS=<file>"
  [ -n "$blocked" ] && problem warn LUMEN-NET-BLOCKED "These download sites cannot be reached:$blocked." \
    "The network blocks them, or they are down." "Try another network (a phone hotspot works), then run ./setup.sh again. Downloads that need other sites still run."
  date_s=$(curl -s -m 5 -I https://github.com/ 2>/dev/null | awk -F': ' 'tolower($1) == "date" { print $2 }' | tr -d '\r')
  if [ -n "$date_s" ]; then
    now=$(date -u +%s)
    date_s=$(LC_ALL=C date -u -j -f '%a, %d %b %Y %H:%M:%S %Z' "$date_s" +%s 2>/dev/null || LC_ALL=C date -u -d "$date_s" +%s 2>/dev/null)
    if [ -n "$date_s" ] && { [ $((now - date_s)) -gt 300 ] || [ $((date_s - now)) -gt 300 ]; }; then
      problem warn LUMEN-CLOCK "The computer's clock is off by more than 5 minutes." "Secure downloads check the date and fail when it is wrong." \
        "Turn on automatic date and time (System Settings > General > Date & Time), then run ./setup.sh again."
    fi
  fi
}

# ------------------------------------------------------------------ the whole scan

scan_all() { # [warn|fix: level for a busy port] [quick]
  problems_reset
  scan_computer
  scan_files
  scan_shell_env
  scan_tools
  scan_lumen "${2:-}"
  scan_ports "${1:-warn}"
}

# ------------------------------------------------------------------ the report

tool_row() { # <label> <found> <needed> <ok|bad|warn>
  case $4 in
    ok) line_ok "$(printf '%-18s %-46s %s' "$1" "$2" "$3")" ;;
    warn) line_warn "$(printf '%-18s %-46s %s' "$1" "$2" "$3")" ;;
    *) line_bad "$(printf '%-18s %-46s %s' "$1" "$2" "$3")" ;;
  esac
}

report_full() {
  local v mark p owner list f
  title "This computer"
  row "$( [ "$(problem_count stop)" -gt 0 ] && echo bad || echo ok)" System "$S_OS_LABEL, ${S_CHIP:-$S_ARCH} ($S_ARCH), $S_CORES cores"
  row "$( [ "${S_MEM_MB:-0}" -lt 7000 ] && echo warn || echo ok)" Memory "$(mb_to_gb "$S_MEM_MB") GB${S_MEM_FREE_PCT:+ ($S_MEM_FREE_PCT % free now)}$( [ "${S_SWAP_USED_MB:-0}" -gt 1024 ] && echo "; swap $(mb_to_gb "$S_SWAP_USED_MB") GB in use")"
  row "$( [ "${S_DISK_FREE_MB:-0}" -lt 10240 ] && echo warn || echo ok)" Disk "$(mb_to_gb "$S_DISK_FREE_MB") GB free here$( [ "$S_DISK_SAME" = 0 ] && echo " · $(mb_to_gb "$S_HOME_FREE_MB") GB in the home folder") · $(mb_to_gb "$S_TMP_FREE_MB") GB in the temp folder"
  [ -n "$S_POWER" ] && row warn Power "$S_POWER"

  title "Tools"
  printf '    %-18s %-46s %s\n' '' found needed
  if [ "$S_OS" = Darwin ]; then
    tool_row "Xcode tools" "${S_XCODE:-?}" "" "$([ "${S_XCODE:-}" = installed ] && echo ok || echo warn)"
    tool_row Homebrew "${S_BREW_VER:-not found}" "(to install tools)" "$([ -n "$S_BREW" ] && echo ok || echo warn)"
  fi
  if [ -n "$S_DOCKER" ]; then
    v="$S_DOCKER_VER · $S_DOCKER_KIND · Compose ${S_COMPOSE:-missing}$([ "$S_DOCKER_UP" = 1 ] && echo ' · running' || echo ' · not running')"
    tool_row Docker "$v" "Compose v2" "$([ -n "$S_COMPOSE" ] && echo ok || echo bad)"
  else
    tool_row Docker "$([ "$S_DOCKER_KIND" = none ] && echo 'not found' || echo "$S_DOCKER_KIND, not opened yet")" "Compose v2" bad
  fi
  v=${S_OLLAMA_SERVER_VER:-${S_OLLAMA_VER:-}}
  if [ -n "$v" ]; then
    tool_row Ollama "$v ($([ "$S_OLLAMA_APP" = 1 ] && echo app || echo 'command line')$([ -n "$S_OLLAMA_SERVER_VER" ] && echo ', running'))" "$NEED_OLLAMA or newer" \
      "$(ver_ge "$v" "$NEED_OLLAMA" && echo ok || echo bad)"
  elif [ "$S_OLLAMA_APP" = 1 ]; then
    tool_row Ollama "app installed, not running" "$NEED_OLLAMA or newer" warn
  else
    tool_row Ollama "not found" "$NEED_OLLAMA or newer" bad
  fi
  if [ -n "$S_JAVA" ]; then
    tool_row Java "$S_JAVA_VER$([ -n "$S_JAVAC" ] && echo ' (with javac)' || echo ' (no javac)')" "$NEED_JAVA or newer" "$([ -n "$S_JAVAC" ] && echo ok || echo bad)"
  else
    tool_row Java "${S_JAVA_FOUND_VER:-not found}" "$NEED_JAVA or newer" bad
  fi
  tool_row uv "${S_UV_VER:-not found}" "$NEED_UV or newer" "$([ -n "$S_UV_VER" ] && ver_ge "$S_UV_VER" "$NEED_UV" && echo ok || echo bad)"
  tool_row Node "${S_NODE_VER:-${S_NODE_FIRST_VER:-not found}}" "$NEED_NODE or newer" "$([ -n "$S_NODE" ] && echo ok || echo bad)"

  title "Lumen"
  list=''
  for f in ENV_AI ENV_BACK ENV_FRONT; do eval "[ \"\$S_$f\" = ok ] && list=\"\$list.\""; done
  if [ "${#list}" = 0 ]; then row info "Settings files" "not made yet (setup makes them)"
  else row "$([ "$S_TOKENS" = nomatch ] && echo bad || echo ok)" "Settings files" "${#list} of 3$([ "$S_TOKENS" = match ] && echo ', tokens match')$([ "$S_TOKENS" = nomatch ] && echo ', tokens do NOT match')"; fi
  case $S_VENV in ok) row ok "Python libraries" "installed$([ "$S_VENV_IMAGES" = yes ] && echo ' (with image libraries)')" ;; missing) row info "Python libraries" "not installed" ;; *) row warn "Python libraries" "$S_VENV (setup repairs them)" ;; esac
  case $S_NODE_MODULES in ok) row ok "Website libraries" installed ;; missing) row info "Website libraries" "not installed" ;; *) row warn "Website libraries" "$S_NODE_MODULES (setup updates them)" ;; esac
  case $S_FRONT_BUILD in current) row ok "Website build" current ;; missing) row info "Website build" "not built" ;; *) row warn "Website build" "older than the code (rebuilt)" ;; esac
  case $S_JAR in current) row ok "Backend build" current ;; missing) row info "Backend build" "not built" ;; *) row warn "Backend build" "$S_JAR (rebuilt)" ;; esac
  if [ "$S_IMG_DB" = unknown ]; then row info "Docker images" "not checked (Docker is not running)"
  else row "$([ "$S_IMG_DB" = present ] && echo ok || echo info)" "Docker images" "database: $S_IMG_DB · search: $S_IMG_SEARCH$([ "$S_VOLUME" = present ] && echo ' · database exists')"; fi
  if [ -z "${S_OLLAMA_LIST+x}" ]; then row info "Ollama models" "not checked (Ollama is not running)"
  else
    v="$CHAT_MODEL: $(ollama_has "$CHAT_MODEL" && echo installed || echo missing) · $EMBED_MODEL: $(ollama_has "$EMBED_MODEL" && echo installed || echo missing)"
    row "$(ollama_has "$CHAT_MODEL" && ollama_has "$EMBED_MODEL" && echo ok || echo info)" "Ollama models" "$v"
  fi
  v='' mark=ok
  for f in voice_en voice_km translation background images; do
    eval "p=\$S_PIECE_$f"
    v="$v · $(printf '%s' "$f" | tr _ -): $p"
    [ "$p" = installed ] || mark=info
    [ "$p" = incomplete ] && mark=warn
  done
  row "$mark" "Model files" "${v# · }"

  title "Ports"
  v=''
  for p in $LUMEN_PORTS; do
    eval "owner=\$S_PORT_$p"
    if [ -z "$owner" ]; then line_ok "$(printf '%-6s %-11s free' "$p" "$(port_label "$p")")"
    else
      case " $S_PORTS_LUMEN " in
        *" $p "*) line_ok "$(printf '%-6s %-11s used by Lumen (%s)' "$p" "$(port_label "$p")" "${owner#* }")" ;;
        *) [ "$p" = 11434 ] && line_ok "$(printf '%-6s %-11s %s (pid %s)' "$p" "$(port_label "$p")" "${owner#* }" "${owner%% *}")" ||
             line_bad "$(printf '%-6s %-11s used by %s (pid %s)' "$p" "$(port_label "$p")" "${owner#* }" "${owner%% *}")" ;;
      esac
    fi
  done
}

# report_short: one line per section, for a scan that found nothing to fix
report_short() {
  local n=0 f p
  for f in voice_en voice_km translation background images; do eval "p=\$S_PIECE_$f"; [ "$p" = installed ] && n=$((n + 1)); done
  line_ok "$(printf '%-14s %s' 'This computer' "$S_OS_LABEL · ${S_CHIP:-$S_ARCH} · $(mb_to_gb "$S_MEM_MB") GB memory · $(mb_to_gb "$S_DISK_FREE_MB") GB free")"
  line_ok "$(printf '%-14s %s' Tools "Docker ${S_DOCKER_VER:-?} · Ollama ${S_OLLAMA_SERVER_VER:-${S_OLLAMA_VER:-app}} · Java ${S_JAVA_VER:-?} · uv ${S_UV_VER:-?} · Node ${S_NODE_VER:-?}")"
  if [ "$S_VENV" = ok ] && [ "$S_NODE_MODULES" = ok ] && [ "$S_FRONT_BUILD" = current ] && [ "$S_JAR" = current ]; then
    line_ok "$(printf '%-14s %s' Lumen "settings, libraries and builds ready · $n of 5 model files installed")"
  elif [ "$S_VENV" = missing ] && [ "$S_NODE_MODULES" = missing ] && [ "$S_JAR" = missing ]; then
    line_info "$(printf '%-14s %s' Lumen "not set up yet: setup installs the libraries and builds")"
  else
    line_info "$(printf '%-14s %s' Lumen "installed; some parts are older than the code and are updated · $n of 5 model files installed")"
  fi
  if [ -n "$S_PORTS_LUMEN" ]; then line_ok "$(printf '%-14s %s' Ports "free, or used by Lumen itself (running)")"
  else line_ok "$(printf '%-14s %s' Ports "all free")"; fi
}

# Exit code of --check: 0 when Lumen can run (no stop or fix problem), 1 otherwise
scan_verdict() { [ "$(problem_count stop)" -eq 0 ] && [ "$(problem_count fix)" -eq 0 ]; }

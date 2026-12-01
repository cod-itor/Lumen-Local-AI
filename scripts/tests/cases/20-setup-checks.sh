# setup.sh: computers Lumen cannot be installed on, flags, --check, no keyboard

nothing_changed() { # the run made no settings file, no saved choice, ran no installer
  expect_no_file "$SB/ai-service/.env"
  expect_no_file "$SB/backend/.env"
  expect_no_file "$SB/.lumen/choices"
  expect_no_call '^(brew install|uv sync --frozen$|npm ci|ollama pull)|compose.* pull'
}

stop_case() { # <title> <code> <environment>
  case_begin "stop: $1"
  new_sandbox tools
  E=$3 lumen setup --yes --no-start
  expect_rc 1
  expect_out "$2" "nothing was changed"
  nothing_changed
  case_end
}
stop_case "Windows (Git Bash)" LUMEN-OS-WINDOWS "LUMEN_FAKE_OS=MINGW64_NT-10.0-22631"
stop_case "WSL 1" LUMEN-WSL1 "LUMEN_FAKE_OS=Linux LUMEN_FAKE_WSL=wsl1 LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_GLIBC=2.39"
stop_case "Intel Mac" LUMEN-MAC-INTEL "LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_ROSETTA=0 LUMEN_FAKE_ARM_CAPABLE=0"
stop_case "terminal under Rosetta" LUMEN-ROSETTA "LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_ROSETTA=1"
stop_case "macOS 13" LUMEN-MACOS-OLD "LUMEN_FAKE_MACOS=13.6.1"
stop_case "3 GB of memory" LUMEN-MEM-TOO-SMALL "LUMEN_FAKE_MEM_MB=3000"
stop_case "unknown system" LUMEN-OS-UNKNOWN "LUMEN_FAKE_OS=SunOS"
stop_case "32-bit ARM Linux" LUMEN-CPU-UNSUPPORTED "LUMEN_FAKE_OS=Linux LUMEN_FAKE_ARCH=armv7l LUMEN_FAKE_GLIBC=2.39"
stop_case "musl Linux" LUMEN-LINUX-MUSL "LUMEN_FAKE_OS=Linux LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_GLIBC=musl"
stop_case "exFAT disk" LUMEN-FS-FOREIGN "LUMEN_FAKE_FS=exfat"

case_begin "stop: run as root (setup and start)"
new_sandbox tools
E="LUMEN_FAKE_UID=0" lumen setup --yes
expect_rc 1
expect_out LUMEN-ROOT "Do not run setup with sudo"
nothing_changed
E="LUMEN_FAKE_UID=0" lumen start
expect_rc 1
expect_out LUMEN-ROOT
expect_no_call '^uv run'
case_end

case_begin "--help and an unknown option"
new_sandbox tools
lumen setup --help
expect_rc 0
expect_out "Usage: ./setup.sh" "--install-tools" "--features LIST"
lumen start --help
expect_rc 0
expect_out "Usage: ./start.sh" "--stop" "--status"
lumen setup --bogus
expect_rc 2
expect_out "Unknown option: --bogus" "Usage: ./setup.sh"
lumen start --bogus
expect_rc 2
expect_out "Unknown option: --bogus"
case_end

case_begin "run with sh (POSIX mode) re-runs itself in bash"
new_sandbox tools
sandbox_env
OUT=$(env -i "${ENVV[@]}" /bin/sh "$SB/setup.sh" --help 2>&1)
RC=$?
expect_rc 0
expect_out "Usage: ./setup.sh"
case_end

case_begin "--check on a ready computer: exit 0, report, nothing written"
new_sandbox tools
before=$(cd "$SB" && find . | sort)
lumen setup --check
expect_rc 0
expect_out "This computer" "Tools" "Ports" "Result: Lumen can be installed and run on this computer"
[ "$before" = "$(cd "$SB" && find . | sort)" ] || bad "--check changed files: $(diff <(echo "$before") <(cd "$SB" && find . | sort) | head -n 3)"
nothing_changed
expect_call 'curl .*captive.apple.com'
case_end

case_begin "--check with tools missing: exit 1 and every missing tool named"
new_sandbox fresh
lumen setup --check
expect_rc 1
expect_out LUMEN-TOOL-DOCKER LUMEN-TOOL-OLLAMA LUMEN-TOOL-JAVA LUMEN-TOOL-UV LUMEN-TOOL-NODE "Result: fix the problems"
nothing_changed
case_end

case_begin "--check offline: a warning with its solution, never a stop by itself"
new_sandbox tools
touch "$SB_STATE/offline"
lumen setup --check
expect_rc 0
expect_out LUMEN-NET-OFFLINE "Connect to the internet"
case_end

case_begin "no keyboard and no --yes: setup only checks"
new_sandbox tools
lumen setup
expect_rc 0
expect_out "No keyboard is attached" "Result: Lumen can be installed and run on this computer"
nothing_changed
case_end

case_begin "warnings are shown but do not block: 8 GB, few cores, swap, battery, VM, cloud folder, moved folder"
new_sandbox installed
sed -i '' 's#^root=.*#root=/Users/someone/Old Lumen#' "$SB/.lumen/choices"
E="LUMEN_FAKE_MEM_MB=8192 LUMEN_FAKE_CORES=4 LUMEN_FAKE_SWAP_USED_MB=6000 LUMEN_FAKE_BATTERY=30 LUMEN_FAKE_VM=1 LUMEN_FAKE_CLOUD=1" lumen setup --check
expect_rc 0
expect_out LUMEN-MEM-8GB LUMEN-CPU-FEW LUMEN-SWAP-HEAVY LUMEN-POWER-BATTERY LUMEN-VM LUMEN-CLOUD-SYNC LUMEN-MOVED
case_end

case_begin "files that would break Lumen are named: CRLF, byte-order mark, ._ files, quarantine, lost execute bit"
new_sandbox tools
printf 'a\r\nb\r\n' >"$SB/docker-compose.yml"
printf '\xef\xbb\xbf---\nid: x\n---\n' >"$SB/rules/system_prompt.md"
: >"$SB/rules/._chat.md"
chmod -x "$SB/start.sh"
touch "$SB_STATE/quarantine"
lumen setup --check
expect_rc 1
expect_out LUMEN-CRLF LUMEN-BOM LUMEN-DOTUNDERSCORE LUMEN-QUARANTINE LUMEN-NOT-EXECUTABLE
case_end

case_begin "shell variables that mislead Lumen are named, never their values"
new_sandbox tools
E="DATABASE_URL=postgresql://u:secretpw@db/x OLLAMA_HOST=10.0.0.5:11434 OLLAMA_ORIGINS=* HTTPS_PROXY=http://proxy:3128 FEATURE_IMAGES=true" lumen setup --check
expect_out LUMEN-ENV-SHELL LUMEN-ENV-OLLAMA-HOST LUMEN-ENV-OLLAMA-ORIGINS LUMEN-ENV-PROXY DATABASE_URL FEATURE_IMAGES
expect_no_out secretpw 10.0.0.5
case_end

case_begin "settings that stop a service are named: bad value, template secrets, demo switch, empty file"
new_sandbox installed
printf 'AI_PROFILE=fast\n' >>"$SB/ai-service/.env"
echo 'NEXT_PUBLIC_LUMEN_DEMO=1' >>"$SB/frontend/.env.local"
cp "$SB/backend/.env.example" "$SB/backend/.env"
lumen setup --check
expect_rc 1
expect_out LUMEN-ENV-BAD-VALUE "ai-service/.env:AI_PROFILE" LUMEN-ENV-DEMO LUMEN-ENV-TEMPLATE-SECRET
: >"$SB/frontend/.env.local"
lumen setup --check
expect_out LUMEN-ENV-EMPTY
case_end

case_begin "token mismatch: asked first; no answer keeps the file, yes rewrites only that line"
new_sandbox installed
sed -i '' 's/^AI_SERVICE_TOKEN=.*/AI_SERVICE_TOKEN=other-token-zzzzzzzzzzzzz/' "$SB/backend/.env"
cp "$SB/backend/.env" "$T_TMP/case$N/backend.before"
E="LUMEN_ANSWERS=n" lumen setup --no-start
expect_rc 1
expect_out LUMEN-TOKEN-MISMATCH "nothing was changed"
cmp -s "$T_TMP/case$N/backend.before" "$SB/backend/.env" || bad "backend/.env changed after a no"
lumen setup --yes --no-start
expect_rc 0
expect_out "AI_SERVICE_TOKEN now matches"
expect_no_out test-token-aaaa other-token-zzzz
[ "$(diff "$T_TMP/case$N/backend.before" "$SB/backend/.env" | grep -c '^[<>]')" = 2 ] || bad "more than one line changed"
case_end

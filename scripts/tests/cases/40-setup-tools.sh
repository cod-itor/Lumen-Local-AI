# setup.sh: missing or old tools, Homebrew, Linux, busy ports

no_tool_installs() { expect_no_call '^brew install|raw.githubusercontent.com/Homebrew'; }

case_begin "tools missing, --yes without --install-tools: the commands are shown, nothing installed"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
lumen setup --yes --no-start
expect_rc 1
expect_out "Missing tools" "brew install --cask docker-desktop" "brew install --cask ollama-app" "brew install --cask temurin@21" \
  "brew install uv" "brew install node" "./setup.sh --install-tools"
no_tool_installs
expect_no_file "$SB/ai-service/.env"
case_end

case_begin "--install-tools: Homebrew installs every tool, Docker's first launch is explained, then the whole setup runs"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
lumen setup --yes --install-tools --no-start
expect_rc 0
expect_call '^brew install --cask docker-desktop$'
expect_call '^brew install --cask ollama-app$'
expect_call '^brew install --cask temurin@21$'
expect_call '^brew install --formula uv$'
expect_call '^brew install --formula node$'
expect_call '^brew info --json=v2 --cask docker-desktop'
expect_no_call '^brew (update|upgrade)'
expect_out "Homebrew will ask for your Mac password" "Docker Desktop opens for the first time" "Click Accept" \
  "Use recommended settings" "Continue without signing in" "Docker is running" "Starting Ollama (ollama serve"
expect_call '^ollama pull llama3.2$'
# the ollama serve setup started for the downloads is stopped again
expect_port_down 11434
expect_file "$SB/.lumen/choices"
case_end

case_begin "menu: show me the commands"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
E="LUMEN_ANSWERS=3" lumen setup --no-start
expect_rc 1
expect_out "How should setup get them?" "Install these, then run ./setup.sh again:"
no_tool_installs
case_end

case_begin "menu: ask me for each one; a tool I decline is not installed"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
E="LUMEN_ANSWERS=2,y,n,y,y,y" lumen setup --no-start
expect_rc 1
expect_call '^brew install --cask docker-desktop$'
expect_no_call 'brew install --cask ollama-app'
expect_out "Install Ollama (about 200 MB)? [Y/n] n" "Ollama: brew install --cask ollama-app"
case_end

case_begin "no Homebrew: the official installer is shown and only run after a yes"
new_sandbox fresh
E="LUMEN_ANSWERS=1,n" lumen setup --no-start
expect_rc 1
expect_out "Homebrew is not installed" "https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh" "Run it now? [Y/n] n"
no_tool_installs
case_end

case_begin "no Xcode command line tools: Apple's installer is only opened after a yes"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
E="LUMEN_FAKE_XCODE=missing LUMEN_ANSWERS=1,n" lumen setup --no-start
expect_rc 1
expect_out LUMEN-TOOL-XCODE "Open Apple's installer now? [Y/n] n"
expect_no_call '^xcode-select --install'
no_tool_installs
case_end

case_begin "a Homebrew install that fails: named with its log, the others still tried"
new_sandbox fresh
sed -i '' '/^brew$/d' "$SB_STATE/missing"
touch "$SB_STATE/fail.brew"
lumen setup --yes --install-tools --no-start
expect_rc 1
expect_out LUMEN-TOOL-INSTALL-FAILED "Download failed"
[ "$(calls_count '^brew install')" -ge 5 ] || bad "not every tool was tried"
case_end

case_begin "Linux: install commands are shown, never run (even with --install-tools)"
new_sandbox fresh
E="LUMEN_FAKE_OS=Linux LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_GLIBC=2.39" lumen setup --yes --install-tools --no-start
expect_rc 1
expect_out "Install Docker Engine: https://docs.docker.com/engine/install/" "sudo apt install openjdk-21-jdk" \
  "curl -fsSL https://ollama.com/install.sh | sh" "nvm install 22"
no_tool_installs
case_end

case_begin "old tools: Java 17, Node 18 (installable), Ollama 0.9 and uv 0.4 (updated by hand)"
new_sandbox tools
echo 17.0.9 >"$SB_STATE/java.version"
echo 18.19.0 >"$SB_STATE/node.version"
lumen setup --yes --no-start
expect_rc 1
expect_out "Java 17.0.9 is installed, but Lumen needs Java 21" "Node 18.19.0 is too old"
rm "$SB_STATE/java.version" "$SB_STATE/node.version"
echo 0.9.0 >"$SB_STATE/ollama.version"
echo 0.4.0 >"$SB_STATE/uv.version"
lumen setup --yes --no-start
expect_rc 1
expect_out LUMEN-OLLAMA-OLD "Ollama 0.9.0 is too old" LUMEN-TOOL-UV "brew upgrade uv" "Fix the problem above, then run ./setup.sh again."
no_tool_installs
case_end

case_begin "Java without javac (a runtime only): named, and installable"
new_sandbox tools
mkdir -p "$SB_STATE/t" && cp -R "$T_DIR/shims" "$T_DIR"/fake-* "$SB_STATE/t/" && rm "$SB_STATE/t/shims/javac"
E="PATH=$SB_STATE/t/shims:/usr/bin:/bin:/usr/sbin:/sbin SHIM_DIR=$SB_STATE/t/shims" lumen setup --yes --no-start
expect_rc 1
expect_out LUMEN-JAVA-NO-JDK "brew install --cask temurin@21"
case_end

case_begin "Docker Desktop installed but never opened: not a missing tool; setup opens it"
new_sandbox tools
echo docker >>"$SB_STATE/missing"
rm "$SB_STATE/docker.up"
E="LUMEN_FAKE_DOCKER_KIND=desktop" lumen setup --check
expect_out LUMEN-DOCKER-NEVER-OPENED
expect_no_out "brew install --cask docker-desktop"
case_end

case_begin "a port held by another program: a warning in setup, named with the program"
new_sandbox tools
E="LUMEN_FAKE_PORT_BUSY=3000:node-other-app,8888:jupyter" lumen setup --check
expect_rc 0
expect_out LUMEN-PORT-3000 "node-other-app (pid 4242)" LUMEN-PORT-8888 "Jupyter uses 8888"
case_end

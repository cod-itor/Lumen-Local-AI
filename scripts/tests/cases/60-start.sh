# start.sh: what it starts, what it refuses, stale builds, Docker and Ollama closed, a part that fails

case_begin "never set up, no keyboard: asks nothing, says setup is needed, exit 1"
new_sandbox tools
lumen start --no-open
expect_rc 1
expect_out LUMEN-NEEDS-SETUP "Lumen has not been set up on this computer yet." "Run ./setup.sh in a terminal" "Lumen was not started."
expect_no_out "starting setup"
expect_no_call '^uv run|^uv sync|^npm|compose.* (up|pull)'
case_end

case_begin "never set up, on a terminal: one line, setup runs, then Lumen starts with what was chosen"
new_sandbox tools
E="LUMEN_NO_WATCH=1 LUMEN_ANSWERS=enter,enter,y" lumen start --no-open
expect_rc 0
expect_out "Lumen has not been set up on this computer yet, starting setup" "Step 1 of 11 · Settings files" \
  "Setup is done. Starting Lumen" "Lumen is running."
expect_no_out "Start Lumen now?" LUMEN-NOT-RECORDED
expect_call '^npm ci --no-audit --no-fund$'
expect_call 'compose --project-directory .* up -d --pull never postgres searxng$'
expect_call '^next start -H 127.0.0.1 -p 3000$'
expect_line "$SB/.lumen/choices" "features=chat_builtin,documents,web"
expect_port_down 8001 8080 3000
case_end

case_begin "never set up, setup quit at the first question: stops with the next step, nothing started"
new_sandbox tools
E="LUMEN_ANSWERS=q" lumen start --no-open
expect_rc 1
expect_out "starting setup" "Setup did not finish, so Lumen was not started" "Next: ./setup.sh"
expect_no_call '^uv run|^npm|^next start|compose.* up'
expect_no_file "$SB/.lumen/choices"
case_end

case_begin "never set up: --no-setup, --check, --status and --stop never run setup"
new_sandbox tools
E="LUMEN_ANSWERS=enter,enter,y" lumen start --no-open --no-setup
expect_rc 1
expect_out LUMEN-NOT-SET-UP "Run ./setup.sh first." "Lumen was not started."
for a in --check --status --stop; do
  E="LUMEN_ANSWERS=enter,enter,y" lumen start "$a"
  expect_no_out "starting setup" "Step 1 of"
done
E="LUMEN_ANSWERS=enter,enter,y" lumen start --check
expect_rc 1
expect_out "Result: Lumen has not been set up on this computer yet. Next: ./setup.sh"
expect_no_call '^uv sync|^npm|compose.* (up|pull)'
expect_no_file "$SB/.lumen/choices"
case_end

case_begin "a partial setup record: today's message, no silent reinstall"
new_sandbox installed
rm -rf "$SB/frontend/node_modules"
E="LUMEN_ANSWERS=enter,enter,y" lumen start --no-open
expect_rc 1
expect_out LUMEN-NOT-SET-UP "Run ./setup.sh first."
expect_no_out "starting setup"
expect_no_call '^npm|^uv sync'
case_end

case_begin "--check: says what start would do, changes nothing"
new_sandbox installed
lumen start --check
expect_rc 0
expect_out "Lumen start check (nothing is changed)" "Website" "built, matches the code" "Result: ./start.sh can start Lumen."
expect_no_call '^uv run|^java -X|^next|^mvnw|compose.* up'
expect_port_down 8001 8080 3000
case_end

case_begin "website stamp touched by hand after the code changed: still seen as older than the code"
new_sandbox installed
touch -t 202601030000 "$SB/frontend/.next/BUILD_ID"
touch -t 202601040000 "$SB/frontend/src/app/page.tsx"
touch "$SB/.lumen/stamps/frontend"
lumen start --check
expect_out "older than the code: start rebuilds it"
# a fresh clone has no stamp: the build's own BUILD_ID decides
rm "$SB/.lumen/stamps/frontend"
lumen start --check
expect_out "older than the code: start rebuilds it"
touch -t 202601030000 "$SB/frontend/src/app/page.tsx"
lumen start --check
expect_no_out "older than the code"
case_end

case_begin "backend stamp touched by hand after the code changed: still seen as older than the code"
new_sandbox installed
touch -t 203001010000 "$SB/backend/src/main/java/App.java"
touch -t 203001020000 "$SB/.lumen/stamps/backend"
lumen start --check
expect_out "Backend" "older than the code: start rebuilds it (about 1 minute, offline)"
case_end

case_begin "a rebuild dates its stamp at the start, so an edit during the build is not lost"
new_sandbox installed
touch -t 202601030000 "$SB/frontend/.next/BUILD_ID" "$SB/.lumen/stamps/frontend"
touch -t 202601040000 "$SB/frontend/src/app/page.tsx"
E="LUMEN_NO_WATCH=1 LUMEN_FAKE_ONLINE=1" lumen start --no-open
expect_out "Website rebuilt"
expect_no_file "$SB/.lumen/stamps/frontend.new"
[ ! "$SB/.lumen/stamps/frontend" -nt "$SB/frontend/.next/BUILD_ID" ] || bad "the stamp is newer than the build it marks"
case_end

case_begin "installed: starts each part on 127.0.0.1, offline, with the closing lines; stops them on exit"
new_sandbox installed
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out "database is running" "AI service is running" "backend is running" "website is running" "Lumen is running." \
  "Lumen:          http://localhost:3000" "To stop it:     press Ctrl+C" "To add a feature later: ./setup.sh"
expect_call 'compose --project-directory .* up -d --pull never postgres searxng$'
expect_call '^uv run --frozen --no-sync uvicorn app.main:app --host 127.0.0.1 --port 8001$'
expect_call '^java -Xmx1g -jar .*backend-0.0.1-SNAPSHOT.jar --server.address=127.0.0.1$'
expect_call '^next start -H 127.0.0.1 -p 3000$'
expect_no_call '^uv sync|^npm|^next build|^mvnw|^ollama pull|compose.* pull'
expect_port_down 8001 8080 3000
expect_no_file "$SB_STATE/run.postgres"
expect_no_file "$SB_STATE/run.searxng"
never_forbidden
case_end

case_begin "backend memory: LUMEN_BACKEND_MEMORY changes it; a wrong value falls back to 1g"
new_sandbox installed
E="LUMEN_NO_WATCH=1 LUMEN_BACKEND_MEMORY=2g" lumen start --no-open
expect_call '^java -Xmx2g -jar'
calls_reset
E="LUMEN_NO_WATCH=1 LUMEN_BACKEND_MEMORY=lots" lumen start --no-open
expect_out "LUMEN_BACKEND_MEMORY must look like 1g"
expect_call '^java -Xmx1g -jar'
case_end

case_begin "the browser opens unless --no-open"
new_sandbox installed
E="LUMEN_NO_WATCH=1" lumen start
expect_rc 0
grep -q 'http://localhost:3000' "$SB_STATE/opened" 2>/dev/null || bad "the browser was not opened"
case_end

case_begin "dry run: prints the commands, starts nothing"
new_sandbox installed
lumen start --dry-run --no-open
expect_rc 0
expect_out "[dry run] docker compose up -d --pull never postgres searxng" "[dry run] in ai-service: env UV_OFFLINE=1" "next start -H 127.0.0.1 -p 3000"
expect_no_call '^uv run|^java -X|^next start|compose.* up'
case_end

case_begin "legacy install without .lumen/: said once, still starts"
new_sandbox installed
rm "$SB/.lumen/choices"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out LUMEN-NOT-RECORDED "Lumen is running."
case_end

case_begin "already running: says so with the address, starts nothing twice; --status and --stop"
new_sandbox installed
lumen_bg start --no-open
wait_for_output "Watching Lumen" 40 || bad "start did not finish starting"
lumen start --no-open
expect_rc 0
expect_out "Lumen is already running (started by ./start.sh, pid $BG_PID)" "Open: http://localhost:3000"
[ "$(calls_count '^uv run')" = 1 ] || bad "the AI service was started twice"
lumen start --status
expect_rc 0
expect_out "website" "running (" "Started by ./start.sh (pid $BG_PID)" "Address: http://localhost:3000"
lumen start --stop
expect_out "Stopping the Lumen that ./start.sh (pid $BG_PID) started" "Stopped."
wait_gone "$BG_PID" 30 || bad "start.sh did not end after --stop"
expect_port_down 8001 8080 3000
lumen start --stop
expect_out "Nothing to stop"
case_end

case_begin "partly running (a part started by hand): refused, the hand-started part is left alone"
new_sandbox installed
other=$(fake_server 8001 "$SB/ai-service" "$T_DIR/shims/uv" run --frozen uvicorn app.main:app --port 8001)
lumen start --no-open
expect_rc 1
expect_out LUMEN-PARTLY-RUNNING "Lumen was not started."
kill -0 "$other" 2>/dev/null || bad "the hand-started part was stopped"
kill "$other" 2>/dev/null
case_end

case_begin "a port held by another program: refused and named; that program keeps running"
new_sandbox installed
other=$(fake_server 8080 "$SB_HOME" "$T_DIR/shims/java" -jar /tmp/other-app.jar)
lumen start --no-open
expect_rc 1
expect_out LUMEN-PORT-8080 "(pid $other)" "Lumen was not started."
kill -0 "$other" 2>/dev/null || bad "the other program was stopped"
kill "$other" 2>/dev/null
case_end

case_begin "the website is older than the code: rebuilt (offline-safe), then started"
new_sandbox installed
touch "$SB/frontend/src/app/page.tsx"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out "The website build is older than the code" "Website rebuilt"
expect_call '^next build$'
case_end

case_begin "offline and the website is older: LUMEN-BUILD-OFFLINE, the previous build starts without a question"
new_sandbox installed
touch "$SB/frontend/src/app/page.tsx" "$SB_STATE/offline"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out LUMEN-BUILD-OFFLINE "Starting the previous version of the website" "Lumen is running."
expect_no_out "[Y/n]"
case_end

case_begin "the website build fails: the previous build starts, the error and its log are named (no terminal needed)"
new_sandbox installed
touch "$SB/frontend/src/app/page.tsx" "$SB_STATE/build.fail"
E="LUMEN_NO_WATCH=1 LUMEN_FAKE_ONLINE=1" lumen start --no-open
expect_rc 0
expect_out LUMEN-BUILD-FAILED "error TS2741: Property 'upToDate' is missing" "tail -n 40" "website-build.log" \
  "Starting the previous version of the website" "website is running" "Lumen is running."
expect_call '^next start -H 127.0.0.1 -p 3000$'
[ "$(cat "$SB/frontend/.next/BUILD_ID" 2>/dev/null)" = fake-build ] || bad "the previous build was not kept"
expect_no_file "$SB/.lumen/stamps/frontend.new"
lumen start --check
expect_out "older than the code: start rebuilds it"
case_end

case_begin "the website build fails and no previous build is left: start stops with exit 1"
new_sandbox installed
touch "$SB/frontend/src/app/page.tsx" "$SB_STATE/build.fail" "$SB_STATE/build.fail.noold"
E="LUMEN_NO_WATCH=1 LUMEN_FAKE_ONLINE=1" lumen start --no-open
expect_rc 1
expect_out LUMEN-BUILD-FAILED "There is no previous website build to start instead. Lumen was not started."
expect_no_call '^next start|^uv run|^java -X'
case_end

case_begin "the backend is older than the code: rebuilt offline; a failed rebuild starts the previous jar with the error named"
new_sandbox installed
touch "$SB/backend/src/main/java/App.java"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out "Backend rebuilt"
expect_call '^mvnw -o -q -DskipTests package$'
touch "$SB/backend/src/main/java/App.java" "$SB_STATE/m2.empty"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out LUMEN-BUILD-OFFLINE-BACKEND "Starting the previous version of the backend" "backend is running"
rm "$SB_STATE/m2.empty"
touch "$SB/backend/src/main/java/App.java" "$SB_STATE/fail.mvn"
calls_reset
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out LUMEN-BUILD-FAILED-BACKEND "[ERROR] COMPILATION ERROR" "backend-build.log" "Starting the previous version of the backend" "Lumen is running."
expect_call '^java -Xmx1g -jar .*backend-0.0.1-SNAPSHOT.jar'
case_end

case_begin "libraries changed since setup: start never downloads, it asks for setup"
new_sandbox installed
touch "$SB/ai-service/uv.lock" "$SB_STATE/venv.stale"
lumen start --no-open
expect_rc 1
expect_out LUMEN-LIBS-CHANGED "Run ./setup.sh"
expect_no_call '^uv sync --frozen$'
case_end

case_begin "Docker closed: opened, and left running at the end (said so)"
new_sandbox installed
rm "$SB_STATE/docker.up"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_call '^open -g -a Docker$'
expect_out "Docker is running" "left running: Docker Desktop"
case_end

case_begin "Docker does not come up: LUMEN-DOCKER-NOT-STARTING after the time limit"
new_sandbox installed
rm "$SB_STATE/docker.up"
touch "$SB_STATE/docker.never"
lumen start --no-open
expect_rc 1
expect_out LUMEN-DOCKER-NOT-STARTING "Lumen was not started."
case_end

case_begin "Ollama closed: the app is opened; with the command line only, ollama serve is started and stopped again"
new_sandbox installed
rm "$SB_STATE/ollama.app"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_call '^open -g -a Ollama$'
expect_out "left running: the Ollama app"
rm -f "$SB_STATE/ollama.app"
E="LUMEN_NO_WATCH=1 LUMEN_FAKE_OLLAMA_APP=0" lumen start --no-open
expect_rc 0
expect_call '^ollama serve$'
expect_out "stopped Ollama server"
expect_port_down 11434
case_end

case_begin "the AI service fails: the cause and its fix are named, what was started is stopped"
new_sandbox installed
touch "$SB_STATE/fail.ai"
lumen start --no-open
expect_rc 1
expect_out LUMEN-VENV-BROKEN "ModuleNotFoundError" "Run ./setup.sh; it repairs them." "Lumen was not started."
expect_no_file "$SB_STATE/run.postgres"
case_end

case_begin "the backend fails (database password): named; the AI service is stopped again"
new_sandbox installed
touch "$SB_STATE/fail.backend"
lumen start --no-open
expect_rc 1
expect_out LUMEN-DB-PASSWORD "stopped AI service" "Lumen was not started."
expect_port_down 8001
case_end

case_begin "only Documents chosen without Web search: the search container is not started"
new_sandbox installed
sed -i '' 's/^features=.*/features=chat_builtin,documents/' "$SB/.lumen/choices"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_call 'up -d --pull never postgres$'
expect_no_call 'up -d --pull never postgres searxng'
case_end

case_begin "search settings changed after the search container started: a warning with the one command"
new_sandbox installed
echo "2025-06-01T00:00:00.123456789Z" >"$SB_STATE/searxng-started"
lumen start --check
expect_rc 0
expect_out LUMEN-SEARCH-SETTINGS-OLD "docker compose restart searxng"
echo "2030-06-01T00:00:00.5Z" >"$SB_STATE/searxng-started"
lumen start --check
expect_no_out LUMEN-SEARCH-SETTINGS-OLD
case_end

case_begin "setup --check when everything is installed ends with ./start.sh"
new_sandbox installed
lumen setup --check
expect_rc 0
expect_out "Result: Lumen is installed on this computer. Next: ./start.sh"
expect_no_out "Next: ./setup.sh"
rm "$SB/.lumen/choices"
lumen setup --check
expect_out "Next: ./start.sh; run ./setup.sh once to record your choices"
case_end

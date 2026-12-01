# start.sh: what it starts, what it refuses, stale builds, Docker and Ollama closed, a part that fails

case_begin "not set up: refused, nothing started"
new_sandbox tools
lumen start --no-open
expect_rc 1
expect_out LUMEN-NOT-SET-UP "Run ./setup.sh first." "Lumen was not started."
expect_no_call '^uv run|compose.* up'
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

case_begin "offline and the website is older: LUMEN-BUILD-OFFLINE, the old build is offered"
new_sandbox installed
touch "$SB/frontend/src/app/page.tsx" "$SB_STATE/offline"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 1
expect_out LUMEN-BUILD-OFFLINE "Lumen was not started."
E="LUMEN_NO_WATCH=1 LUMEN_ANSWERS=y" lumen start --no-open
expect_rc 0
expect_out "Start with the old version of the website instead? [Y/n] y" "Starting the old version of the website" "Lumen is running."
case_end

case_begin "the backend is older than the code: rebuilt offline; without its libraries, the old jar is offered"
new_sandbox installed
touch "$SB/backend/src/main/java/App.java"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 0
expect_out "Backend rebuilt"
expect_call '^mvnw -o -q -DskipTests package$'
touch "$SB/backend/src/main/java/App.java" "$SB_STATE/m2.empty"
E="LUMEN_NO_WATCH=1 LUMEN_ANSWERS=y" lumen start --no-open
expect_rc 0
expect_out LUMEN-BUILD-OFFLINE-BACKEND "Starting the old version of the backend"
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

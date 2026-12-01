# start.sh while Lumen runs: Ctrl+C, changed choices, a part that dies, Ollama / search / Docker gone, memory

start_watching() { # starts Lumen in the background and waits until it watches
  lumen_bg start --no-open
  wait_for_output "Watching Lumen" 40 || bad "start did not finish starting"
}
stop_watching() { ctrl_c; wait_gone "$BG_PID" 30 || bad "start.sh did not end after Ctrl+C"; }

case_begin "Ctrl+C stops only what this start started; a running container and Ollama are left alone"
new_sandbox installed
touch "$SB_STATE/run.postgres"          # the database was already running
rm "$SB_STATE/ollama.app"
ollama_pid=$(fake_server 11434 "$SB_HOME" "$T_DIR/shims/ollama" serve)
start_watching
ctrl_c
wait_gone "$BG_PID" 30 || bad "start.sh did not end after Ctrl+C"
wait "$BG_PID"; RC=$?
bg_out
expect_rc 130
expect_out "Stopping Lumen (only what this ./start.sh started)" "stopped website" "stopped backend" "stopped AI service" \
  "stopped the searxng container"
expect_no_out "stopped the postgres container"
expect_port_down 8001 8080 3000
expect_file "$SB_STATE/run.postgres"
expect_no_file "$SB_STATE/run.searxng"
kill -0 "$ollama_pid" 2>/dev/null || bad "the Ollama that was already running was stopped"
kill "$ollama_pid" 2>/dev/null
expect_no_file "$SB/.lumen/run/started"
never_forbidden
case_end

case_begin "feature choices changed while running: LUMEN-RESTART-NEEDED"
new_sandbox installed
start_watching
awk -v b="$BB" '{ print } $0 == b { print "FEATURE_VOICE=false" }' "$SB/ai-service/.env" >"$SB/ai-service/.env.t" && mv "$SB/ai-service/.env.t" "$SB/ai-service/.env"
wait_for_output "LUMEN-RESTART-NEEDED" 10 || bad "the changed block was not noticed"
stop_watching
case_end

case_begin "a part dies: LUMEN-PART-STOPPED with its name and log"
new_sandbox installed
start_watching
kill "$(port_pid 8080)"
wait_for_output "LUMEN-PART-STOPPED  The backend stopped unexpectedly." 10 || bad "the stopped backend was not noticed"
wait_for_output "Last lines of logs/backend.log" 5 || bad "its log was not shown"
stop_watching
case_end

case_begin "Ollama gone: the app's wording (Amendment 1), naming only the chosen features; and back"
new_sandbox installed
start_watching
rm "$SB_STATE/ollama.app"
wait_for_output "LUMEN-OLLAMA-GONE  Chat with the built-in model, Documents and Web search cannot be used right now because Ollama is not running." 12 ||
  bad "no Ollama-gone message"
touch "$SB_STATE/ollama.app"
wait_for_output "Ollama answers again." 12 || bad "Ollama's return was not noticed"
stop_watching
new_sandbox installed
sed -i '' 's/^features=.*/features=chat_builtin/' "$SB/.lumen/choices"
start_watching
rm "$SB_STATE/ollama.app"
wait_for_output "LUMEN-OLLAMA-GONE  Chat with the built-in model cannot be used right now because Ollama is not running." 12 ||
  bad "the message names features that were not chosen"
stop_watching
case_end

case_begin "search service gone, Docker gone, memory almost full"
new_sandbox installed
E="LUMEN_FAKE_FREE_PCT=5" start_watching
rm "$SB_STATE/run.searxng"
wait_for_output "LUMEN-SEARCH-GONE  Web search cannot be used right now because the search service is not running." 12 || bad "no search-gone message"
wait_for_output "LUMEN-MEM-LOW-NOW" 12 || bad "no memory message"
rm "$SB_STATE/docker.up"
wait_for_output "LUMEN-DOCKER-GONE" 12 || bad "no Docker-gone message"
stop_watching
case_end

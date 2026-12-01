# setup.sh for real (with fake tools): first install, a second run, changes, failures, Ctrl+C, dry run, the lock

secrets_not_shown() { # the sandbox's generated secrets appear in no output and no step log
  local k v f
  for k in INTERNAL_TOKEN; do
    v=$(awk -F= -v k="$k" '$1 == k { print substr($0, length(k) + 2) }' "$SB/ai-service/.env" | tail -n 1)
    [ -n "$v" ] || continue
    printf '%s' "$OUT" | grep -qF -- "$v" && bad "$k was printed"
    for f in "$SB"/.lumen/logs/*.log; do [ -f "$f" ] && grep -qF -- "$v" "$f" && bad "$k is in ${f#"$SB"/}"; done
  done
  for k in JWT_SECRET PROVIDER_KEY_SECRET; do
    v=$(awk -F= -v k="$k" '$1 == k { print substr($0, length(k) + 2) }' "$SB/backend/.env" | tail -n 1)
    [ -n "$v" ] && printf '%s' "$OUT" | grep -qF -- "$v" && bad "$k was printed"
  done
  return 0
}

case_begin "first setup: every step runs once, choices and builds recorded, settings private"
new_sandbox tools
lumen setup --yes --no-start
expect_rc 0
expect_out "Step 1 of 11 · Settings files" "Step 11 of 11 · Save the choices" "Lumen:          http://localhost:3000" \
  "To stop it:     press Ctrl+C" "To add a feature later: ./setup.sh"
expect_call '^uv sync --frozen$'
expect_call '^python .*validate_rules.py'
expect_call '^npm ci --no-audit --no-fund$'
expect_call '^next build$'
expect_call '^mvnw -q -DskipTests package$'
expect_call 'compose --project-directory .* pull postgres searxng$'
expect_call 'compose --project-directory .* up -d --pull never postgres$'
expect_call '^ollama pull llama3.2$'
expect_call '^ollama pull embeddinggemma$'
expect_line "$SB/.lumen/choices" "features=chat_builtin,documents,web"
expect_line "$SB/.lumen/choices" "chat_model=llama3.2"
expect_line "$SB/.lumen/choices" "preset=recommended"
expect_line "$SB/.lumen/builds" "jar=backend/target/backend-0.0.1-SNAPSHOT.jar"
for f in venv frontend backend; do expect_file "$SB/.lumen/stamps/$f"; done
for f in ai-service/.env backend/.env frontend/.env.local; do [ "$(stat -f %Lp "$SB/$f")" = 600 ] || bad "$f is not private (600)"; done
[ "$(block_of | tr '\n' ' ')" = "AI_PROFILE=full OLLAMA_CHAT_MODEL=llama3.2 FEATURE_BG_REMOVAL=false FEATURE_TRANSLATION=false FEATURE_VOICE=false FEATURE_IMAGES=false " ] ||
  bad "block is: $(block_of | tr '\n' ' ')"
# the database setup started for its check is stopped again; its data volume is never touched
expect_no_file "$SB_STATE/run.postgres"
expect_no_file "$SB/.lumen/lock"
expect_no_file "$SB/.lumen/run/setup-started"
never_forbidden
secrets_not_shown
case_end

case_begin "second setup: nothing is downloaded or built again"
calls_reset
lumen setup --yes --no-start
expect_rc 0
expect_out "Nothing needs to be downloaded." "Step 1 of 4 · Settings files" "the images are already downloaded"
expect_no_call '^uv sync|^npm ci|^next build|^mvnw|^ollama pull|compose.* pull'
never_forbidden
case_end

case_begin "changing the choice: Web search off is written as a switch, its files are kept"
lumen setup --yes --no-start --features chat,documents
expect_rc 0
expect_out "Web search: off (its files are kept)"
block_of | grep -qx FEATURE_WEB_SEARCH=false || bad "no FEATURE_WEB_SEARCH=false"
block_of | grep -q FEATURE_DOCUMENTS && bad "Documents was switched off"
expect_line "$SB/.lumen/choices" "features=chat_builtin,documents"
expect_file "$SB_STATE/img.searxng_searxng_2026.10.24-ef0ec03da"
case_end

case_begin "a step that fails does not stop the others; the summary names it with its log and retry"
new_sandbox tools
touch "$SB_STATE/fail.npm"
lumen setup --yes --no-start
expect_rc 1
expect_out LUMEN-STEP-FAILED "npm error code ECONNRESET" "skipped: the website's libraries are not installed" \
  "Log:   .lumen/logs/website-libraries.log" "Retry: ./setup.sh" "Lumen cannot start until the failed step \"website-libraries\" works"
expect_call '^mvnw -q -DskipTests package$'
expect_call '^ollama pull embeddinggemma$'
expect_file "$SB/.lumen/choices"
case_end

case_begin "a model file download that fails: the other parts still install"
new_sandbox tools
touch "$SB_STATE/fail.piece"
lumen setup --yes --no-start --features chat,background
expect_rc 1
expect_out "Background removal (download" "HTTP 503 from huggingface.co" "Lumen:          http://localhost:3000"
expect_line "$SB/.lumen/choices" "features=chat_builtin,bg"
case_end

case_begin "offline before downloads: asked first (no keyboard answer means no), nothing changed"
new_sandbox tools
touch "$SB_STATE/offline"
E="LUMEN_ANSWERS=enter,enter,y" lumen setup --no-start
expect_rc 1
expect_out LUMEN-NET-OFFLINE "The downloads will probably fail. Continue anyway? [y/N]" "Nothing was changed."
expect_no_file "$SB/ai-service/.env"
expect_no_file "$SB/.lumen/lock"
case_end

case_begin "dry run: prints every command and runs none"
new_sandbox tools
lumen setup --yes --no-start --dry-run
expect_rc 0
expect_out "[dry run] uv sync --frozen" "[dry run] npm ci --no-audit --no-fund" "[dry run] ./node_modules/.bin/next build" \
  "[dry run] sh ./mvnw -q -DskipTests package" "[dry run] docker compose up -d --pull never postgres" "[dry run] ollama pull llama3.2" \
  "[dry run] write the feature block in ai-service/.env:"
expect_no_call '^uv sync --frozen$|^npm ci|^next build|^mvnw|^ollama pull|compose.* (pull|up)'
expect_no_file "$SB/ai-service/.env"
expect_no_file "$SB/.lumen/choices"
case_end

case_begin "Ctrl+C during setup: stops what setup started (database, ollama serve), keeps what was already running"
new_sandbox tools
rm "$SB_STATE/ollama.app"
touch "$SB_STATE/slow.pull"
other=$(fake_server 8001 "$SB_HOME" "$T_DIR/shims/uv" run other-program)
E="LUMEN_FAKE_OLLAMA_APP=0" lumen_bg setup --yes --no-start
wait_for_output "ollama pull llama3.2 (about" 60 || bad "setup did not reach the model download"
expect_port_up 11434
[ -f "$SB_STATE/run.postgres" ] || bad "the database check did not start the database"
sleep 1
ctrl_c
wait_gone "$BG_PID" 30 || bad "setup did not end after Ctrl+C"
wait "$BG_PID"; RC=$?
bg_out
expect_rc 130
expect_port_down 11434
expect_no_file "$SB_STATE/run.postgres"
expect_no_file "$SB/.lumen/lock"
kill -0 "$other" 2>/dev/null || bad "a program setup did not start was stopped"
kill "$other" 2>/dev/null
case_end

case_begin "two at once: a second setup (or start) waits for the first"
new_sandbox installed
sleep 300 &
holder=$!
mkdir -p "$SB/.lumen/lock" && echo "$holder" >"$SB/.lumen/lock/pid"
lumen setup --yes --no-start
expect_rc 1
expect_out "Another ./setup.sh or ./start.sh is busy in this folder (pid $holder)"
E="LUMEN_NO_WATCH=1" lumen start --no-open
expect_rc 1
expect_out "./setup.sh or another ./start.sh is busy in this folder (pid $holder)"
expect_no_call '^uv run'
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
# a lock whose owner has ended is taken over
lumen setup --yes --no-start
expect_rc 0
case_end

case_begin "setup while Lumen runs: it says a restart is needed"
new_sandbox installed
lumen_bg start --no-open
wait_for_output "Watching Lumen" 40 || bad "start did not finish starting"
lumen setup --yes --no-start --features chat,documents
expect_out LUMEN-RESTART-NEEDED "press Ctrl+C where ./start.sh runs, then ./start.sh"
OUT_FILE="$T_TMP/case$N/out-bg.txt"
wait_for_output "LUMEN-RESTART-NEEDED  Feature choices changed" 10 || bad "start's watch did not notice the changed block"
ctrl_c
wait_gone "$BG_PID" 30 || bad "start did not stop"
case_end

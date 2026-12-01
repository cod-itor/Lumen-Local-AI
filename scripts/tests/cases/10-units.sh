# Units: the marked block, its lines per choice, the token fix, the settings files, saved state, redaction

case_begin "block: added at the end; other lines, permissions untouched; no temp file left"
new_sandbox tools
cp "$SB/ai-service/.env.example" "$SB/ai-service/.env"
printf 'MY_OWN_SETTING=1\n' >>"$SB/ai-service/.env"
chmod 640 "$SB/ai-service/.env"
cp "$SB/ai-service/.env" "$T_TMP/case$N/before.env"
unit 'block_write "$(printf "AI_PROFILE=full\nFEATURE_VOICE=false")"
ck "block present" block_present
ck "block content" test "$(block_content)" = "$(printf "AI_PROFILE=full\nFEATURE_VOICE=false")"'
expect_rc 0
diff <(awk -v b="$BB" '$0 == b { exit } { print }' "$SB/ai-service/.env") <(cat "$T_TMP/case$N/before.env"; echo) >/dev/null ||
  bad "the lines before the block changed"
[ "$(tail -n 1 "$SB/ai-service/.env")" = "$BE" ] || bad "the block is not the last thing in the file"
[ "$(stat -f %Lp "$SB/ai-service/.env")" = 640 ] || bad "permissions changed"
[ -z "$(ls -A "$SB/ai-service" | grep '^\.lumen-env')" ] || bad "a temp file was left"
case_end

case_begin "block: rewritten in place, never doubled; an empty block keeps its markers"
unit 'block_write "AI_PROFILE=lite"; block_write "AI_PROFILE=lite
FEATURE_WEB_SEARCH=false"; block_write ""
ck "one begin marker" test "$(grep -cxF "$BLOCK_BEGIN" "$ENV_AI")" = 1
ck "one end marker" test "$(grep -cxF "$BLOCK_END" "$ENV_AI")" = 1
ck "empty block" test -z "$(block_content)"
block_write "AI_PROFILE=full"
ck "a blank line before the block" test "$(tail -n 4 "$ENV_AI" | head -n 1)" = ""
ck "no growing pile of blank lines" test -n "$(tail -n 5 "$ENV_AI" | head -n 1)"'
expect_line "$SB/ai-service/.env" MY_OWN_SETTING=1
case_end

case_begin "block lines: an OFF switch for every feature not chosen; Documents stays on while Web search is ticked"
new_sandbox tools
unit 'has() { printf "%s\n" "$L" | grep -qx "$1"; }
lacks() { ! printf "%s\n" "$L" | grep -q "^$1="; }
CHOSEN="chat_builtin documents web"; L=$(block_lines)
ck "recommended: full" has AI_PROFILE=full
ck "recommended: model" has OLLAMA_CHAT_MODEL=llama3.2
ck "recommended: documents on" lacks FEATURE_DOCUMENTS
ck "recommended: web on" lacks FEATURE_WEB_SEARCH
ck "recommended: bg off" has FEATURE_BG_REMOVAL=false
ck "recommended: translation off" has FEATURE_TRANSLATION=false
ck "recommended: voice off" has FEATURE_VOICE=false
ck "recommended: images off" has FEATURE_IMAGES=false
CHOSEN="chat_builtin"; L=$(block_lines)
ck "chat only: documents off" has FEATURE_DOCUMENTS=false
ck "chat only: web off" has FEATURE_WEB_SEARCH=false
CHOSEN="chat_builtin web"; L=$(block_lines)
ck "web without documents: documents switch stays on" lacks FEATURE_DOCUMENTS
ck "web without documents: web on" lacks FEATURE_WEB_SEARCH
CHOSEN="chat_builtin documents"; L=$(block_lines)
ck "documents only: documents on" lacks FEATURE_DOCUMENTS
ck "documents only: web off" has FEATURE_WEB_SEARCH=false
CHOSEN="chat_own"; L=$(block_lines)
ck "own model: lite" has AI_PROFILE=lite
ck "own model: no chat model line" lacks OLLAMA_CHAT_MODEL
ck "own model: images off" has FEATURE_IMAGES=false
CHOSEN="chat_own images"; L=$(block_lines)
ck "own model + images: images on in lite" has FEATURE_IMAGES=true
CHOSEN="chat_builtin images"; L=$(block_lines)
ck "full + images: no images line (follows its folder)" lacks FEATURE_IMAGES
CHOSEN="chat_builtin documents web translation voice_en voice_km bg images"; L=$(block_lines)
ck "everything: only the profile and the model" test "$(printf "%s\n" "$L" | wc -l | tr -d " ")" = 2
CHOSEN="chat_builtin voice_km"; L=$(block_lines)
ck "Khmer voice has no switch" test -z "$(printf "%s\n" "$L" | grep -i khmer)"
CHAT_MODEL=qwen3:1.7b; CHOSEN="chat_builtin"; L=$(block_lines)
ck "smaller model written" has OLLAMA_CHAT_MODEL=qwen3:1.7b'
expect_rc 0
case_end

case_begin "settings files: made from the templates, fresh secrets, mode 600, tokens match"
new_sandbox tools
unit 'make_env_files
ck "ai .env" test -f "$ENV_AI"
ck "backend .env" test -f "$ENV_BACK"
ck "frontend .env.local" test -f "$ENV_FRONT"
ck "tokens match" tokens_match
for f in "$ENV_AI" "$ENV_BACK" "$ENV_FRONT"; do ck "mode 600: $f" test "$(file_mode "$f")" = 600; done
ck "no template secret left" test -z "$(env_template_secrets)"
ck "provider key is 32 bytes" test "$(env_value_props "$ENV_BACK" PROVIDER_KEY_SECRET | openssl base64 -d -A | wc -c | tr -d " ")" = 32
ck "jwt secret long enough" test "$(env_value_props "$ENV_BACK" JWT_SECRET | wc -c)" -ge 33
rm "$ENV_AI"; make_env_files
ck "a remade ai .env takes the backend token" tokens_match'
expect_rc 0
expect_no_out "INTERNAL_TOKEN=" "JWT_SECRET="
case_end

case_begin "token fix: only the AI_SERVICE_TOKEN line changes, mode kept, nothing printed"
new_sandbox installed
sed -i '' 's/^AI_SERVICE_TOKEN=.*/AI_SERVICE_TOKEN=other-token-zzzzzzzzzzzzz/' "$SB/backend/.env"
printf '# my note\nCUSTOM_X=1\n' >>"$SB/backend/.env"
chmod 640 "$SB/backend/.env"
cp "$SB/backend/.env" "$T_TMP/case$N/backend.before"
unit 'tokens_match; ck "differ before" test $? = 1
fix_tokens
ck "match after" tokens_match'
[ "$(diff "$T_TMP/case$N/backend.before" "$SB/backend/.env" | grep -c '^[<>]')" = 2 ] || bad "more than the one line changed"
expect_line "$SB/backend/.env" "CUSTOM_X=1"
[ "$(stat -f %Lp "$SB/backend/.env")" = 640 ] || bad "permissions changed"
expect_no_out test-token-aaaa other-token-zzzz
case_end

case_begin "saved state: one key replaced atomically, odd characters dropped"
new_sandbox tools
unit 'state_put choices a 1; state_put choices b 2; state_put choices a 3
ck "a replaced" test "$(state_get choices a)" = 3
ck "b kept" test "$(state_get choices b)" = 2
ck "one a line" test "$(grep -c "^a=" .lumen/choices)" = 1
state_put choices x "v\$(touch /tmp/x);\`y\`"
ck "odd characters dropped" test "$(state_get choices x)" = "vtouch /tmp/xy"
ck "no temp file" test -z "$(ls -A .lumen | grep tmp)"'
expect_rc 0
case_end

case_begin "redact: secrets in log lines are removed before they are shown"
unit 'L=$(printf "%s\n" "password=hunter2" "url postgresql://learnai:pw123@localhost:5433/learnai" "X-Internal-Token: abc123" \
  "Authorization: Bearer eyJabc.def" "Using generated security password: 9f8e7d" "key AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" | redact)
for s in hunter2 pw123 abc123 eyJabc 9f8e7d AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA; do ck "removed: $s" test -z "$(printf "%s" "$L" | grep -F "$s")"; done
ck "plain line kept" test "$(printf "listening on 8080\n" | redact)" = "listening on 8080"'
expect_rc 0
case_end

case_begin "versions are compared number by number"
unit 'ck "0.33.2 >= 0.11.10" ver_ge 0.33.2 0.11.10
ck "0.9.0 < 0.11.10" eval "! ver_ge 0.9.0 0.11.10"
ck "21.0.5 >= 21" ver_ge 21.0.5 21
ck "v22.11.0 >= 20.9" ver_ge v22.11.0 20.9
ck "20.8.1 < 20.9" eval "! ver_ge 20.8.1 20.9"
ck "26-ea >= 21" ver_ge 26-ea 21'
expect_rc 0
case_end

case_begin "answers from a Khmer keyboard count as numbers and y/n"
unit 'ck "៣ is 3" test "$(normalize_answer "៣")" = 3
ck "យ is y" test "$(normalize_answer "យ")" = y
ck "spaces and case" test "$(normalize_answer "  YES ")" = yes'
expect_rc 0
case_end

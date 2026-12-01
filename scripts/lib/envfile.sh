# Settings files (.env): made from the templates with fresh secrets, checked, and changed only inside one marked
# block that setup owns (plus, after asking, the one AI_SERVICE_TOKEN line when the two tokens differ).
# No value from a settings file is ever printed: values go from file to file inside awk.

ENV_AI="$LUMEN_ROOT/ai-service/.env"
ENV_BACK="$LUMEN_ROOT/backend/.env"
ENV_FRONT="$LUMEN_ROOT/frontend/.env.local"
BLOCK_BEGIN='# >>> Lumen setup: written by ./setup.sh. Change features with ./setup.sh, not here. >>>'
BLOCK_END='# <<< Lumen setup <<<'

random_secret() { # <bytes>: base64 without / + = (safe in URLs and properties files)
  if have openssl; then
    openssl rand -base64 "$1" | tr -d '\n/+='
  else
    head -c "$1" /dev/urandom | base64 | tr -d '\n/+='
  fi
}

random_b64() { # <bytes>: plain base64 (PROVIDER_KEY_SECRET must decode to 32 bytes)
  if have openssl; then
    openssl rand -base64 "$1" | tr -d '\n'
  else
    head -c "$1" /dev/urandom | base64 | tr -d '\n'
  fi
}

# atomic_rewrite <file> <awk program> [awk -v assignments…]: rewrites through a temp file in the same folder,
# keeps the permissions, and replaces the file in one step. Values travel in the environment (LUMEN_V*).
atomic_rewrite() {
  local f=$1 prog=$2 tmp mode
  shift 2
  tmp=$(mktemp "$(dirname "$f")/.lumen-env.XXXXXX") || return 1
  mode=$(file_mode "$f")
  if ! awk "$@" "$prog" "$f" >"$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  [ -n "$mode" ] && chmod "$mode" "$tmp"
  mv "$tmp" "$f"
}

# set_line <file> <KEY>: sets KEY to the value in $LUMEN_V1 (the line keeps its place; added at the end if absent)
set_line() {
  atomic_rewrite "$1" '
    BEGIN { v = ENVIRON["LUMEN_V1"] }
    { sub(/\r$/, "") }
    index($0, k "=") == 1 { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }' -v k="$2"
}

# make_env_file <template> <target>: copies a template without Windows line endings, mode 600
make_env_file() {
  [ -f "$2" ] && return 0
  [ -f "$1" ] || return 1
  (umask 077 && tr -d '\r' <"$1" >"$2") || return 1
  chmod 600 "$2"
}

# make_env_files: creates the missing settings files. The two tokens always match: a new file takes the
# token of the other file when that one exists.
make_env_files() {
  local made=''
  if [ ! -f "$ENV_AI" ]; then
    make_env_file "$LUMEN_ROOT/ai-service/.env.example" "$ENV_AI" || return 1
    if [ -f "$ENV_BACK" ] && LUMEN_V1=$(env_value_props "$ENV_BACK" AI_SERVICE_TOKEN) && [ -n "$LUMEN_V1" ]; then :; else
      LUMEN_V1=$(random_secret 32)
    fi
    export LUMEN_V1
    set_line "$ENV_AI" INTERNAL_TOKEN || return 1
    made="$made ai-service/.env"
  fi
  if [ ! -f "$ENV_BACK" ]; then
    make_env_file "$LUMEN_ROOT/backend/.env.example" "$ENV_BACK" || return 1
    export LUMEN_V1
    LUMEN_V1=$(random_secret 48) && set_line "$ENV_BACK" JWT_SECRET || return 1
    LUMEN_V1=$(env_value "$ENV_AI" INTERNAL_TOKEN) && set_line "$ENV_BACK" AI_SERVICE_TOKEN || return 1
    LUMEN_V1=$(random_b64 32) && set_line "$ENV_BACK" PROVIDER_KEY_SECRET || return 1
    made="$made backend/.env"
  fi
  unset LUMEN_V1
  if [ ! -f "$ENV_FRONT" ]; then
    make_env_file "$LUMEN_ROOT/frontend/.env.example" "$ENV_FRONT" || return 1
    made="$made frontend/.env.local"
  fi
  ENV_MADE=${made# }
  return 0
}

# tokens_match: 0 match, 1 no match, 2 cannot tell (a file or line is missing). Prints nothing.
tokens_match() {
  local a b
  a=$(env_value "$ENV_AI" INTERNAL_TOKEN) || return 2
  b=$(env_value_props "$ENV_BACK" AI_SERVICE_TOKEN) || return 2
  [ -n "$a" ] || return 2
  [ "$a" = "$b" ]
}

# fix_tokens: rewrites exactly the AI_SERVICE_TOKEN line of backend/.env to the AI service's INTERNAL_TOKEN
fix_tokens() {
  LUMEN_V1=$(env_value "$ENV_AI" INTERNAL_TOKEN) || return 1
  [ -n "$LUMEN_V1" ] || return 1
  export LUMEN_V1
  atomic_rewrite "$ENV_BACK" '
    BEGIN { v = ENVIRON["LUMEN_V1"] }
    /^[[:space:]]*AI_SERVICE_TOKEN[[:space:]]*[=:]/ { print "AI_SERVICE_TOKEN=" v; done = 1; next }
    { print }
    END { if (!done) print "AI_SERVICE_TOKEN=" v }'
  local rc=$?
  unset LUMEN_V1
  return $rc
}

# ------------------------------------------------------------------ the marked block in ai-service/.env

block_present() { grep -qF "$BLOCK_BEGIN" "$ENV_AI" 2>/dev/null; }

block_content() { # the lines between the markers
  awk -v b="$BLOCK_BEGIN" -v e="$BLOCK_END" '$0 == b { on = 1; next } $0 == e { on = 0; next } on' "$ENV_AI" 2>/dev/null
}

block_hash() { block_content | cksum | awk '{ print $1 }'; }

# block_write <lines>: replaces the block (or adds it at the end), every other line untouched.
# The block is the last thing in the file, so its values win (the AI service's dotenv keeps the last value).
block_write() {
  [ -f "$ENV_AI" ] || return 1
  LUMEN_V1=$1
  export LUMEN_V1
  atomic_rewrite "$ENV_AI" '
    BEGIN { v = ENVIRON["LUMEN_V1"] }
    $0 == b { skip = 1; next }
    skip && $0 == e { skip = 0; next }
    skip { next }
    { lines[++n] = $0 }
    END {
      while (n > 0 && lines[n] == "") n--          # one blank line before the block, never a growing pile
      for (i = 1; i <= n; i++) print lines[i]
      print ""
      print b
      if (v != "") print v
      print e
    }' -v b="$BLOCK_BEGIN" -v e="$BLOCK_END"
  local rc=$?
  unset LUMEN_V1
  return $rc
}

# ------------------------------------------------------------------ checks (names only, never values)

# env_missing_keys <file> <template>: keys of the template that the file lacks
env_missing_keys() {
  [ -f "$1" ] && [ -f "$2" ] || return 0
  awk -F= 'NR == FNR { sub(/\r$/, ""); if ($1 ~ /^[A-Z_][A-Z0-9_]*$/) have[$1] = 1; next }
           { sub(/\r$/, "") } $1 ~ /^[A-Z_][A-Z0-9_]*$/ && !($1 in have) { printf "%s ", $1 }' "$1" "$2"
}

# env_template_secrets: names of secrets that still have the public template value
env_template_secrets() {
  local out='' k a t
  for k in INTERNAL_TOKEN; do
    a=$(env_value "$ENV_AI" "$k") && t=$(env_value "$LUMEN_ROOT/ai-service/.env.example" "$k") && [ "$a" = "$t" ] && out="$out ai-service/.env:$k"
  done
  for k in JWT_SECRET AI_SERVICE_TOKEN PROVIDER_KEY_SECRET; do
    a=$(env_value_props "$ENV_BACK" "$k") && t=$(env_value_props "$LUMEN_ROOT/backend/.env.example" "$k") && [ "$a" = "$t" ] && out="$out backend/.env:$k"
  done
  printf '%s' "${out# }"
}

# env_bad_values: names of settings whose value has the wrong kind (they stop a service at start)
env_bad_values() {
  awk -F= '
    { sub(/\r$/, ""); v = substr($0, length($1) + 2); sub(/[[:space:]]+#.*$/, "", v); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v) }
    $1 == "AI_PROFILE" && v != "full" && v != "lite" { printf "ai-service/.env:%s ", $1 }
    $1 ~ /^FEATURE_/ && tolower(v) !~ /^(true|false|1|0|yes|no|on|off)$/ { printf "ai-service/.env:%s ", $1 }
    $1 ~ /^(EMBED_DIM|IDLE_UNLOAD_MINUTES|PORT)$/ && v !~ /^[0-9]+$/ { printf "ai-service/.env:%s ", $1 }' "$ENV_AI" 2>/dev/null
  awk -F= '
    { sub(/\r$/, ""); v = substr($0, length($1) + 2); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v) }
    $1 ~ /^(SERVER_PORT|MAX_UPLOAD_MB|USER_STORAGE_QUOTA_MB|JWT_ACCESS_MINUTES|JWT_REFRESH_DAYS|HARNESS_TURN_TTL_MINUTES|HARNESS_MAX_COMPLETION_KB)$/ && v !~ /^[0-9]+$/ { printf "backend/.env:%s ", $1 }' "$ENV_BACK" 2>/dev/null
}

# env_backend_comments: backend/.env lines with " #" after the value (a properties file keeps it in the value)
env_backend_comments() {
  awk -F= '{ sub(/\r$/, "") } $1 ~ /^[A-Z_][A-Z0-9_]*$/ && substr($0, length($1) + 2) ~ /[[:space:]]#/ { printf "%s ", $1 }' "$ENV_BACK" 2>/dev/null
}

env_has_crlf() { # names of settings files with Windows line endings
  local f out=''
  for f in "$ENV_AI" "$ENV_BACK" "$ENV_FRONT"; do
    [ -f "$f" ] && LC_ALL=C grep -q $'\r' "$f" && out="$out ${f#"$LUMEN_ROOT"/}"
  done
  printf '%s' "${out# }"
}

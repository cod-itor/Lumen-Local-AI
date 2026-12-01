# Features the person can choose: names, sizes, presets, the suggestion from the specs, menus, dependency rules.
# The names are exactly the Choice column of the shared rules: the app's texts say "tick <that name>".

FEATURES="chat_builtin chat_own documents web translation voice_en voice_km bg images"
DEFAULT_CHAT_MODEL=llama3.2
CHAT_MODEL=$DEFAULT_CHAT_MODEL   # setup.sh replaces it with the saved choice or the person's pick
EMBED_MODEL=embeddinggemma
TEMP_NEED_MB=6144   # download_models.py TEMP_FREE_GB: original model + temporary converter environment
SPARE_MB=5120       # kept free on every disk after setup

feat_name() {
  case $1 in
    chat_builtin) echo "Chat with the built-in model" ;;
    chat_own) echo "Chat with my own model only" ;;
    documents) echo "Documents" ;;
    web) echo "Web search" ;;
    translation) echo "Khmer translation" ;;
    voice_en) echo "Voice input, English" ;;
    voice_km) echo "Voice input, Khmer" ;;
    bg) echo "Background removal" ;;
    images) echo "Image generation" ;;
  esac
}

# Short names for --features (and the old --images flag).
feat_from_word() {
  case $(printf '%s' "$1" | tr '[:upper:]' '[:lower:]') in
    chat | built-in | builtin | chat-builtin) echo chat_builtin ;;
    own | own-model | chat-own | my-own-model) echo chat_own ;;
    documents | docs) echo documents ;;
    web | web-search | search) echo web ;;
    translation | khmer-translation) echo translation ;;
    voice-en | voice | voice-english) echo voice_en ;;
    voice-km | voice-khmer) echo voice_km ;;
    background | bg | background-removal) echo bg ;;
    images | image | image-generation) echo images ;;
    *) return 1 ;;
  esac
}

# Sizes in MB: download and kept on disk. Measured on the owner's Mac (download_models.py --check, ollama list).
feat_download_mb() {
  case $1 in
    chat_builtin) model_size_mb "$CHAT_MODEL" ;;
    documents) echo 621 ;;
    web) echo 262 ;;
    translation) echo 3000 ;;
    voice_en) echo 464 ;;
    voice_km) echo 3000 ;;
    bg) echo 170 ;;
    images) echo 5600 ;;
    *) echo 0 ;;
  esac
}

feat_kept_mb() {
  case $1 in
    translation) echo 604 ;;
    voice_km) echo 240 ;;
    images) echo 5400 ;;
    *) feat_download_mb "$1" ;;
  esac
}

# Which disk each feature fills: project (models, libraries), home (Ollama models), docker (images).
feat_disk() {
  case $1 in
    chat_builtin | documents) echo home ;;
    web) echo docker ;;
    *) echo project ;;
  esac
}

feat_needs_temp() { case $1 in translation | voice_km) return 0 ;; esac; return 1; }

# Size of an Ollama model: what ollama list says when present, the models.yaml suggestion size, or llama3.2's.
model_size_mb() {
  local m=$1 s
  s=$(ollama_model_size "$m")
  [ -n "$s" ] && { echo "$s"; return; }
  s=$(yaml_suggestions | awk -v t="$m" '$1 == t { print int($2 * 1024); exit }')
  [ -n "$s" ] && { echo "$s"; return; }
  case $m in llama3.2 | llama3.2:latest | llama3.2:3b) echo 2048 ;; *) echo 2048 ;; esac
}

# The Ollama suggestions in rules/models.yaml as "<tag> <sizeGb> <label>" lines.
yaml_suggestions() {
  awk '
    /^ollamaSuggestions:/ { on = 1; next }
    on && /^[^ #-]/ { on = 0 }
    on && /tag:/ {
      t = $0; sub(/.*tag:[[:space:]]*"/, "", t); sub(/".*/, "", t)
      s = $0; sub(/.*sizeGb:[[:space:]]*/, "", s); sub(/[^0-9.].*/, "", s)
      l = $0; sub(/.*label:[[:space:]]*"/, "", l); sub(/".*/, "", l)
      print t, s, l
    }' "$LUMEN_ROOT/rules/models.yaml" 2>/dev/null
}

# Smaller models for small computers: the models.yaml suggestions under 2.0 GB, largest first.
small_models() { yaml_suggestions | awk '$2 + 0 < 2.0' | sort -k2 -rn; }

# ------------------------------------------------------------------ state of each feature right now

ollama_has() { # <model>: in the person's Ollama (exact, or with :latest)
  local m=$1
  case $m in *:*) ;; *) m="$m:latest" ;; esac
  printf '%s\n' "${S_OLLAMA_LIST:-}" | awk -v m="$m" '$1 == m { f = 1 } END { exit !f }'
}

ollama_model_size() {
  local m=$1
  case $m in *:*) ;; *) m="$m:latest" ;; esac
  printf '%s\n' "${S_OLLAMA_LIST:-}" | awk -v m="$m" '$1 == m { print $2; exit }'
}

feat_state() { # installed | missing | incomplete | unknown
  case $1 in
    chat_builtin) if [ -z "${S_OLLAMA_LIST+x}" ]; then echo unknown; elif ollama_has "$CHAT_MODEL"; then echo installed; else echo missing; fi ;;
    chat_own) echo none ;;
    documents) if [ -z "${S_OLLAMA_LIST+x}" ]; then echo unknown; elif ollama_has "$EMBED_MODEL"; then echo installed; else echo missing; fi ;;
    web) if [ "${S_IMG_SEARCH:-unknown}" = present ]; then echo installed; elif [ "${S_IMG_SEARCH:-unknown}" = unknown ]; then echo unknown; else echo missing; fi ;;
    translation) echo "${S_PIECE_translation:-unknown}" ;;
    voice_en) echo "${S_PIECE_voice_en:-unknown}" ;;
    voice_km) echo "${S_PIECE_voice_km:-unknown}" ;;
    bg) echo "${S_PIECE_background:-unknown}" ;;
    images) if [ "${S_PIECE_images:-unknown}" = installed ] && [ "${S_VENV_IMAGES:-no}" != yes ]; then echo incomplete; else echo "${S_PIECE_images:-unknown}"; fi ;;
  esac
}

# Can this computer run the feature? Prints a warning (or "no: <why>") and returns 1 when it cannot at all.
feat_fit() {
  local mem
  mem=$(mem_mb)
  case $1 in
    images)
      if [ "$S_PLATFORM" != mac-arm ]; then echo "no: needs an Apple Silicon Mac"; return 1; fi
      [ "$mem" -lt 13000 ] && { echo "! needs 16 GB memory; very slow or freezes here"; return 0; }
      [ "$mem" -lt 24000 ] && { echo "! 16 GB: slow, close other apps"; return 0; }
      ;;
    chat_builtin)
      [ "$mem" -lt 7000 ] && { echo "! too little memory; choose my own model"; return 0; }
      [ "$mem" -lt 13000 ] && [ "$CHAT_MODEL" = "$DEFAULT_CHAT_MODEL" ] && { echo "! 8 GB: pick a smaller model"; return 0; }
      ;;
    voice_en | voice_km)
      [ "$(cpu_cores)" -le 4 ] && { echo "! few processor cores: voice is slow"; return 0; }
      ;;
    translation | voice_km)
      [ "$mem" -lt 7000 ] && { echo "! little memory"; return 0; }
      ;;
  esac
  return 0
}

# ------------------------------------------------------------------ presets and the suggestion

# preset_features <normal|recommended|everything>: sets CHOSEN (space list) and CHOSEN_NOTES (lines)
preset_features() {
  local mem small
  mem=$(mem_mb)
  CHOSEN='' CHOSEN_NOTES=''
  small=$(small_models | awk 'NR == 1 { print $1 }')
  if [ "$mem" -lt 7000 ]; then
    CHOSEN=chat_own
  else
    CHOSEN=chat_builtin
    if [ "$mem" -lt 13000 ] && [ "$CHAT_MODEL" = "$DEFAULT_CHAT_MODEL" ] && [ -n "$small" ] && [ -z "${CHAT_MODEL_SET_BY_PERSON:-}" ]; then
      CHAT_MODEL=$small
      note "Chat model: $small (smaller model for computers with 8 GB)."
    fi
  fi
  case $1 in
    normal) ;;
    recommended)
      if [ "$mem" -lt 7000 ]; then
        CHOSEN="$CHOSEN documents"
      elif [ "$mem" -lt 24000 ]; then
        CHOSEN="$CHOSEN documents web"
      else
        CHOSEN="$CHOSEN documents web translation voice_en voice_km bg"
        [ "$S_PLATFORM" = mac-arm ] && CHOSEN="$CHOSEN images"
      fi
      [ "$mem" -ge 13000 ] && [ "$mem" -lt 24000 ] && [ "$S_PLATFORM" = mac-arm ] &&
        note "Image generation is left out of the suggestion: with $((mem / 1024)) GB it is slow and needs other apps closed."
      ;;
    everything)
      CHOSEN="$CHOSEN documents web translation voice_en voice_km bg"
      if [ "$S_PLATFORM" = mac-arm ] && [ "$mem" -ge 13000 ]; then
        CHOSEN="$CHOSEN images"
      elif [ "$S_PLATFORM" = mac-arm ]; then
        note "Image generation is left out: it needs 16 GB of memory."
      else
        note "Image generation is left out: it needs an Apple Silicon Mac."
      fi
      ;;
  esac
  fit_to_disk
}

note() { CHOSEN_NOTES="${CHOSEN_NOTES}$1
"; }

chosen_has() { case " $CHOSEN " in *" $1 "*) return 0 ;; esac; return 1; }
chosen_add() { chosen_has "$1" || CHOSEN="$CHOSEN $1"; }
chosen_del() { CHOSEN=$(printf ' %s ' "$CHOSEN" | sed "s/ $1 / /g; s/^ *//; s/ *$//"); }

# Dependency rules, said to the person: Web search uses Documents' model; Khmer voice needs English voice;
# exactly one of the two chat choices.
apply_dependencies() {
  if chosen_has web && ! chosen_has documents; then
    chosen_add documents
    note "Documents was ticked too: Web search uses the same model to read pages."
  fi
  if chosen_has voice_km && ! chosen_has voice_en; then
    chosen_add voice_en
    note "Voice input, English was ticked too: Voice input, Khmer needs it."
  fi
  if chosen_has voice_km && ! chosen_has translation; then
    note "Tip: Khmer translation goes well with Voice input, Khmer (answers in Khmer)."
  fi
  if ! chosen_has chat_builtin && ! chosen_has chat_own; then
    chosen_add chat_own
  fi
  if chosen_has images && [ "$S_PLATFORM" != mac-arm ]; then
    chosen_del images
    note "Image generation was removed: it needs an Apple Silicon Mac."
  fi
}

# ------------------------------------------------------------------ sizes of a plan

# plan_sizes: sets PLAN_AI_DL, PLAN_AI_KEPT, PLAN_PROG_DL, PLAN_PROG_KEPT, PLAN_TEMP (MB) for CHOSEN
plan_sizes() {
  local f st
  PLAN_AI_DL=0 PLAN_AI_KEPT=0 PLAN_TEMP=0
  for f in $CHOSEN; do
    st=$(feat_state "$f")
    [ "$st" = installed ] && continue
    PLAN_AI_DL=$((PLAN_AI_DL + $(feat_download_mb "$f")))
    PLAN_AI_KEPT=$((PLAN_AI_KEPT + $(feat_kept_mb "$f")))
    feat_needs_temp "$f" && PLAN_TEMP=$TEMP_NEED_MB
  done
  # The embedding model is counted once, under Documents (Web search forces Documents).
  PLAN_PROG_DL=0 PLAN_PROG_KEPT=0
  [ "${S_VENV:-missing}" = ok ] || { PLAN_PROG_DL=$((PLAN_PROG_DL + 350)); PLAN_PROG_KEPT=$((PLAN_PROG_KEPT + 700)); }
  [ "${S_NODE_MODULES:-missing}" = ok ] || { PLAN_PROG_DL=$((PLAN_PROG_DL + 300)); PLAN_PROG_KEPT=$((PLAN_PROG_KEPT + 600)); }
  [ "${S_FRONT_BUILD:-missing}" = current ] || PLAN_PROG_KEPT=$((PLAN_PROG_KEPT + 500))
  [ "${S_JAR:-missing}" = current ] || { PLAN_PROG_DL=$((PLAN_PROG_DL + 200)); PLAN_PROG_KEPT=$((PLAN_PROG_KEPT + 350)); }
  [ "${S_IMG_DB:-unknown}" = present ] || { PLAN_PROG_DL=$((PLAN_PROG_DL + 160)); PLAN_PROG_KEPT=$((PLAN_PROG_KEPT + 460)); }
  if chosen_has images && [ "${S_VENV_IMAGES:-no}" != yes ]; then :; fi # image libraries are inside Image generation's 5.6 GB
}

# fits_on_disk: true when the plan fits every disk with SPARE_MB left (one-disk computers add everything up)
fits_on_disk() {
  plan_sizes
  local proj home tmp need_proj need_home need_tmp f
  proj=$(disk_device "$LUMEN_ROOT") home=$(disk_device "$HOME") tmp=$(disk_device "$(temp_dir)")
  need_proj=$((PLAN_PROG_KEPT + SPARE_MB)) need_home=0 need_tmp=$PLAN_TEMP
  for f in $CHOSEN; do
    [ "$(feat_state "$f")" = installed ] && continue
    case $(feat_disk "$f") in
      home) need_home=$((need_home + $(feat_kept_mb "$f"))) ;;
      docker) need_home=$((need_home + $(feat_kept_mb "$f"))) ;;   # Docker Desktop's disk lives in the home folder
      *) need_proj=$((need_proj + $(feat_kept_mb "$f"))) ;;
    esac
  done
  [ "$home" = "$proj" ] && { need_proj=$((need_proj + need_home)); need_home=0; }
  [ "$tmp" = "$proj" ] && { need_proj=$((need_proj + need_tmp)); need_tmp=0; }
  NEED_MB=$need_proj FREE_MB=$(disk_free_mb "$LUMEN_ROOT")
  [ "$need_proj" -le "$FREE_MB" ] || return 1
  [ "$need_home" -eq 0 ] || [ "$need_home" -le "$(disk_free_mb "$HOME")" ] || return 1
  [ "$need_tmp" -eq 0 ] || [ "$need_tmp" -le "$(disk_free_mb "$(temp_dir)")" ] || return 1
  return 0
}

# fit_to_disk: drops the biggest optional feature until the plan fits, and says which and why.
fit_to_disk() {
  apply_dependencies
  local f
  for f in images voice_km translation voice_en bg web documents; do
    fits_on_disk && return 0
    if chosen_has "$f" && [ "$(feat_state "$f")" != installed ]; then
      chosen_del "$f"
      [ "$f" = documents ] && chosen_del web
      note "$(feat_name "$f") was left out: not enough free disk (needs $(mb_to_gb "$(feat_kept_mb "$f")") GB$(feat_needs_temp "$f" && echo ", plus 6 GB while it is prepared"))."
    fi
  done
  fits_on_disk && return 0
  if chosen_has chat_builtin && [ "$(feat_state chat_builtin)" != installed ]; then
    chosen_del chat_builtin
    chosen_add chat_own
    note "Chat with the built-in model was left out: not enough free disk. Add your own model in the app."
  fi
  fits_on_disk
}

# ------------------------------------------------------------------ menus

# Prints one checklist row: <number> <feature> <cursor 0|1>
checklist_row() {
  local n=$1 f=$2 cur=$3 box st fit extra dl kept
  if [ "$f" = chat_builtin ] || [ "$f" = chat_own ]; then
    chosen_has "$f" && box='(•)' || box='( )'
    [ "$LUMEN_UTF8" = 1 ] || { chosen_has "$f" && box='(*)'; }
  else
    chosen_has "$f" && box='[x]' || box='[ ]'
  fi
  st=$(feat_state "$f")
  [ "$st" = none ] && st=''
  [ "$st" = installed ] && dl='–' || dl="$(mb_to_gb "$(feat_download_mb "$f")") GB"
  kept="$(mb_to_gb "$(feat_kept_mb "$f")") GB"
  extra=''
  case $f in
    chat_builtin) extra="model: $CHAT_MODEL  [c] change" ;;
    chat_own) dl='–' kept='–' extra="add a model in Settings > Models" ;;
    web) extra="uses Documents' model" ;;
    translation) extra="needs 6 GB free while it is prepared" ;;
    voice_km) extra="ticks Voice input, English" ;;
  esac
  fit=$(feat_fit "$f")
  [ -n "$fit" ] && extra="$fit"
  if [ "$cur" = 1 ]; then
    printf "${CLR}"'%s%s%2d %s %-34s %8s %8s   %-10s %s%s\n' "$C_B" "$M_SEL" "$n" "$box" "$(feat_name "$f")" "$dl" "$kept" "$st" "$extra" "$C_0"
  else
    printf "${CLR}"' %2d %s %-34s %8s %8s   %-10s %s\n' "$n" "$box" "$(feat_name "$f")" "$dl" "$kept" "$st" "$extra"
  fi
}

checklist_render() { # <cursor or 0>
  local n=1 f
  printf "${CLR}"'                                             download     kept   now\n'
  for f in $FEATURES; do
    checklist_row "$n" "$f" "$([ "$n" = "$1" ] && echo 1 || echo 0)"
    n=$((n + 1))
  done
  plan_sizes
  printf "${CLR}"'\n'
  printf "${CLR}"'    %-37s %8s %8s\n' "Programs and builds (always)" "$(mb_to_gb "$PLAN_PROG_DL") GB" "$(mb_to_gb "$PLAN_PROG_KEPT") GB"
  printf "${CLR}"'    %-37s %8s %8s   of %s GB free (%s GB kept spare)\n' "Total" "$(mb_to_gb $((PLAN_AI_DL + PLAN_PROG_DL))) GB" \
    "$(mb_to_gb $((PLAN_AI_KEPT + PLAN_PROG_KEPT))) GB" "$(mb_to_gb "$(disk_free_mb "$LUMEN_ROOT")")" "$((SPARE_MB / 1024))"
}

checklist_toggle() { # <number>
  local n=1 f
  for f in $FEATURES; do
    if [ "$n" = "$1" ]; then
      case $f in
        chat_builtin | chat_own) chosen_del chat_builtin; chosen_del chat_own; chosen_add "$f" ;;
        images)
          if [ "$S_PLATFORM" != mac-arm ]; then
            say "  Image generation needs an Apple Silicon Mac; it cannot be ticked on this computer."
          elif chosen_has images; then chosen_del images; else chosen_add images; fi ;;
        *) if chosen_has "$f"; then chosen_del "$f"; else chosen_add "$f"; fi ;;
      esac
      return 0
    fi
    n=$((n + 1))
  done
}

# checklist: the "Let me choose" screen. Returns 1 on quit.
checklist() {
  local nf=9 cur=1 key rest nums
  CLR=''
  if [ -z "${LUMEN_ANSWERS+x}" ] && [ -t 0 ] && [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && [ "${LUMEN_SIMPLE_MENU:-0}" != 1 ]; then
    CLR='\r\033[K'
    say "Tick what you want.  ↑/↓ move · Space tick · c change the chat model · Enter done · q quit"
    while :; do
      checklist_render "$cur"
      IFS= read -rsn1 -t "$LUMEN_ASK_SECONDS" key || return 1
      case $key in
        $'\033') read -rsn2 -t 1 rest
          case $rest in '[A') [ "$cur" -gt 1 ] && cur=$((cur - 1)) ;; '[B') [ "$cur" -lt "$nf" ] && cur=$((cur + 1)) ;; esac ;;
        ' ') checklist_toggle "$cur" ;;
        [1-9]) checklist_toggle "$key" ;;
        c | C) printf '\n'; CLR=''; choose_chat_model; CLR='\r\033[K'
          checklist_render "$cur"; continue ;;
        '') apply_dependencies; return 0 ;;
        q | Q) return 1 ;;
      esac
      printf '\033[%dA' $((nf + 4))
    done
  fi
  while :; do
    say "Tick what you want: type numbers to tick or untick (for example: 3 5), c to change the chat model,"
    say "Enter when done, q to quit."
    checklist_render 0
    ask "> " || return 1
    case $REPLY in
      '') apply_dependencies; return 0 ;;
      q) return 1 ;;
      c) choose_chat_model ;;
      *)
        nums=$(printf '%s' "$REPLY" | tr ',' ' ')
        for key in $nums; do
          case $key in [1-9]) checklist_toggle "$key" ;; *) say "  Not a number from 1 to 9: $key" ;; esac
        done ;;
    esac
  done
}

# choose_chat_model: sets CHAT_MODEL or switches to "my own model only"
choose_chat_model() {
  local items=() models=() m size label line def=1 i
  if [ "$(mem_mb)" -ge 13000 ]; then
    items+=("Download $DEFAULT_CHAT_MODEL ($(mb_to_gb "$(model_size_mb "$DEFAULT_CHAT_MODEL")") GB)   recommended")
  else
    items+=("Download $DEFAULT_CHAT_MODEL ($(mb_to_gb "$(model_size_mb "$DEFAULT_CHAT_MODEL")") GB)   heavy for this computer's memory")
  fi
  models+=("$DEFAULT_CHAT_MODEL")
  # Models already in the person's Ollama (no cloud models, no embedding or safety models)
  while read -r m size; do
    [ -z "$m" ] && continue
    case $m in *-cloud | *:cloud | *embed* | *guard* | "$DEFAULT_CHAT_MODEL:latest" | "$EMBED_MODEL"*) continue ;; esac
    items+=("Use a model you already have: $m ($(mb_to_gb "$size") GB)   not tested with Lumen; run the Model Test")
    models+=("$m")
  done <<EOF
${S_OLLAMA_LIST:-}
EOF
  while read -r m size label; do
    [ -z "$m" ] && continue
    ollama_has "$m" && continue
    items+=("Smaller model for small computers: $m ($size GB)   weaker at plans and quizzes")
    models+=("$m")
  done <<EOF
$(small_models)
EOF
  items+=("No built-in model: I will add my own model in the app")
  models+=(@own)
  for i in "${!models[@]}"; do [ "${models[$i]}" = "$CHAT_MODEL" ] && def=$((i + 1)); done
  chosen_has chat_own && def=${#models[@]}
  menu_pick "Which built-in chat model?" "$def" "${items[@]}" || return 1
  m=${models[$((PICK - 1))]}
  if [ "$m" = @own ]; then
    chosen_del chat_builtin
    chosen_add chat_own
  else
    CHAT_MODEL=$m
    CHAT_MODEL_SET_BY_PERSON=1
    chosen_del chat_own
    chosen_add chat_builtin
  fi
}

# The marked block for ai-service/.env from the choices (OFF switches for everything not chosen).
# Voice input, Khmer has no switch: it follows its model folder.
block_lines() {
  if chosen_has chat_builtin; then
    echo "AI_PROFILE=full"
    echo "OLLAMA_CHAT_MODEL=$CHAT_MODEL"
  else
    echo "AI_PROFILE=lite"
  fi
  # Documents' switch stays on while Web search is ticked: both use the embedding model
  chosen_has documents || chosen_has web || echo "FEATURE_DOCUMENTS=false"
  chosen_has web || echo "FEATURE_WEB_SEARCH=false"
  chosen_has bg || echo "FEATURE_BG_REMOVAL=false"
  chosen_has translation || echo "FEATURE_TRANSLATION=false"
  chosen_has voice_en || echo "FEATURE_VOICE=false"
  if chosen_has images; then
    chosen_has chat_builtin || echo "FEATURE_IMAGES=true"
  else
    echo "FEATURE_IMAGES=false"
  fi
}

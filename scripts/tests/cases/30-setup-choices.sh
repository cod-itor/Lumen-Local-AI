# setup.sh: what is suggested per computer, the presets, --features, low disk (dry runs: nothing is downloaded)

plan() { # <environment> <setup args…>: a dry run of setup with --yes; OUT has the plan and the block it would write
  local env=$1
  shift
  E=$env lumen setup --yes --no-start --dry-run "$@"
  BLOCK=$(printf '%s\n' "$OUT" | awk '/write the feature block/ { on = 1; next } on && /^      / { sub(/^      /, ""); print; next } on { exit }')
}
block_has() { local l; for l in "$@"; do printf '%s\n' "$BLOCK" | grep -qx -- "$l" || bad "block lacks: $l"; done; return 0; }
block_lacks() { local k; for k in "$@"; do printf '%s\n' "$BLOCK" | grep -q -- "^$k=" && bad "block has: $(printf '%s\n' "$BLOCK" | grep -- "^$k=")"; done; return 0; }

case_begin "16 GB: Chat, Documents, Web search; image generation left out and said why"
new_sandbox tools
plan ""
expect_rc 0
expect_out "Chat with the built-in model (llama3.2)" "Documents: download" "Web search: download" \
  "Image generation is left out of the suggestion: with 16 GB" "[dry run] ollama pull llama3.2" "[dry run] ollama pull embeddinggemma"
block_has AI_PROFILE=full OLLAMA_CHAT_MODEL=llama3.2 FEATURE_BG_REMOVAL=false FEATURE_TRANSLATION=false FEATURE_VOICE=false FEATURE_IMAGES=false
block_lacks FEATURE_DOCUMENTS FEATURE_WEB_SEARCH
expect_no_file "$SB/ai-service/.env"
expect_no_file "$SB/.lumen/choices"
expect_no_call '^ollama pull|^uv sync --frozen$|^npm ci'
case_end

case_begin "8 GB: the smaller model from models.yaml (qwen3:1.7b), and the memory warning"
new_sandbox tools
plan "LUMEN_FAKE_MEM_MB=8192"
expect_rc 0
expect_out LUMEN-MEM-8GB "Chat model: qwen3:1.7b (smaller model for computers with 8 GB)." "[dry run] ollama pull qwen3:1.7b"
block_has OLLAMA_CHAT_MODEL=qwen3:1.7b
expect_no_out "ollama pull llama3.2"
case_end

case_begin "6 GB: my own model only, with Documents; no chat model download"
new_sandbox tools
plan "LUMEN_FAKE_MEM_MB=6144"
expect_rc 0
expect_out LUMEN-MEM-SMALL "Chat with my own model only" "[dry run] ollama pull embeddinggemma"
expect_no_out "ollama pull llama3.2" "ollama pull qwen"
block_has AI_PROFILE=lite FEATURE_WEB_SEARCH=false FEATURE_IMAGES=false
block_lacks OLLAMA_CHAT_MODEL FEATURE_DOCUMENTS
case_end

case_begin "32 GB: everything, image generation included; image libraries installed"
new_sandbox tools
plan "LUMEN_FAKE_MEM_MB=32768"
expect_rc 0
expect_out "Image generation: download" "uv sync --frozen --group images" "download_models.py --images" \
  "download_models.py --voice-km" "download_models.py --translation" "download_models.py --background" "download_models.py --voice-en" \
  "6 GB more is needed for a short time"
block_has AI_PROFILE=full OLLAMA_CHAT_MODEL=llama3.2
block_lacks FEATURE_IMAGES FEATURE_DOCUMENTS FEATURE_WEB_SEARCH FEATURE_VOICE FEATURE_TRANSLATION FEATURE_BG_REMOVAL
case_end

case_begin "--preset normal: chat only, every other feature switched off"
new_sandbox tools
plan "" --preset normal
expect_rc 0
block_has FEATURE_DOCUMENTS=false FEATURE_WEB_SEARCH=false FEATURE_BG_REMOVAL=false FEATURE_TRANSLATION=false FEATURE_VOICE=false FEATURE_IMAGES=false
expect_no_out "ollama pull embeddinggemma"
case_end

case_begin "--preset everything on Linux: image generation left out (needs an Apple Silicon Mac)"
new_sandbox tools
plan "LUMEN_FAKE_OS=Linux LUMEN_FAKE_ARCH=x86_64 LUMEN_FAKE_GLIBC=2.39" --preset everything
expect_rc 0
expect_out LUMEN-LINUX-UNTESTED "Image generation is left out: it needs an Apple Silicon Mac."
expect_no_out "download_models.py --images" "--group images"
block_has FEATURE_IMAGES=false
case_end

case_begin "--features: own model with images writes lite + images on; web ticks documents; Khmer voice ticks English"
new_sandbox tools
plan "" --features own,images
expect_rc 0
block_has AI_PROFILE=lite FEATURE_IMAGES=true FEATURE_DOCUMENTS=false FEATURE_WEB_SEARCH=false
plan "" --features chat,web
expect_out "Documents was ticked too: Web search uses the same model"
block_lacks FEATURE_DOCUMENTS FEATURE_WEB_SEARCH
plan "" --features chat,voice-km
expect_out "Voice input, English was ticked too: Voice input, Khmer needs it." "Tip: Khmer translation goes well"
block_lacks FEATURE_VOICE
case_end

case_begin "--features and --preset with an unknown word: refused, nothing changed"
new_sandbox tools
plan "" --features chat,telepathy
expect_rc 1
expect_out "Unknown feature in --features: telepathy"
plan "" --preset huge
expect_rc 1
expect_out "Unknown --preset: huge"
expect_no_file "$SB/ai-service/.env"
case_end

case_begin "low disk: the biggest features are left out until the plan fits, and each is named"
new_sandbox tools
plan "LUMEN_FAKE_MEM_MB=32768 LUMEN_FAKE_DISK_MB=12000" --preset everything
expect_rc 0
expect_out "Image generation was left out: not enough free disk" "Khmer translation was left out: not enough free disk"
expect_no_out "download_models.py --images" "download_models.py --translation"
block_has FEATURE_IMAGES=false FEATURE_TRANSLATION=false
case_end

case_begin "disk almost full: setup stops before anything is downloaded"
new_sandbox tools
E="LUMEN_FAKE_DISK_MB=1500" lumen setup --yes --no-start
expect_rc 1
expect_out LUMEN-DISK-FULL "nothing was changed"
expect_no_file "$SB/ai-service/.env"
case_end

case_begin "the menu: Recommended is first and the default; sizes split into AI files and programs"
new_sandbox tools
E="LUMEN_ANSWERS=enter,enter,n" lumen setup --no-start --dry-run
expect_out "How do you want to use Lumen?" "1  Recommended for this computer: Chat with the built-in model, Documents, Web search" \
  "GB of AI files +" "GB of programs" "Which built-in chat model?" "Start? [Y/n] n" "Nothing was changed."
expect_rc 1
expect_no_file "$SB/.lumen/choices"
case_end

case_begin "the menu: picking a smaller model in the chat-model question"
new_sandbox tools
E="LUMEN_ANSWERS=1,2,y" lumen setup --no-start --dry-run
expect_rc 0
expect_out "Smaller model for small computers: qwen3:1.7b" "[dry run] ollama pull qwen3:1.7b"
case_end

case_begin "the checklist: tick and untick by number"
new_sandbox tools
# 4 = Let me choose; untick 3 (Documents), then 4 (Web search), then Enter, then Start
E="LUMEN_ANSWERS=4,3,4,enter,y" lumen setup --no-start --dry-run
expect_rc 0
expect_out "Tick what you want" "download     kept   now"
expect_no_out "ollama pull embeddinggemma"
BLOCK=$(printf '%s\n' "$OUT" | awk '/write the feature block/ { on = 1; next } on && /^      / { sub(/^      /, ""); print; next } on { exit }')
block_has FEATURE_DOCUMENTS=false FEATURE_WEB_SEARCH=false
case_end

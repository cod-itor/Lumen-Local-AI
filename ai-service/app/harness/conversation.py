"""Questions about the chat itself (CONVERSATION intent, rules/harness.yaml → router.conversation):
"what was my first question", "what is my name", "do you remember what we talked about". Answered from this chat's
own messages, never from the web. The backend sends up to 40 earlier messages; the turns normally sent to the model
are the newest ones, so older messages that the question reaches for are added as one block. Pure code."""

from __future__ import annotations

from typing import Any

from app.harness.history import clean_assistant
from app.harness.sentences import content_words
from app.rules.models import Rules


def recall(history: list[dict[str, Any]], question: str, sent: int, r: Rules) -> list[str]:
    """Older messages of this chat (not among the `sent` newest ones) that the question reaches for: the first user
    message for "first", a message where the user said who they are, then messages sharing content words with the
    question. At most `recallMax`, each cut to `recallChars`, in chat order."""
    cfg = (r.harness.get("router") or {}).get("conversation") or {}
    msgs = [m for m in history if str(m.get("role") or "").lower() in ("user", "assistant")]
    older = list(enumerate(msgs[: max(0, len(msgs) - sent)]))
    if not older:
        return []
    limit = int(cfg.get("recallMax") or 3)
    picked: list[int] = []

    def add(i: int) -> None:
        if i not in picked and len(picked) < limit:
            picked.append(i)

    users = [(i, m) for i, m in older if str(m.get("role")).lower() == "user"]
    if users and any(p.search(question) for p in r.patterns.get("router.conversation.firstPatterns", [])):
        add(users[0][0])
    for i, m in users:
        if any(p.search(str(m.get("content") or "")) for p in r.patterns.get("router.conversation.recallPatterns", [])):
            add(i)
    want = content_words(question)
    need = int(cfg.get("minSharedWords") or 1)
    if want:
        scored = []
        for i, m in older:
            shared = len(want & content_words(str(m.get("content") or "")))
            if shared >= need:
                scored.append((-shared, i))
        for _, i in sorted(scored):
            add(i)
    chars = int(cfg.get("recallChars") or 600)
    # The backend sends at most `historyWindow` messages: only a shorter chat shows its real first message.
    whole_chat = len(msgs) < int(cfg.get("historyWindow") or 40)
    out = []
    for i in sorted(picked):
        m = msgs[i]
        role = str(m.get("role")).lower()
        text = str(m.get("content") or "")
        text = clean_assistant(text) if role == "assistant" else text.strip()
        if len(text) > chars:
            text = text[: chars - 1].rstrip() + "…"
        who = "User" if role == "user" else "Assistant"
        if whole_chat and users and i == users[0][0]:
            continue  # named by firsts()
        out.append(f"- {who}: {text}")
    return out


def firsts(history: list[dict[str, Any]], question: str, r: Rules) -> list[str]:
    """ "What was my first question": the chat's first message and its first question, named even when they are
    among the messages sent (a small model otherwise takes the newest question, or a greeting). Only for a chat the
    backend sent whole."""
    cfg = (r.harness.get("router") or {}).get("conversation") or {}
    if not any(p.search(question) for p in r.patterns.get("router.conversation.firstPatterns", [])):
        return []
    msgs = [m for m in history if str(m.get("role") or "").lower() in ("user", "assistant")]
    if len(msgs) >= int(cfg.get("historyWindow") or 40):
        return []
    users = [str(m.get("content") or "").strip() for m in msgs if str(m.get("role")).lower() == "user"]
    users = [u for u in users if u]
    if not users:
        return []
    asks = r.patterns.get("router.conversation.questionPatterns", [])
    q = next((u for u in users if any(p.search(u) for p in asks)), None)
    chars = int(cfg.get("recallChars") or 600)
    out = [f"- The first message of this chat (user): {users[0][:chars]}"]
    if q and q != users[0]:
        out.append(f"- The first question of this chat (user): {q[:chars]}")
    return out


def block(lines: list[str]) -> str | None:
    if not lines:
        return None
    return "EARLIER MESSAGES OF THIS CHAT:\n" + "\n".join(lines)

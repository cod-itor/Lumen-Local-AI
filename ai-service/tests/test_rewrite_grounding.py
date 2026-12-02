""" "Make it shorter" of a grounded answer came out UNGROUNDED (live 2026-12-02, 0.333): the model dropped [1] from most
kept sentences, and the reused web source was one stored chunk while the first answer was grounded against the page's
chunks joined. Now each kept sentence gets its earlier [n] back (rewrite_check.carry_citations) and a reused source
gets back the chunks of its page the earlier answer drew on (previous_answer.evidence with `earlier`)."""

from __future__ import annotations

from app.harness import previous_answer as P
from app.harness import rewrite_check

EARLIER = (
    "Spring Boot is an open-source Java framework for standalone, production-grade applications [1].\n\n"
    "## How it works\n\n"
    "- Spring Boot automatically configures the application based on the dependencies it detects [1].\n"
    "- It eliminates the manual configuration of the DispatcherServlet [1].\n"
    "- Optional Procedural Macros simplify development [4]."
)
SHORT = (
    "Spring Boot is an open-source Java framework for production-grade applications [1].\n\n"
    "- Automatically configures the application based on the dependencies it detects.\n"
    "- Eliminates manual configuration of the DispatcherServlet.\n"
    "- It is popular."
)


def test_kept_sentences_get_their_citations_back(rules):
    _, info = rewrite_check.plan("make it shorter", EARLIER, rules)
    out = rewrite_check.carry_citations(SHORT, info, rules)
    assert "detects [1]." in out and "DispatcherServlet [1]." in out
    assert "- It is popular." in out  # nothing in the earlier answer said it: no citation invented
    assert rewrite_check.carry_citations(out, info, rules) == out  # idempotent


async def test_a_reused_web_source_gets_its_page_back(rules, monkeypatch):
    stored = {"c1": ("Spring Boot is an open-source Java framework.", None, "EN", False)}
    page = ["Spring Boot automatically configures the application based on the dependencies it detects.",
            "Cookies and privacy policy of this website.",
            "The DispatcherServlet needs no manual configuration in Spring Boot."]  # fmt: skip

    async def ct(ids, uid):
        return stored

    async def pc(ids, uid):
        return {"c1": page}

    monkeypatch.setattr(P, "chunk_texts", ct)
    monkeypatch.setattr(P, "page_chunks", pc)
    src = [{"n": 1, "kind": "WEB", "title": "Spring Boot", "url": "https://x.example/a", "chunkId": "c1",
            "snippet": "Spring Boot is"}]  # fmt: skip
    _, alone = await P.evidence(src, "u", False, None, rules)
    assert alone[0]["text"] == stored["c1"][0]
    _, full = await P.evidence(src, "u", False, None, rules, earlier=EARLIER)
    text = full[0]["text"]
    assert "dependencies it detects" in text and "DispatcherServlet" in text and "Cookies" not in text


async def test_the_live_rewrite_grounds(rules, monkeypatch):
    from app.harness import finalize as F
    from app.rag import retrieval

    async def no_emb(ids):
        return {}

    monkeypatch.setattr(retrieval, "chunk_embeddings", no_emb)
    _, info = rewrite_check.plan("make it shorter", EARLIER, rules)
    sources = [{"n": 1, "kind": "WEB", "title": "Spring Boot", "url": "https://x.example/a", "chunkId": None,
                "text": "Spring Boot is an open-source Java framework for standalone, production-grade applications. "
                        "Spring Boot automatically configures the application based on the dependencies it detects. "
                        "It eliminates the manual configuration of the DispatcherServlet."}]  # fmt: skip
    req = {
        "task": "MESSAGE",
        "attempt": 2,
        "maxAttempts": 3,
        "user": {"guardProfile": "STANDARD"},
        "context": {
            "pipeline": "WEB",
            "answerLanguage": "English",
            "outputLanguage": "EN",
            "sources": sources,
            "rewrite": info,
        },  # fmt: skip
        "output": {"content": SHORT.replace("\n- It is popular.", ""), "finishReason": "STOP"},
    }
    res = await F.finalize(req)
    assert res["status"] == "COMPLETED"
    assert res["grounding"]["level"] == "GROUNDED", res["grounding"]


async def test_chunk_ids_replay_the_exact_chunks_in_order(rules, monkeypatch):
    """SourceDto.chunkIds (item 3, agreed with the backend): a reused source is the chunks it was built from, joined
    in the same order; a flagged chunk flags the source; English text when every chunk is Khmer with an English copy."""
    stored = {
        "a": ("First part of the page.", None, "EN", False),
        "b": ("Second part of the page.", None, "EN", False),
        "k1": ("អត្ថបទទីមួយ", "First Khmer part.", "KM", False),
        "k2": ("អត្ថបទទីពីរ", "Second Khmer part.", "KM", True),
    }

    async def ct(ids, uid):
        return {i: stored[i] for i in ids if i in stored}

    async def pc(ids, uid):
        return {}

    monkeypatch.setattr(P, "chunk_texts", ct)
    monkeypatch.setattr(P, "page_chunks", pc)
    src = [
        {"n": 1, "kind": "WEB", "title": "A", "url": "https://a.example", "chunkId": "b", "chunkIds": ["b", "a"]},
        {"n": 2, "kind": "WEB", "title": "K", "url": "https://k.example", "chunkId": "k1", "chunkIds": ["k1", "k2"]},
        {"n": 3, "kind": "WEB", "title": "S", "url": "https://s.example", "snippet": "Only a snippet."},
    ]
    blocks, out = await P.evidence(src, "u", False, lambda t: t, rules)
    assert out[0]["text"] == "Second part of the page.\n…\nFirst part of the page."
    assert out[1]["text"] == "First Khmer part.\n…\nSecond Khmer part." and "instruction-like" in blocks[1]
    assert out[2]["text"] == "Only a snippet."
    _, native = await P.evidence(src, "u", True, None, rules)
    assert native[1]["text"] == "អត្ថបទទីមួយ\n…\nអត្ថបទទីពីរ"


def test_a_document_source_always_lists_its_own_chunk():
    from app.harness.prepare import _with_id

    ids = [f"c{i}" for i in range(25)]
    assert _with_id(ids[:3], "c1", 20) == ["c0", "c1", "c2"]
    capped = _with_id(ids, "c22", 20)
    assert len(capped) == 20 and capped[:19] == ids[:19] and capped[-1] == "c22"
    assert _with_id([], None, 20) == []

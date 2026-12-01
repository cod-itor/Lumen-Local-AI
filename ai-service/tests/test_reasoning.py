"""Reasoning strip must not eat code or prose (HARNESS.md §8.1, F1; rules in app/harness/reasoning.py)."""

from __future__ import annotations

import random
import time
from types import SimpleNamespace

import pytest

from app.harness.reasoning import StreamReasoningFilter, strip_reasoning

HTML = 'Use the output element:\n\n```html\n<form>\n  <output name="r">60</output>\n</form>\n```\n\nIt shows 60.'


@pytest.mark.parametrize(
    "text",
    [
        HTML,  # a fenced block that shows the tag
        "Wrap the final reply in `<answer>` tags.",  # inline code (it came back as two empty backticks)
        "Close it with `</output>` and you are done.",
        "Models wrap reasoning in `<think>` and `</think>` tags.",  # a reasoning pair shown as code
        "Magistral writes `[THINK]` first and `[/THINK]` after.",
        "The <output> element shows a result; close it with </output> in your form.",  # prose, not a wrapper
        "```\n</think>\n```\nThat closing tag ends the reasoning.",  # orphan closer inside code
    ],
)
def test_code_and_prose_stay(text):
    assert strip_reasoning(text) == text


def test_closing_tag_mentioned_in_a_sentence_stays():
    text = "The reasoning ends with </think> and then the answer starts."
    assert strip_reasoning(text) == text


def test_real_orphan_closing_tag_drops_the_reasoning():
    leaked = "The user asks about Paris. I should answer briefly.\n</think>\n\nParis is the capital of France."
    assert strip_reasoning(leaked).strip() == "Paris is the capital of France."
    assert strip_reasoning("plan the answer</think>\n\nYes.").strip() == "Yes."
    assert strip_reasoning("only reasoning, cut off</think>") == ""  # nothing after it: finalize reports EMPTY


@pytest.mark.parametrize("closer", ["<channel|>", "<|end_of_thought|>"])
def test_special_token_closer_counts_anywhere_outside_code(closer):
    assert strip_reasoning(f"the user wants the capital{closer}Paris.") == "Paris."  # no line break needed
    assert strip_reasoning(f"plan{closer}\n\nParis.").strip() == "Paris."
    assert strip_reasoning(f"a{closer}b{closer}Paris.") == "Paris."  # the last one
    inline = f"Gemma ends its reasoning with `{closer}` before the answer."
    assert strip_reasoning(inline) == inline
    fenced = f"The raw output looks like:\n\n```\nthought text{closer}answer\n```\n\nThe app hides the first part."
    assert strip_reasoning(fenced) == fenced


@pytest.mark.parametrize("closer", ["</think>", "</thinking>", "</reasoning>", "</thought>", "[/THINK]"])
def test_word_style_closer_needs_a_line_break(closer):
    assert strip_reasoning(f"reasoning here {closer}  \nParis.").strip() == "Paris."  # spaces, then a line break
    assert strip_reasoning(f"reasoning here{closer}") == ""  # end of the text
    prose = f"The model writes {closer} and then the answer."
    assert strip_reasoning(prose) == prose
    assert strip_reasoning(f"reasoning{closer}Paris.") == f"reasoning{closer}Paris."  # glued to text: stays
    fenced = f"```\nplan\n{closer}\n```\nDone."
    assert strip_reasoning(fenced) == fenced


def test_wrapped_answer_is_unwrapped():
    assert strip_reasoning("<answer>Paris is the capital of France.</answer>") == "Paris is the capital of France."
    assert strip_reasoning("  <Final>\nYes.\n</final>\n") == "\nYes.\n"
    assert strip_reasoning("<response><answer>Nested.</answer></response>") == "Nested."


def test_wrapper_around_an_answer_with_the_same_tag_in_code():
    inner = 'Here is the form:\n\n```html\n<output name="r">60</output>\n<output>70</output>\n```\n'
    assert strip_reasoning(f"<output>{inner}</output>") == inner
    only_code = "\n```html\n<output>60</output>\n```\n"
    assert strip_reasoning(f"<output>{only_code}</output>") == only_code


def test_wrapper_not_around_everything_stays():
    assert strip_reasoning("Paris.</answer>") == "Paris.</answer>"  # a lone closer is not a wrapper
    assert strip_reasoning("<answer>Paris.") == "<answer>Paris."
    unclosed = "<output>\n```html\n<b>x</b>\n</output>"  # the "closer" is inside an unclosed code block
    assert strip_reasoning(unclosed) == unclosed


def test_existing_behaviour_kept():
    assert strip_reasoning("<think>x</think>Answer: yes") == "yes"
    assert strip_reasoning("<think>never closed, cut off by the length limit") == ""
    assert strip_reasoning("Intro\n<think>a</think>middle\n  <thinking>b</thinking>end.") == "Intro\nmiddle\n  end."
    pair = "<|begin_of_thought|>p<|end_of_thought|><|begin_of_solution|>Paris.<|end_of_solution|>"
    assert strip_reasoning(pair) == "Paris."


def _stream(chunks: list[str]) -> str:
    f = StreamReasoningFilter()
    return "".join(f.feed(c) for c in chunks) + f.finish()


def test_stream_hides_bracket_reasoning():
    assert _stream(list("[THINK]secret plan[/THINK]Paris.")) == "Paris."
    assert _stream(["Hi\n[TH", "INK]x[/TH", "INK] there"]) == "Hi\n there"
    assert _stream(["Hi [TH", "INK]x"]) == "Hi [THINK]x"  # mid-line: mentioned, not reasoning (rule 1)
    assert _stream(["See [1] and [2", "] for [details](u)."]) == "See [1] and [2] for [details](u)."
    assert _stream(["[THINK]never closed"]) == ""


def test_stream_still_hides_angle_reasoning():
    assert _stream(["Hi\n<thi", "nk>secret</think> the", "re"]) == "Hi\n there"
    assert _stream(["Hi <thi", "nk>x"]) == "Hi <think>x"
    assert _stream(["Hi <|chan", "nel>thought plan<chan", "nel|>Paris."]) == "Hi Paris."  # special token: anywhere
    assert _stream(["<think>a</think>", "<think>b</think>Paris."]) == "Paris."  # right after a removed block
    assert _stream(["a < b ", "<", "b> c"]) == "a < b <b> c"


def test_stream_is_linear_with_many_brackets():
    f, t = StreamReasoningFilter(), time.monotonic()
    shown = sum(len(f.feed("[1] <b> ")) for _ in range(20000)) + len(f.finish())
    assert shown == 8 * 20000 and time.monotonic() - t < 1.0
    big = "[x] " * 50000  # one huge chunk
    t = time.monotonic()
    assert _stream([big]) == big and time.monotonic() - t < 1.0


def test_batch_is_fast_on_many_tags():
    text = "`<think>` " * 5000 + "</think> mentioned " * 5000 + "<answer>" * 2000
    t = time.monotonic()
    assert strip_reasoning(text) == text
    assert time.monotonic() - t < 1.0


# ---------------------------------------------------------------- QA round: openers, wrappers, fixed point, raw text


@pytest.mark.parametrize(
    "opener,closer", [("<|channel>thought", "<channel|>"), ("<|begin_of_thought|>", "<|end_of_thought|>")]
)
def test_special_token_opener_counts_anywhere_outside_code(opener, closer):
    assert strip_reasoning(f"Sure.{opener} plan{closer}Paris.") == "Sure.Paris."
    inline = f"Gemma starts its reasoning with `{opener}` and the app hides it."
    assert strip_reasoning(inline) == inline
    fenced = f"Raw output:\n\n```\n{opener} plan\n```\n\nDone."
    assert strip_reasoning(fenced) == fenced


@pytest.mark.parametrize(
    "opener,closer",
    [("<think>", "</think>"), ("<thinking>", "</thinking>"), ("<reasoning>", "</reasoning>")]
    + [("<thought>", "</thought>"), ("[THINK]", "[/THINK]")],
)
def test_word_style_opener_counts_only_at_a_line_start(opener, closer):
    assert strip_reasoning(f"{opener}plan{closer}Paris.") == "Paris."
    assert strip_reasoning(f"Intro:\n \t{opener}plan{closer}\nParis.") == "Intro:\n \t\nParis."  # spaces/tabs before
    prose = f"Reasoning models write {opener} first and the answer after it."
    assert strip_reasoning(prose) == prose  # mentioned in a sentence: it used to hide the rest of the answer
    assert strip_reasoning(f"See `{opener}`.") == f"See `{opener}`."
    fenced = f"```\n{opener}\nplan\n```\nDone."
    assert strip_reasoning(fenced) == fenced
    assert strip_reasoning(f"{opener}a{closer}{opener}b{closer}Paris.") == "Paris."  # judged on the kept text


def test_known_limits_are_documented_behaviour():
    """Kept on purpose (QA T2-3): a word closer ending a line of prose, or a special closer in a sentence, still
    drops the text before it."""
    assert strip_reasoning("The reasoning ends with </think>\nThen the answer starts.") == "\nThen the answer starts."
    assert strip_reasoning("Gemma ends its reasoning with <channel|> before the answer.") == " before the answer."


def test_wrappers_pair_like_brackets():
    for text in (
        "<answer>A</answer> and <answer>B</answer>",
        "<output>60</output>\n<p>is the sum</p>\n<output>70</output>",
        "<answer><output>x</answer></output>",
        "<answer>x</answer></answer>",
    ):
        assert strip_reasoning(text) == text
    assert strip_reasoning("<answer><answer>x</answer></answer>") == "x"
    assert strip_reasoning("<ANSWER>\n<output>\n60\n</output>\n</Answer>\n") == "\n60\n"
    assert strip_reasoning("<answer>A</answer> `</answer>`</answer>") == "<answer>A</answer> `</answer>`</answer>"
    assert strip_reasoning("<answer>Use `</answer>` to close.</answer>") == "Use `</answer>` to close."


def test_wrapper_indentation_like_commonmark():
    assert strip_reasoning("   <answer>x</answer>") == "x"  # up to 3 spaces
    assert strip_reasoning("\n\n  <answer>x</answer>  \n") == "x"  # blank lines first
    assert strip_reasoning("    <answer>x</answer>") == "    <answer>x</answer>"  # 4 spaces: indented code block
    assert strip_reasoning("\t<answer>x</answer>") == "\t<answer>x</answer>"  # a tab is 4 columns


def test_nested_wrappers_are_linear():
    k = 32768 // 17
    for text, want in (("<answer>" * k + "</answer>" * k, ""), ("<answer>" * k + "x" + "</answer>" * k, "x")):
        t = time.monotonic()
        assert strip_reasoning(text) == want
        assert time.monotonic() - t < 0.3, len(text)
    t = time.monotonic()
    wide = "<answer>A</answer> " * 1700  # many pairs side by side, none around everything
    assert strip_reasoning(wide) == wide and time.monotonic() - t < 0.3


def test_runs_to_a_fixed_point():
    assert strip_reasoning("<output> </think></output>") == ""  # unwrap, then the orphan closer is at the end
    assert strip_reasoning("Answer: Assistant: yes") == "yes"


_TOKENS = [
    "<think>",
    "</think>",
    "<|channel>thought",
    "<channel|>",
    "[THINK]",
    "[/THINK]",
    "<|begin_of_thought|>",
    "<|end_of_thought|>",
    "<answer>",
    "</answer>",
    "<output>",
    "</output>",
    "<|begin_of_solution|>",
    "<|end_of_solution|>",
    "Answer:",
    "Assistant:",
    "`",
    "```",
    "\n",
    " ",
    "  ",
    "\t",
    "Paris",
    "x",
    "<",
    "[",
]


def test_strip_is_idempotent():
    rng = random.Random(20261130)  # noqa: S311 — test data, not security
    for _ in range(4000):
        text = "".join(rng.choice(_TOKENS) for _ in range(rng.randint(1, 12)))
        once = strip_reasoning(text)
        assert strip_reasoning(once) == once, repr(text)


# Texts used by the tests above: streamed through the HOST runtime in random chunks, finalize must get the raw text.
_CASES = [
    HTML,
    "Wrap the final reply in `<answer>` tags.",
    "Models wrap reasoning in `<think>` and `</think>` tags.",
    "```\n</think>\n```\nThat closing tag ends the reasoning.",
    "The user asks about Paris. I should answer briefly.\n</think>\n\nParis is the capital of France.",
    "the user wants the capital<channel|>Paris.",
    "Gemma ends its reasoning with `<channel|>` before the answer.",
    "<answer>Paris is the capital of France.</answer>",
    'Here is the form:\n\n```html\n<output name="r">60</output>\n<output>70</output>\n```\n',
    "<think>x</think>Answer: yes",
    "<think>never closed, cut off by the length limit",
    "Intro\n<think>a</think>middle\n  <thinking>b</thinking>end.",
    "<|begin_of_thought|>p<|end_of_thought|><|begin_of_solution|>Paris.<|end_of_solution|>",
    "```\n<think>\nplan\n```\nDone.",
    "Reasoning models write <think> first and the answer after it.",
    "[THINK]secret plan[/THINK]Paris.",
    "See [1] and [2] for [details](u).",
]


def _chunked(text: str, rng: random.Random) -> list[str]:
    parts, i = [], 0
    while i < len(text):
        j = i + rng.randint(1, 7)
        parts.append(text[i:j])
        i = j
    return parts


async def _host(monkeypatch, chunks: list[str], guard: dict | None = None, stop: list[str] | None = None):
    from app.models import ollama_runtime

    class Client:
        async def chat(self, **kw):
            async def stream():
                for k, c in enumerate(chunks):
                    done = k == len(chunks) - 1
                    yield SimpleNamespace(message=SimpleNamespace(content=c), done=done, done_reason="stop")

            return stream()

    monkeypatch.setattr(ollama_runtime, "client", lambda: Client())
    req = {
        "turnId": "t-reasoning",
        "target": {"kind": "HOST", "model": "llama3.2"},
        "messages": [{"role": "user", "content": "hi"}],
        "params": {"temperature": 0.2, "topP": 0.9, "maxTokens": 64, "numCtx": 2048, "repeatPenalty": 1.1}
        | {"stop": stop or []},
        "modelProfile": {"disableThinking": "OLLAMA_THINK_FALSE"},
        "clientGuard": guard or {},
    }
    events = [ev async for ev in ollama_runtime.generate(req)]
    shown = "".join(d["text"] for name, d in events if name == "token")
    done = next(d for name, d in events if name == "done")
    return shown, done


async def test_host_turns_finalize_the_raw_text(monkeypatch):
    rng = random.Random(7)  # noqa: S311 — test data, not security
    for text in _CASES:
        for _ in range(5):
            shown, done = await _host(monkeypatch, _chunked(text, rng))
            assert done["content"] == text  # finalize sees the code, so the code rules apply on HOST turns too
            assert strip_reasoning(done["content"]) == strip_reasoning(text)
            assert done["finishReason"] == "STOP"
            f = StreamReasoningFilter()
            assert shown == "".join(f.feed(c) for c in [text]) + f.finish()  # the preview does not depend on chunks


async def test_cuts_on_the_shown_text_cut_the_raw_text_at_the_same_place(monkeypatch):
    raw = "<think>plan, STOP is not here</think>Paris is big.STOP and more"
    rng = random.Random(1)  # noqa: S311 — test data, not security
    shown, done = await _host(monkeypatch, _chunked(raw, rng), stop=["STOP"])
    assert shown == "Paris is big." and done["finishReason"] == "STOP"
    assert done["content"] == "<think>plan, STOP is not here</think>Paris is big."
    raw = "<think>long plan</think>Paris is the capital of France."
    shown, done = await _host(monkeypatch, _chunked(raw, rng), guard={"maxOutputChars": 5})
    assert shown == "Paris" and done["finishReason"] == "LENGTH"
    assert done["content"] == "<think>long plan</think>Paris"
    raw = "Intro\n<think>a</think>Paris is big.STOP"
    shown, done = await _host(monkeypatch, list(raw), stop=["STOP"])
    assert shown == "Intro\nParis is big." and done["content"] == "Intro\n<think>a</think>Paris is big."


def test_raw_index_maps_shown_positions():
    f = StreamReasoningFilter()
    raw = "<think>xx</think>ab <think>\n<think>y</think>cd"
    shown = "".join(f.feed(c) for c in raw) + f.finish()
    assert shown == "ab <think>\ncd"
    for v, ch in enumerate(shown):
        assert raw[f.raw_index(v)] == ch
    assert f.raw_index(len(shown)) == len(raw)


async def test_stop_string_hidden_by_the_preview_is_not_cut(monkeypatch):
    """Pins today's known limit (StreamReasoningFilter docstring): the preview is not code-aware, so a stop string
    inside a fenced block that starts with a reasoning tag is not seen by the backup stop check; finalize keeps the
    code. Change this test only together with a deliberate change of that behaviour."""
    raw = "```\n<think>\nSTOP inside code\n</think>\n```\nAfter."
    shown, done = await _host(monkeypatch, list(raw), stop=["STOP"])
    assert shown == "```\n\n```\nAfter."  # the preview hid the tag and the stop string
    assert done["finishReason"] == "STOP" and done["content"] == raw  # not cut
    assert strip_reasoning(done["content"]) == raw  # finalize keeps the code block, stop string and all

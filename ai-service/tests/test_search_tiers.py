"""The three search tiers (owner 2026-12-02: "every piece of information it needs to answer is being searched on the
web … the AI is not flexible"; rules/harness.yaml → web.tiers). NEVER: answered from the model. ALWAYS: searched.
IN BETWEEN: a knowledge question with a specific name or number, searched. Router only: no model, no network."""

from __future__ import annotations

import pytest

from tests.test_search_decision import decide

NEVER_EN = [
    "hi there",
    "how are you today?",
    "who are you",
    "what do you think about homework?",
    "should i study at night or in the morning",
    "write a short poem about the rain",
    "rewrite this: me and him goes to school",
    "translate 'good luck' to khmer",
    "what is 15% of 240",
    "solve 3x + 5 = 20",
    "write a python function that reverses a string",
    "explain what this code does: for i in range(3): print(i)",
    "explain gravity simply",
    "give me ideas for a science fair project",
    "what is photosynthesis",
    "what is a variable in programming",
    "what is spring boot",
    "how does gravity work",
    "difference between tcp and udp",
    "why is the sky blue",
    "what is a noun",
    "explain the water cycle",
    "how do vaccines work",
    "what is an atom",
    "define democracy",
    "what are the layers of the earth",
    "how does the heart pump blood",
    "what is the difference between weather and climate",
    "explain newton's third law",
    "what is machine learning",
    "how does a rainbow form",
    "what is inflammation",
    "why do leaves change colour",
    "what is the function of the liver",
    "explain supply and demand",
    "what is a prime number",
    "how does recursion work",
    "what is an api",
    "list 5 renewable energy sources",
    "true or false: bats are blind",
]

ALWAYS_EN = [
    "what is the weather like today",
    "weather in siem reap tomorrow",
    "latest news in cambodia",
    "who is the prime minister of cambodia now",
    "who is the current president of france",
    "gold price today",
    "1 dollar to riel today",
    "bitcoin price",
    "man u score last night",
    "who won the world cup 2026",
    "when is the bacii exam this year",
    "ielts test date phnom penh next month",
    "aeon mall opening hours",
    "how much is iphone 17 in cambodia",
    "latest version of python",
    "what is the newest iphone",
    "search the web for angkor wat opening hours",
    "look up the history of kampot pepper",
    "is it true that the school closes next week",
    "check this on the web: coffee stops growth",
    "how to renew passport in cambodia",
    "scholarship deadline 2027 japan",
    "any concert in phnom penh this weekend",
    "what's trending on tiktok cambodia",
    "how many people live in cambodia",
    "population of vietnam",
    "exchange rate baht to usd now",
    "fuel price in cambodia",
    "is aba bank open on sunday",
    "who is the ceo of acleda",
    "what time does the national museum open",
    "news about the cambodia thailand border today",
    "forecast for battambang this week",
    "is it going to rain in kep today",
    "salary of a teacher in cambodia",
    "tuition fee at rupp",
    "who is the king of cambodia now",
    "minimum wage in cambodia",
    "what happened in phnom penh yesterday",
    "https://en.wikipedia.org/wiki/Angkor_Wat",
]

MIDDLE_EN = [  # specific names or numbers inside a knowledge question: searched
    "who designed the independence monument",
    "how tall is the independence monument",
    "how long is the mekong river",
    "when was angkor wat built",
    "tell me about angkor wat",
    "what is tonle sap",
    "who was pol pot",
    "who is Vann Molyvann",
    "what did Jayavarman VII build",
    "when did the titanic sink",
    "how tall is burj khalifa",
    "who founded alibaba",
    "who wrote the lord of the rings",
    "when was nokia founded",
    "how old is cristiano ronaldo",
    "where is mount kilimanjaro",
    "who invented the zipper",
    "when did the berlin wall fall",
    "how deep is the mariana trench",
    "who painted the starry night",
    "what is the GDP of Cambodia in 2019",
    "what is Kubernetes used for at Netflix",
    "explain what Vann Molyvann designed",
    "what was the Khmer Empire",
    "who is taylor swift",
    "where is bokor mountain",
    "how far is kampot from kep",
    "when did cambodia join asean",
    "who is elon musk",
    "how many floors does the vattanac tower have",
    "who discovered penicillin first in 1928",
    "how big is lake baikal",
    "who is the architect of marina bay sands",
    "who composed the khmer national anthem",
    "what is the area of mondulkiri",
    "how long is the great wall of china in km 2012 survey",
    "when did koh rong open to tourists",
    "who owns smart axiata",
    "where was sihanouk born",
    "which river flows through battambang",
]

NEVER_KM = [
    "សួស្តី",
    "អ្នកជានរណា",
    "តើរស្មីសំយោគជាអ្វី",
    "ហេតុអ្វីបានជាមេឃពណ៌ខៀវ",
    "ពន្យល់ ទំនាញផែនដី ឲ្យក្មេងយល់",
    "សរសេររាយឈ្មោះភពទាំង៨",
    "ខុសឬត្រូវ៖ ព្រះអាទិត្យវិលជុំវិញផែនដី",
    "តើអាតូមជាអ្វី",
    "ពន្យល់ពីវដ្តទឹក",
    "តើបេះដូងធ្វើការយ៉ាងដូចម្តេច",
    "សរសេរកំណាព្យខ្លីមួយអំពីភ្លៀង",
    "អរគុណច្រើន",
    "តើនាមជាអ្វី",
    "ប្រៀបធៀបរុក្ខជាតិ និងសត្វ",
    "ពន្យល់ពីច្បាប់ទីបីរបស់ញូតុន",
]

ALWAYS_KM = [
    "អាកាសធាតុនៅភ្នំពេញថ្ងៃនេះ",
    "ថ្ងៃនេះមានភ្លៀងអត់ នៅសៀមរាប",
    "តម្លៃសាំងថ្ងៃនេះប៉ុន្មាន",
    "ព័ត៌មានថ្មីៗនៅកម្ពុជា",
    "តើនាយករដ្ឋមន្ត្រីកម្ពុជាបច្ចុប្បន្នជានរណា",
    "១ដុល្លារ ស្មើប៉ុន្មានរៀល ថ្ងៃនេះ",
    "ប្រឡងបាក់ឌុបឆ្នាំនេះថ្ងៃណា",
    "អាហារូបករណ៍ទៅចិនដាក់ពាក្យពេលណា",
    "ធ្វើលិខិតឆ្លងដែនត្រូវការអីខ្លះ",
    "តម្លៃមាសថ្ងៃនេះ",
    "អាកាសធាតុនៅកំពតថ្ងៃស្អែក",
    "ចូលឆ្នាំខ្មែរ ឆ្នាំក្រោយ ថ្ងៃណា",
    "តើអង្គរវត្តសាងសង់នៅពេលណា",
    "តើបឹងទន្លេសាបជាអ្វី",
    "ប្រទេសកម្ពុជាមានខេត្តប៉ុន្មាន",
]


@pytest.mark.parametrize("text", NEVER_EN + NEVER_KM)
def test_never_tier_answers_from_the_model(rules, text):
    assert decide(rules, text) is not None


@pytest.mark.parametrize("text", ALWAYS_EN + ALWAYS_KM)
def test_always_tier_searches(rules, text):
    assert decide(rules, text) is None


@pytest.mark.parametrize("text", MIDDLE_EN)
def test_specific_knowledge_questions_search(rules, text):
    assert decide(rules, text) is None


def test_the_tier_lists_are_full():
    assert len(NEVER_EN) == len(ALWAYS_EN) == len(MIDDLE_EN) == 40
    assert len(NEVER_KM) == len(ALWAYS_KM) == 15


@pytest.mark.parametrize(
    ("text", "code"),
    [("what is photosynthesis", "KNOWN_TOPIC"), ("hi", "SMALL_TALK"), ("what is 7 times 8", "MATHS")],
)
def test_the_skip_reason_code(rules, text, code):
    from app.harness.router import skip_code

    assert skip_code(decide(rules, text), rules) == code


def test_search_only_when_needed_off_searches_every_knowledge_question(rules):
    from app.harness.router import knowledge_tier, web_skip_reason

    assert knowledge_tier(rules, ["what is photosynthesis"]) == "KNOWN_TOPIC"
    assert web_skip_reason(rules, [], [], ["what is photosynthesis"], False, smart=False) is None

package com.learnai.entity.enums;

public enum Task {
    MESSAGE, TITLE, IMAGE_CLARIFY, IMAGE_PROMPT, LEARN_QUESTION, LEARN_PLAN, LEARN_STEP, QUIZ, EVAL_CASE,
    PAGE_OUTLINE, PAGE_SECTION, PAGE_EDIT, PAGE_CONTINUE;

    /** The page tasks (API_CONTRACT §4.13): target PAGE, lock page:{id}. */
    public boolean isPage() {
        return name().startsWith("PAGE_");
    }
}

package com.learnai.service.learning;

import com.learnai.dto.response.LearningDtos.MistakeDto;
import com.learnai.entity.LearningStep;
import com.learnai.entity.Quiz;
import com.learnai.entity.QuizAttempt;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static org.assertj.core.api.Assertions.assertThat;

/** Feature 10: My mistakes and the study streak, as plain code. */
class LearningProgressTest {

    private static final ZoneId PHNOM_PENH = ZoneId.of("Asia/Phnom_Penh"); // UTC+7
    private static final String QUESTIONS = """
            [{"question":"Q1","options":["a","b","c","d"],"answerIndex":0,"explanation":"E1","evidence":"P1"},
             {"question":"Q2","options":["a","b","c","d"],"answerIndex":2,"explanation":"E2","evidence":"P2"},
             {"question":"Q3","options":["a","b","c","d"],"answerIndex":3,"explanation":"E3","evidence":"P3"}]""";

    private static LearningStep step(int position) {
        return LearningStep.builder().id(UUID.randomUUID()).pathId(UUID.randomUUID()).position((short) position)
                .title("Step " + position).build();
    }

    private static Quiz quiz(LearningStep s) {
        return Quiz.builder().id(UUID.randomUUID()).stepId(s.getId()).questions(JSON.readTree(QUESTIONS)).build();
    }

    private static QuizAttempt attempt(Quiz q, String answers, String at, boolean passed) {
        return QuizAttempt.builder().id(UUID.randomUUID()).quizId(q.getId()).answers(JSON.readTree(answers))
                .createdAt(Instant.parse(at)).passed(passed).score(0.5f).build();
    }

    @Test
    void onlyWrongAnswersOfSubmittedQuizzesInStepOrder() {
        LearningStep one = step(1);
        LearningStep two = step(2);
        Quiz q2 = quiz(two);
        Quiz q1 = quiz(one);
        Quiz notTaken = quiz(one);
        List<MistakeDto> m = LearningProgress.mistakes(List.of(two, one), List.of(q2, q1, notTaken), List.of(
                attempt(q2, "[0,2,0]", "2026-12-01T03:00:00Z", false),
                attempt(q1, "[1,2,null]", "2026-12-02T03:00:00Z", false)));
        assertThat(m).extracting(MistakeDto::stepPosition, MistakeDto::question, MistakeDto::chosenIndex)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(1, "Q1", 1),
                        org.assertj.core.groups.Tuple.tuple(1, "Q3", null),
                        org.assertj.core.groups.Tuple.tuple(2, "Q3", 0));
        MistakeDto first = m.getFirst();
        assertThat(first.answerIndex()).isZero();
        assertThat(first.options()).containsExactly("a", "b", "c", "d");
        assertThat(first.explanation()).isEqualTo("E1");
        assertThat(first.evidence()).isEqualTo("P1");
        assertThat(first.stepTitle()).isEqualTo("Step 1");
        assertThat(first.attemptedAt()).isEqualTo(Instant.parse("2026-12-02T03:00:00Z"));
    }

    @Test
    void allRightGivesNoMistakesAndAQuizOfAnotherPathIsIgnored() {
        LearningStep one = step(1);
        Quiz q = quiz(one);
        Quiz elsewhere = quiz(step(1));
        assertThat(LearningProgress.mistakes(List.of(one), List.of(q, elsewhere), List.of(
                attempt(q, "[0,2,3]", "2026-12-01T03:00:00Z", true),
                attempt(elsewhere, "[1,1,1]", "2026-12-01T03:00:00Z", false)))).isEmpty();
    }

    @Test
    void streakFollowsTheAccountsDayBorder() {
        Quiz q = quiz(step(1));
        // 16:30 UTC on 30 Nov is 23:30 on 30 Nov in Phnom Penh; 17:30 UTC on 30 Nov is already 1 Dec there.
        List<QuizAttempt> as = List.of(
                attempt(q, "[]", "2026-11-30T16:30:00Z", false),
                attempt(q, "[]", "2026-11-30T17:30:00Z", true),
                attempt(q, "[]", "2026-12-02T01:00:00Z", true));
        var pp = LearningProgress.activity(as, PHNOM_PENH, LocalDate.of(2026, 12, 2));
        assertThat(pp.activeDays()).containsExactly("2026-11-30", "2026-12-01", "2026-12-02");
        assertThat(pp.streakDays()).isEqualTo(3);
        assertThat(pp.passedThisWeek()).isEqualTo(2); // the week starts on Monday 30 Nov
        // In UTC the first two attempts fall on the same day, so 1 Dec has no attempt and the streak is 1.
        var utc = LearningProgress.activity(as, ZoneId.of("UTC"), LocalDate.of(2026, 12, 2));
        assertThat(utc.activeDays()).containsExactly("2026-11-30", "2026-12-02");
        assertThat(utc.streakDays()).isEqualTo(1);
    }

    @Test
    void aStreakLastsUntilTheDayIsOverAndOldDaysLeaveTheGrid() {
        Quiz q = quiz(step(1));
        List<QuizAttempt> as = List.of(
                attempt(q, "[]", "2026-08-01T03:00:00Z", true),
                attempt(q, "[]", "2026-11-30T03:00:00Z", true),
                attempt(q, "[]", "2026-12-01T03:00:00Z", false));
        var a = LearningProgress.activity(as, PHNOM_PENH, LocalDate.of(2026, 12, 2));
        assertThat(a.streakDays()).isEqualTo(2); // nothing yet today: counted from yesterday
        assertThat(a.activeDays()).containsExactly("2026-11-30", "2026-12-01"); // 1 Aug is older than 84 days
        assertThat(a.passedThisWeek()).isEqualTo(1);
        assertThat(LearningProgress.activity(as, PHNOM_PENH, LocalDate.of(2026, 12, 3)).streakDays()).isZero();
    }

    @Test
    void anEmptyAccountHasNothing() {
        var a = LearningProgress.activity(List.of(), PHNOM_PENH, LocalDate.of(2026, 12, 2));
        assertThat(a.streakDays()).isZero();
        assertThat(a.activeDays()).isEmpty();
        assertThat(a.passedThisWeek()).isZero();
        assertThat(LearningProgress.mistakes(List.of(), List.of(), List.of())).isEmpty();
    }
}

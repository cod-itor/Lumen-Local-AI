package com.learnai.service.learning;

import com.learnai.dto.response.LearningDtos.MistakeDto;
import com.learnai.entity.LearningStep;
import com.learnai.entity.Quiz;
import com.learnai.entity.QuizAttempt;
import tools.jackson.databind.JsonNode;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/** My mistakes and study streak (feature 10): plain code over stored attempts, no model. */
final class LearningProgress {

    /** The activity grid: 12 weeks. */
    static final int ACTIVE_DAYS = 84;

    private LearningProgress() {
    }

    /**
     * The wrong answers of submitted attempts only (their answers were already shown), in step order and then
     * attempt order. A question left unanswered counts as wrong ({@code chosenIndex} null).
     */
    static List<MistakeDto> mistakes(List<LearningStep> steps, List<Quiz> quizzes, List<QuizAttempt> attempts) {
        Map<UUID, LearningStep> stepById = steps.stream().collect(Collectors.toMap(LearningStep::getId,
                Function.identity()));
        Map<UUID, Quiz> quizById = quizzes.stream().collect(Collectors.toMap(Quiz::getId, Function.identity()));
        List<QuizAttempt> ordered = attempts.stream()
                .filter(a -> quizById.containsKey(a.getQuizId())
                        && stepById.containsKey(quizById.get(a.getQuizId()).getStepId()))
                .sorted(Comparator.<QuizAttempt>comparingInt(
                                a -> stepById.get(quizById.get(a.getQuizId()).getStepId()).getPosition())
                        .thenComparing(QuizAttempt::getCreatedAt, Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();
        List<MistakeDto> out = new ArrayList<>();
        for (QuizAttempt a : ordered) {
            Quiz q = quizById.get(a.getQuizId());
            LearningStep s = stepById.get(q.getStepId());
            JsonNode qs = q.getQuestions();
            for (int i = 0; i < qs.size(); i++) {
                JsonNode item = qs.get(i);
                int right = item.path("answerIndex").asInt(-1);
                JsonNode chosen = a.getAnswers() == null ? null : a.getAnswers().get(i);
                Integer sel = chosen == null || !chosen.isNumber() ? null : chosen.asInt();
                if (sel != null && sel == right) continue;
                List<String> options = new ArrayList<>();
                for (JsonNode o : item.path("options")) options.add(o.asString(""));
                out.add(new MistakeDto(q.getId(), s.getId(), s.getPosition(), s.getTitle(),
                        item.path("question").asString(""), options, sel, right,
                        item.path("explanation").asString(""), item.path("evidence").asString(""), a.getCreatedAt()));
            }
        }
        return out;
    }

    record Activity(int streakDays, List<String> activeDays, int passedThisWeek) {}

    /**
     * Day borders in {@code zone}. The streak counts back from today, or from yesterday while today has no attempt
     * yet (a streak is not lost before the day is over). The week starts on Monday.
     */
    static Activity activity(List<QuizAttempt> attempts, ZoneId zone, LocalDate today) {
        Set<LocalDate> days = new TreeSet<>();
        int passed = 0;
        LocalDate monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        for (QuizAttempt a : attempts) {
            Instant at = a.getCreatedAt();
            if (at == null) continue;
            LocalDate d = at.atZone(zone).toLocalDate();
            days.add(d);
            if (Boolean.TRUE.equals(a.getPassed()) && !d.isBefore(monday) && !d.isAfter(today)) passed++;
        }
        LocalDate d = days.contains(today) ? today : today.minusDays(1);
        int streak = 0;
        while (days.contains(d)) {
            streak++;
            d = d.minusDays(1);
        }
        LocalDate from = today.minusDays(ACTIVE_DAYS - 1L);
        List<String> active = days.stream().filter(x -> !x.isBefore(from) && !x.isAfter(today))
                .map(LocalDate::toString).toList();
        return new Activity(streak, active, passed);
    }
}

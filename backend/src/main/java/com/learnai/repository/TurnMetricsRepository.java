package com.learnai.repository;

import com.learnai.entity.TurnMetrics;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.time.Instant;
import java.util.UUID;

public interface TurnMetricsRepository extends JpaRepository<TurnMetrics, UUID> {

    @Modifying
    @Query("delete from TurnMetrics m where m.createdAt < :cutoff")
    int deleteOlderThan(Instant cutoff);

    /** Feature 14: one row per model and provider kind (numbers only; Model Test turns left out). */
    interface ModelUsage {
        String getModel();
        String getProviderKind();
        long getTurns();
        Double getAvgTokensPerSec();
        Double getAvgTtftMs();
        long getChat();
        long getRag();
        long getWeb();
        long getGrounded();
        long getPartial();
        long getUngrounded();
        long getAbstained();
        long getStructuredRetries();
        long getFailed();
        long getGuardActed();
    }

    @Query(value = """
            select model as model, provider_kind as providerKind, count(*) as turns,
              avg(tokens_per_sec)::float8 as avgTokensPerSec, avg(ttft_ms)::float8 as avgTtftMs,
              count(*) filter (where pipeline = 'CHAT') as chat, count(*) filter (where pipeline = 'RAG') as rag,
              count(*) filter (where pipeline = 'WEB') as web,
              count(*) filter (where grounding_level = 'GROUNDED') as grounded,
              count(*) filter (where grounding_level = 'PARTIAL') as partial,
              count(*) filter (where grounding_level = 'UNGROUNDED') as ungrounded,
              count(*) filter (where status = 'ABSTAINED') as abstained,
              count(*) filter (where json_attempts > 1) as structuredRetries,
              count(*) filter (where status in ('FAILED', 'EXPIRED')) as failed,
              count(*) filter (where guard_input_action in ('SAFE_COMPLETE', 'SUPPORT', 'REPLACE', 'BLOCK')
                or guard_output_action in ('SAFE_COMPLETE', 'SUPPORT', 'REPLACE', 'BLOCK')) as guardActed
            from turn_metrics
            where user_id = :userId and task <> 'EVAL_CASE' and created_at >= :from and created_at < :to
            group by model, provider_kind order by count(*) desc, model""", nativeQuery = true)
    java.util.List<ModelUsage> usageByModel(UUID userId, Instant from, Instant to);
}

package com.learnai.repository;

import com.learnai.entity.Feedback;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.UUID;

public interface FeedbackRepository extends JpaRepository<Feedback, UUID> {

    /** The feedback of every message of one chat, in one query. */
    @Query("select f from Feedback f where f.messageId in (select m.id from Message m where m.chatId = :chatId)")
    List<Feedback> findByChatId(UUID chatId);

    /** Feature 14: thumbs per model (from the rated answer's meta), for one user and answers in the range. */
    interface ModelThumbs {
        String getModel();
        String getProviderKind();
        long getUp();
        long getDown();
    }

    @Query(value = """
            select m.meta ->> 'model' as model, m.meta ->> 'providerKind' as providerKind,
              count(*) filter (where f.rating = 1) as up, count(*) filter (where f.rating = -1) as down
            from feedback f join messages m on m.id = f.message_id
            where f.user_id = :userId and m.created_at >= :from and m.created_at < :to
              and m.meta ->> 'model' is not null
            group by 1, 2""", nativeQuery = true)
    List<ModelThumbs> thumbsByModel(UUID userId, java.time.Instant from, java.time.Instant to);
}

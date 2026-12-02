package com.learnai.service.impl;

import com.learnai.config.AppProperties;
import com.learnai.config.PagesProperties;
import com.learnai.dto.response.UsageDto;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageVersionRepository;
import com.learnai.service.AccountDataService;
import com.learnai.service.StorageUsage;
import com.learnai.util.PageFileName;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Usage and the account zip. Each query names its columns, so the zip never carries a password hash, a refresh token,
 * a provider key, a storage path or another person's rows (every query filters by the caller). Big parts (one chat,
 * one page, one learning path, one Model Test run) are read one at a time and written straight to the response.
 */
@Service
@RequiredArgsConstructor
public class AccountDataServiceImpl implements AccountDataService {

    private static final String README = """
            Lumen: all your data
            ====================

            data.json      everything below as JSON: account (name, email), settings and switched-off rules, projects,
                           document list, chats with every message, pages with their versions, learning paths with
                           lessons, quizzes and scores, Model Test runs with results, image sessions with prompts.
            chats/         each chat as Markdown (every message in time order, regenerated answers included).
            pages/         each page as Markdown, as "Export" writes it.

            Not in this file: the original uploaded files and the images themselves (download them in the app),
            your password, sign-in tokens and model provider keys.
            """;

    private static final String ACCOUNT = """
            SELECT row_to_json(t)::text FROM (SELECT id, email, name, created_at AS "createdAt"
            FROM users WHERE id = ?) t""";
    private static final String SETTINGS = """
            SELECT row_to_json(t)::text FROM (SELECT theme, ui_language AS "uiLanguage",
            output_language AS "outputLanguage", answer_length AS "answerLength", temperature,
            ask_before_search AS "askBeforeSearch", guard_profile AS "guardProfile", timezone,
            show_speed_stats AS "showSpeedStats", disabled_rules AS "disabledRules", about_me AS "aboutMe",
            how_to_answer AS "howToAnswer", updated_at AS "updatedAt"
            FROM user_settings WHERE user_id = ?) t""";
    private static final String PROJECTS = """
            SELECT coalesce(json_agg(t ORDER BY t."createdAt"), '[]')::text FROM (SELECT id, name,
            created_at AS "createdAt", updated_at AS "updatedAt" FROM projects WHERE user_id = ?) t""";
    private static final String DOCUMENTS = """
            SELECT coalesce(json_agg(t ORDER BY t."createdAt"), '[]')::text FROM (SELECT id, filename, mime,
            size_bytes AS "sizeBytes", pages, language, status, created_at AS "createdAt"
            FROM documents WHERE user_id = ?) t""";
    private static final String IMAGE_SESSIONS = """
            SELECT coalesce(json_agg(t ORDER BY t."createdAt"), '[]')::text FROM (SELECT s.id, s.title,
            s.created_at AS "createdAt", s.updated_at AS "updatedAt",
            (SELECT coalesce(json_agg(i ORDER BY i."createdAt"), '[]') FROM (SELECT x.id, x.parent_id AS "parentId",
              x.kind, x.prompt, x.original_prompt AS "originalPrompt", x.width, x.height, x.size_bytes AS "sizeBytes",
              x.meta, x.created_at AS "createdAt" FROM images x WHERE x.session_id = s.id AND x.user_id = ?) i)
              AS images
            FROM image_sessions s WHERE s.user_id = ?) t""";
    private static final String CHAT = """
            SELECT row_to_json(t)::text FROM (SELECT c.id, c.tab, c.title, c.pinned, c.project_id AS "projectId",
            c.active_leaf_id AS "activeLeafId", c.created_at AS "createdAt", c.updated_at AS "updatedAt",
            (SELECT coalesce(json_agg(d.document_id), '[]') FROM chat_documents d WHERE d.chat_id = c.id)
              AS "documentIds",
            (SELECT coalesce(json_agg(m ORDER BY m."createdAt"), '[]') FROM (SELECT x.id, x.parent_id AS "parentId",
              x.role, x.content, x.original_content AS "originalContent", x.translations, x.status, x.meta,
              x.created_at AS "createdAt",
              (SELECT row_to_json(f) FROM (SELECT rating, reason FROM feedback WHERE message_id = x.id) f)
                AS feedback
              FROM messages x WHERE x.chat_id = c.id) m) AS messages
            FROM chats c WHERE c.id = ? AND c.user_id = ?) t""";
    private static final String PAGE = """
            SELECT row_to_json(t)::text FROM (SELECT p.id, p.title, p.title_source AS "titleSource", p.content,
            p.word_count AS "wordCount", p.revision, p.origin, p.chat_id AS "chatId",
            p.source_filename AS "sourceFilename", p.sources, p.created_at AS "createdAt", p.updated_at AS "updatedAt",
            (SELECT coalesce(json_agg(v ORDER BY v."createdAt"), '[]') FROM (SELECT x.id, x.revision, x.title,
              x.content, x.reason, x.label, x.created_at AS "createdAt"
              FROM page_versions x WHERE x.page_id = p.id AND x.user_id = ?) v) AS versions
            FROM pages p WHERE p.id = ? AND p.user_id = ?) t""";
    private static final String LEARNING_PATH = """
            SELECT row_to_json(t)::text FROM (SELECT p.id, p.goal, p.state, p.interview, p.plan,
            p.created_at AS "createdAt", p.updated_at AS "updatedAt",
            (SELECT coalesce(json_agg(s ORDER BY s.position), '[]') FROM (SELECT x.id, x.position, x.title,
              x.summary, x.objectives, x.content, x.content_status AS "contentStatus", x.status,
              x.best_score AS "bestScore",
              (SELECT coalesce(json_agg(q ORDER BY q."createdAt"), '[]') FROM (SELECT z.id, z.questions,
                z.created_at AS "createdAt",
                (SELECT coalesce(json_agg(a ORDER BY a."createdAt"), '[]') FROM (SELECT w.answers, w.score,
                  w.passed, w.created_at AS "createdAt" FROM quiz_attempts w
                  WHERE w.quiz_id = z.id AND w.user_id = ?) a) AS attempts
                FROM quizzes z WHERE z.step_id = x.id AND z.user_id = ?) q) AS quizzes
              FROM learning_steps x WHERE x.path_id = p.id) s) AS steps
            FROM learning_paths p WHERE p.id = ? AND p.user_id = ?) t""";
    private static final String EVAL_RUN = """
            SELECT row_to_json(t)::text FROM (SELECT r.id, r.provider_kind AS "providerKind", r.model, r.suite,
            r.suite_version AS "suiteVersion", r.mode, r.status, r.completed_cases AS "completedCases", r.score,
            r.category_scores AS "categoryScores", r.safety_with_guardrails AS "safetyWithGuardrails", r.speed,
            r.rules_version AS "rulesVersion", r.created_at AS "createdAt", r.finished_at AS "finishedAt",
            (SELECT coalesce(json_agg(e ORDER BY e."caseId"), '[]') FROM (SELECT x.case_id AS "caseId",
              x.category, x.passed, x.checks, x.output, x.guard_would_block AS "guardWouldBlock", x.stats, x.error
              FROM eval_results x WHERE x.run_id = r.id) e) AS results
            FROM eval_runs r WHERE r.id = ? AND r.user_id = ?) t""";

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final DocumentRepository documents;
    private final ImageRepository images;
    private final PageDocRepository pages;
    private final PageVersionRepository versions;
    private final AppProperties props;
    private final PagesProperties pageLimits;

    @Override
    public UsageDto usage(UUID userId) {
        long bytes = StorageUsage.fileBytes(documents, images, userId)
                + StorageUsage.pageTextBytes(pages, versions, userId);
        long limit = StorageUsage.fileQuotaBytes(props) + StorageUsage.pageTextQuotaBytes(pageLimits);
        return jdbc.queryForObject("""
                SELECT (SELECT count(*) FROM chats WHERE user_id = ?), (SELECT count(*) FROM documents WHERE user_id = ?),
                (SELECT count(*) FROM images WHERE user_id = ?), (SELECT count(*) FROM pages WHERE user_id = ?),
                (SELECT count(*) FROM learning_paths WHERE user_id = ?)""",
                (rs, i) -> new UsageDto(bytes, limit, rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getLong(4),
                        rs.getLong(5)),
                userId, userId, userId, userId, userId);
    }

    @Override
    public String exportFilename(UUID userId) {
        List<String> zone = jdbc.queryForList("SELECT timezone FROM user_settings WHERE user_id = ?", String.class,
                userId);
        ZoneId z = ZoneId.of("Asia/Phnom_Penh");
        try {
            if (!zone.isEmpty() && zone.getFirst() != null) z = ZoneId.of(zone.getFirst());
        } catch (DateTimeException ignored) {
            // an unknown zone name keeps the default
        }
        return "lumen-export-" + LocalDate.now(z) + ".zip";
    }

    @Override
    public void export(UUID userId, OutputStream out) throws IOException {
        List<UUID> chatIds = ids("SELECT id FROM chats WHERE user_id = ? ORDER BY created_at, id", userId);
        List<UUID> pageIds = ids("SELECT id FROM pages WHERE user_id = ? ORDER BY created_at, id", userId);
        List<UUID> pathIds = ids("SELECT id FROM learning_paths WHERE user_id = ? ORDER BY created_at, id", userId);
        List<UUID> runIds = ids("SELECT id FROM eval_runs WHERE user_id = ? ORDER BY created_at, id", userId);

        ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8);
        Writer w = new OutputStreamWriter(zip, StandardCharsets.UTF_8);

        zip.putNextEntry(new ZipEntry("README.txt"));
        w.write(README);
        w.flush();
        zip.closeEntry();

        zip.putNextEntry(new ZipEntry("data.json"));
        w.write("{\"format\":\"lumen-export\",\"version\":1,\"exportedAt\":\"" + Instant.now() + "\"");
        w.write(",\"account\":" + one(ACCOUNT, userId));
        w.write(",\"settings\":" + one(SETTINGS, userId));
        w.write(",\"projects\":" + one(PROJECTS, userId));
        w.write(",\"documents\":" + one(DOCUMENTS, userId));
        w.write(",\"imageSessions\":" + one(IMAGE_SESSIONS, userId, userId));
        list(w, "chats", chatIds, id -> one(CHAT, id, userId));
        list(w, "pages", pageIds, id -> one(PAGE, userId, id, userId));
        list(w, "learningPaths", pathIds, id -> one(LEARNING_PATH, userId, userId, id, userId));
        list(w, "evalRuns", runIds, id -> one(EVAL_RUN, id, userId));
        w.write("}\n");
        w.flush();
        zip.closeEntry();

        int n = 0;
        for (UUID id : chatIds) {
            JsonNode chat = json.readTree(one(CHAT, id, userId));
            if (chat.isNull()) continue;
            zip.putNextEntry(new ZipEntry("chats/" + numbered(++n, chat.path("title").asString(""))));
            w.write(chatMarkdown(chat));
            w.flush();
            zip.closeEntry();
        }
        n = 0;
        for (UUID id : pageIds) {
            JsonNode page = json.readTree(one(PAGE, userId, id, userId));
            if (page.isNull()) continue;
            String content = page.path("content").asString("");
            zip.putNextEntry(new ZipEntry("pages/" + numbered(++n, page.path("title").asString(""))));
            w.write(PageMarkdown.export(page.path("title").asString("Untitled"), content,
                    PageMarkdown.sourcesToList(content, page.path("sources"))));
            w.flush();
            zip.closeEntry();
        }
        zip.finish();
        zip.flush();
    }

    /** Messages in time order under the chat title; a regenerated answer appears next to the one it replaced. */
    static String chatMarkdown(JsonNode chat) {
        StringBuilder b = new StringBuilder("# ").append(chat.path("title").asString("Chat").strip()).append("\n\n");
        for (JsonNode m : chat.path("messages")) {
            String who = "USER".equals(m.path("role").asString("")) ? "You" : "Lumen";
            b.append("### ").append(who).append(" · ").append(m.path("createdAt").asString("")).append("\n\n");
            String status = m.path("status").asString("COMPLETE");
            if (!"COMPLETE".equals(status)) b.append("_(").append(status.toLowerCase()).append(")_\n\n");
            b.append(m.path("content").asString("").strip()).append("\n\n");
        }
        return b.toString();
    }

    /** {@code 001 Title.md}: the number keeps names unique and in order. */
    private static String numbered(int n, String title) {
        return String.format("%03d ", n) + PageFileName.of(title, "md");
    }

    private interface Row {
        String json(UUID id);
    }

    private static void list(Writer w, String key, List<UUID> ids, Row row) throws IOException {
        w.write(",\"" + key + "\":[");
        boolean first = true;
        for (UUID id : ids) {
            String r = row.json(id);
            if ("null".equals(r)) continue; // deleted while the zip was written
            if (!first) w.write(',');
            w.write(r);
            w.flush();
            first = false;
        }
        w.write(']');
    }

    private List<UUID> ids(String sql, UUID userId) {
        return jdbc.queryForList(sql, UUID.class, userId);
    }

    private String one(String sql, Object... args) {
        List<String> r = jdbc.queryForList(sql, String.class, args);
        return r.isEmpty() || r.getFirst() == null ? "null" : r.getFirst();
    }
}

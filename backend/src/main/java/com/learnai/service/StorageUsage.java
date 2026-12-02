package com.learnai.service;

import com.learnai.config.AppProperties;
import com.learnai.config.PagesProperties;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.PageDocRepository;
import com.learnai.repository.PageVersionRepository;

import java.util.UUID;

/**
 * The one place that sums an account's storage: files (documents plus images, one shared quota) and page text
 * (pages plus versions, its own quota). Used by the quota checks and by {@code GET /api/users/me/usage}.
 */
public final class StorageUsage {

    private StorageUsage() {
    }

    public static long fileBytes(DocumentRepository documents, ImageRepository images, UUID userId) {
        return documents.totalBytes(userId) + images.totalBytes(userId);
    }

    public static long fileQuotaBytes(AppProperties props) {
        return props.userStorageQuotaMb() * 1024L * 1024L;
    }

    public static long pageTextBytes(PageDocRepository pages, PageVersionRepository versions, UUID userId) {
        return pages.sumContentBytes(userId) + versions.sumContentBytes(userId);
    }

    public static long pageTextQuotaBytes(PagesProperties limits) {
        return limits.quotaBytes();
    }
}

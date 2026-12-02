package com.learnai.service;

import com.learnai.dto.response.UsageDto;

import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/** "Your data": what an account uses, and all of it as one zip. */
public interface AccountDataService {

    UsageDto usage(UUID userId);

    /** {@code lumen-export-YYYY-MM-DD.zip}, the date in the account's time zone. */
    String exportFilename(UUID userId);

    /**
     * Writes the zip entry by entry to {@code out} (never the whole zip in memory): {@code data.json}, each chat and
     * page as Markdown, and a README. Only the caller's rows; never a password hash, token or provider key.
     */
    void export(UUID userId, OutputStream out) throws IOException;
}

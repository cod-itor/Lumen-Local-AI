package com.learnai.util;

import java.text.BreakIterator;
import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

/** The file name of an exported page (API_CONTRACT §6.13 "File name"). */
public final class PageFileName {

    static final int MAX_CHARS = 80;
    static final String UNTITLED = "Untitled page";
    private static final char COENG = '្';
    private static final Pattern FORBIDDEN = Pattern.compile("[/\\\\:*?\"<>|\\p{Cc}\\u200B-\\u200D]");

    private PageFileName() {
    }

    /** {@code ext} without the dot: {@code md} or {@code docx}. */
    public static String of(String title, String ext) {
        String s = title == null ? "" : Normalizer.normalize(title, Normalizer.Form.NFC);
        s = FORBIDDEN.matcher(s).replaceAll("").strip();
        while (s.startsWith(".")) s = s.substring(1).strip();
        s = cut(s).strip();
        return (s.isEmpty() ? UNTITLED : s) + "." + ext;
    }

    /** At most 80 code points, cut at a grapheme cluster boundary and never right after the Khmer coeng sign. */
    static String cut(String s) {
        if (s.codePointCount(0, s.length()) <= MAX_CHARS) return s;
        BreakIterator it = BreakIterator.getCharacterInstance(Locale.ROOT);
        it.setText(s);
        int best = 0;
        for (int b = it.next(); b != BreakIterator.DONE; b = it.next()) {
            if (s.codePointCount(0, b) > MAX_CHARS) break;
            if (s.charAt(b - 1) != COENG) best = b;
        }
        return s.substring(0, best);
    }
}

package com.learnai.service.impl;

/** Test access to the package-private custom-instruction check. */
public final class SettingsServiceImplAccess {

    private SettingsServiceImplAccess() {
    }

    public static String instruction(String field, String text) {
        return SettingsServiceImpl.instruction(field, text);
    }
}

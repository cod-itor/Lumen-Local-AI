package com.learnai.service.impl;

import com.learnai.dto.request.UpdateSettingsRequest;
import com.learnai.dto.response.SettingsDto;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.GuardProfile;
import com.learnai.exception.ApiException;
import com.learnai.mapper.UserMapper;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.repository.UserRepository;
import com.learnai.repository.UserSettingsRepository;
import com.learnai.service.ProviderService;
import com.learnai.service.SettingsService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class SettingsServiceImpl implements SettingsService {

    private final UserSettingsRepository settingsRepo;
    private final UserRepository users;
    private final UserMapper mapper;
    private final ModelProviderRepository providers;
    private final ProviderService providerService;

    @Override
    @Transactional
    public SettingsDto get(UUID userId) {
        return mapper.toDto(load(userId), defaultProviderId(userId));
    }

    @Override
    @Transactional
    public SettingsDto update(UUID userId, UpdateSettingsRequest r) {
        // The default first: setDefault waits for the user's provider lock, and no user_settings row is locked yet.
        if (r.defaultProviderId() != null) {
            providers.findByIdAndUserId(r.defaultProviderId(), userId).orElseThrow(
                    () -> ApiException.validation("defaultProviderId", "defaultProviderId must be one of your providers"));
            providerService.setDefault(userId, r.defaultProviderId()); // refuses HOST while host chat is off
        }
        UserSettings s = load(userId);
        if (r.theme() != null) s.setTheme(r.theme());
        if (r.uiLanguage() != null) s.setUiLanguage(r.uiLanguage());
        if (r.outputLanguage() != null) s.setOutputLanguage(r.outputLanguage());
        if (r.answerLength() != null) s.setAnswerLength(r.answerLength());
        if (r.temperature() != null) {
            s.setTemperature(r.temperature().map(t -> BigDecimal.valueOf(t).setScale(2, RoundingMode.HALF_UP)).orElse(null));
        }
        if (r.askBeforeSearch() != null) s.setAskBeforeSearch(r.askBeforeSearch());
        if (r.guardProfile() != null) s.setGuardProfile(GuardProfile.valueOf(r.guardProfile()));
        if (r.timezone() != null) {
            if (!AuthServiceImpl.validZone(r.timezone())) throw ApiException.validation("timezone", "timezone is not a valid IANA zone");
            s.setTimezone(r.timezone());
        }
        if (r.showSpeedStats() != null) s.setShowSpeedStats(r.showSpeedStats());
        if (r.aboutMe() != null) s.setAboutMe(instruction("aboutMe", r.aboutMe()));
        if (r.howToAnswer() != null) s.setHowToAnswer(instruction("howToAnswer", r.howToAnswer()));
        return mapper.toDto(s, defaultProviderId(userId));
    }

    static final int MAX_INSTRUCTION_CHARS = 1500;

    /** A custom-instruction text as stored: trimmed, blank = null; at most 1500 characters, no NUL. */
    static String instruction(String field, String text) {
        String t = text.strip();
        if (t.isEmpty()) return null;
        if (t.indexOf('\0') >= 0) throw ApiException.validation(field, field + " contains an invalid character");
        if (t.codePointCount(0, t.length()) > MAX_INSTRUCTION_CHARS) {
            throw ApiException.validation(field, field + " must be at most " + MAX_INSTRUCTION_CHARS + " characters");
        }
        return t;
    }

    private UserSettings load(UUID userId) {
        return settingsRepo.findById(userId).orElseGet(() -> settingsRepo.save(UserSettings.builder()
                .user(users.findById(userId).orElseThrow(ApiException::unauthenticated)).build()));
    }

    private UUID defaultProviderId(UUID userId) {
        return providers.findByUserIdAndDefaultProviderTrue(userId).map(ModelProvider::getId).orElse(null);
    }
}

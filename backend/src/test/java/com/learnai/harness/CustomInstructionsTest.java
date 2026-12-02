package com.learnai.harness;

import com.learnai.entity.HarnessTurn;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.Task;
import com.learnai.exception.ApiException;
import com.learnai.repository.UserSettingsRepository;
import com.learnai.service.impl.SettingsServiceImplAccess;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

import java.util.Optional;
import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Custom instructions: stored trimmed (blank = cleared, at most 1500 characters) and sent to prepare as `user.customInstructions`. */
class CustomInstructionsTest {

    private static final UUID USER = UUID.randomUUID();

    private JsonNode prepareUser(Task task, String aboutMe, String howToAnswer) {
        UserSettingsRepository repo = mock(UserSettingsRepository.class);
        when(repo.findById(USER)).thenReturn(Optional.of(UserSettings.builder().userId(USER)
                .aboutMe(aboutMe).howToAnswer(howToAnswer).build()));
        HarnessTurn t = HarnessTurn.builder().userId(USER).task(task).request(JSON.createObjectNode()).build();
        return new TurnContext(repo, JSON, props()).prepareUser(t);
    }

    @Test
    void prepareGetsBothTexts() {
        JsonNode u = prepareUser(Task.MESSAGE, "I am a grade 10 student.", null);
        assertThat(u.path("customInstructions").path("aboutMe").asString()).isEqualTo("I am a grade 10 student.");
        assertThat(u.path("customInstructions").get("howToAnswer").isNull()).isTrue();
        assertThat(u.path("timezone").isString()).isTrue();
    }

    @Test
    void nullWhenNoneAndForAModelTestCase() {
        assertThat(prepareUser(Task.MESSAGE, null, null).get("customInstructions").isNull()).isTrue();
        assertThat(prepareUser(Task.EVAL_CASE, "me", "short").get("customInstructions").isNull()).isTrue();
    }

    @Test
    void storedTextIsTrimmedBlankClearsAndTheLimitCountsCharacters() {
        assertThat(SettingsServiceImplAccess.instruction("aboutMe", "  hi  ")).isEqualTo("hi");
        assertThat(SettingsServiceImplAccess.instruction("aboutMe", " \n ")).isNull();
        String khmer = "ក".repeat(1500);
        assertThat(SettingsServiceImplAccess.instruction("howToAnswer", khmer)).isEqualTo(khmer);
        String emoji = "😀".repeat(1500); // 3000 UTF-16 units, 1500 characters
        assertThat(SettingsServiceImplAccess.instruction("howToAnswer", emoji)).isEqualTo(emoji);
        assertThatThrownBy(() -> SettingsServiceImplAccess.instruction("howToAnswer", "a".repeat(1501)))
                .isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> SettingsServiceImplAccess.instruction("aboutMe", "a\0b"))
                .isInstanceOf(ApiException.class);
    }
}

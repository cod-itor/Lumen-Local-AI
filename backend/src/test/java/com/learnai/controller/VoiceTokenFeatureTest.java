package com.learnai.controller;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.entity.enums.Role;
import com.learnai.security.CurrentUser;
import com.learnai.voice.VoiceTokens;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

/** POST /api/voice/token: no token (so no voice socket) while voice input is off. */
class VoiceTokenFeatureTest {

    private final VoiceTokens tokens = mock(VoiceTokens.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final VoiceController controller = new VoiceController(tokens, ai, new AiFeatures(ai));
    private final CurrentUser user = new CurrentUser(UUID.randomUUID(), Role.USER);

    @Test
    void refusedWhileVoiceIsOff() {
        answers(ai, caps("""
                {"voice":false,"voiceKhmer":false}"""));
        assertUnavailable(catchThrowable(() -> controller.token(user)), "voice",
                "Voice input is not installed on this computer. Run ./setup.sh and tick Voice input, English.");
        verifyNoInteractions(tokens);
    }

    @Test
    void issuedWhileVoiceIsOn() {
        answers(ai, caps("""
                {"voice":true,"voiceKhmer":false}"""));
        VoiceController real = new VoiceController(new VoiceTokens(), ai, new AiFeatures(ai));
        assertThat(real.token(user).token()).hasSize(43);
    }
}

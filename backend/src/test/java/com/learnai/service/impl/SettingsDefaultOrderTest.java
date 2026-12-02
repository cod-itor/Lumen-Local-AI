package com.learnai.service.impl;

import com.learnai.dto.request.UpdateSettingsRequest;
import com.learnai.entity.ModelProvider;
import com.learnai.entity.UserSettings;
import com.learnai.entity.enums.Theme;
import com.learnai.mapper.UserMapper;
import com.learnai.repository.ModelProviderRepository;
import com.learnai.repository.UserRepository;
import com.learnai.repository.UserSettingsRepository;
import com.learnai.service.ProviderService;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * PATCH /api/settings changes the default before it loads (and later writes) the user_settings row, so that row is
 * never locked while setDefault waits for the user's provider lock.
 */
class SettingsDefaultOrderTest {

    private static final UUID USER = UUID.randomUUID();

    private final UserSettingsRepository settingsRepo = mock(UserSettingsRepository.class);
    private final ModelProviderRepository providers = mock(ModelProviderRepository.class);
    private final ProviderService providerService = mock(ProviderService.class);
    private final SettingsServiceImpl service = new SettingsServiceImpl(settingsRepo, mock(UserRepository.class),
            mock(UserMapper.class), providers, providerService);

    @Test
    void theDefaultIsChangedBeforeTheSettingsRowIsLoaded() {
        UUID provider = UUID.randomUUID();
        UserSettings settings = UserSettings.builder().build();
        when(providers.findByIdAndUserId(provider, USER))
                .thenReturn(Optional.of(ModelProvider.builder().id(provider).userId(USER).build()));
        when(settingsRepo.findById(USER)).thenReturn(Optional.of(settings));

        service.update(USER, new UpdateSettingsRequest(Theme.LIGHT, null, null, null, null, null, null, null, null,
                provider, null, null));

        InOrder order = inOrder(providerService, settingsRepo);
        order.verify(providerService).setDefault(USER, provider);
        order.verify(settingsRepo).findById(USER);
        assertThat(settings.getTheme()).isEqualTo(Theme.LIGHT);
    }
}

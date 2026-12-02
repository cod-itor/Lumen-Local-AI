package com.learnai.ratelimit;

import com.learnai.controller.UserController;
import com.learnai.entity.enums.Role;
import com.learnai.exception.ApiException;
import com.learnai.security.CurrentUser;
import jakarta.servlet.DispatcherType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.method.HandlerMethod;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

/**
 * QA: a streaming answer (the account export, an SSE turn) is dispatched again as ASYNC when it finishes, with the
 * same signed-in user; that dispatch took a second token and cut the export off. One request = one token.
 */
class RateLimitDispatchTest {

    private final RateLimitInterceptor interceptor = new RateLimitInterceptor(new RateLimiter());

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static MockHttpServletRequest request(DispatcherType type) {
        MockHttpServletRequest r = new MockHttpServletRequest("GET", "/api/users/me/export");
        r.setDispatcherType(type);
        return r;
    }

    @Test
    void anExportIsCountedOnceAcrossItsAsyncDispatch() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                new CurrentUser(UUID.randomUUID(), Role.USER), null, List.of()));
        HandlerMethod export = new HandlerMethod(mock(UserController.class),
                UserController.class.getMethod("export", CurrentUser.class));
        MockHttpServletResponse res = new MockHttpServletResponse();

        assertThat(interceptor.preHandle(request(DispatcherType.REQUEST), res, export)).isTrue();
        assertThat(interceptor.preHandle(request(DispatcherType.ASYNC), res, export)).isTrue();
        assertThat(interceptor.preHandle(request(DispatcherType.ERROR), res, export)).isTrue();
        // The bucket (1 per hour) is still enforced for the next export.
        assertThatThrownBy(() -> interceptor.preHandle(request(DispatcherType.REQUEST), res, export))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getCode()).isEqualTo("RATE_LIMITED"));
    }
}

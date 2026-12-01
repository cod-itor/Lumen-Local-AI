package com.learnai.service;

import com.learnai.dto.request.UpdateRulesRequest;
import com.learnai.dto.response.RulesDto;

import java.util.UUID;

public interface RulesService {

    RulesDto get(UUID userId);

    RulesDto update(UUID userId, UpdateRulesRequest req);
}

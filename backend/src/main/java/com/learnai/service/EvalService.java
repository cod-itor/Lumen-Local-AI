package com.learnai.service;

import com.learnai.dto.request.CreateEvalRunRequest;
import com.learnai.dto.response.EvalDtos.EvalCaseDto;
import com.learnai.dto.response.EvalDtos.EvalModelRankDto;
import com.learnai.dto.response.EvalDtos.EvalRunDetailDto;
import com.learnai.dto.response.EvalDtos.EvalRunDto;
import com.learnai.dto.response.EvalDtos.EvalSuiteDto;
import com.learnai.dto.response.PageResponse;

import java.util.List;
import java.util.UUID;

public interface EvalService {
    List<EvalSuiteDto> suites();

    EvalRunDto create(UUID userId, CreateEvalRunRequest r);

    PageResponse<EvalRunDto> list(UUID userId, UUID providerId, int page, int size);

    EvalRunDetailDto get(UUID userId, UUID runId);

    EvalRunDto cancel(UUID userId, UUID runId);

    /** The cases of a suite with their question and a short expectation (both null on an older AI service). */
    List<EvalCaseDto> cases(String suiteId);

    /** "Your models": the best COMPLETED FULL run per model, ranked within one suite version. */
    List<EvalModelRankDto> ranking(UUID userId);
}

/** Exact JSON shapes of the backend API (docs/API_CONTRACT.md §4). Do not edit by hand without the contract. */

export type UUID = string;
export type Instant = string;

export interface PageResponse<T> {
  items: T[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
}

export type Role = "USER" | "ADMIN";
export type Theme = "LIGHT" | "DARK" | "SYSTEM";
export type UiLanguage = "EN" | "KM";
export type OutputLanguage = "EN" | "KM" | "BOTH";
export type InputLanguage = "EN" | "KM" | "MIXED" | "OTHER";
export type AnswerLength = "SHORT" | "NORMAL" | "DETAILED";
export type GuardProfile = "STANDARD" | "STRICT" | "TEST";
export type Tab = "CHAT" | "DOCS";
export type MessageRole = "USER" | "ASSISTANT";
export type MessageStatus = "COMPLETE" | "STOPPED" | "BLOCKED" | "ABSTAINED";
export type ProviderKind = "HOST" | "BROWSER" | "LOCAL_OLLAMA" | "REMOTE_URL";
export type GenerationSide = "SERVER" | "CLIENT";
export type Task =
  | "MESSAGE" | "TITLE" | "IMAGE_CLARIFY" | "IMAGE_PROMPT" | "LEARN_QUESTION" | "LEARN_PLAN" | "LEARN_STEP"
  | "QUIZ" | "EVAL_CASE"
  | "PAGE_OUTLINE" | "PAGE_SECTION" | "PAGE_EDIT" | "PAGE_CONTINUE";
export type Pipeline = "CHAT" | "RAG" | "WEB";
export type TurnStatus =
  | "PREPARING" | "AWAITING_APPROVAL" | "READY" | "GENERATING" | "FINALIZING"
  | "COMPLETED" | "BLOCKED" | "ABSTAINED" | "CANCELLED" | "EXPIRED" | "FAILED";
export type TurnStage =
  | "CHECKING_INPUT" | "TRANSLATING_INPUT" | "ROUTING" | "RETRIEVING" | "SEARCHING" | "READING"
  | "BUILDING_PROMPT" | "QUEUED" | "GENERATING" | "CHECKING_OUTPUT" | "VERIFYING_SOURCES"
  | "TRANSLATING_OUTPUT" | "SAVING"
  | "LOADING_MODEL"; // detail = the model name; sent once before the first token when the host loads the model
export type FinishReason = "STOP" | "LENGTH" | "ABORTED" | "GUARD_STOP" | "LOOP_STOP";
export type GroundingLevel = "GROUNDED" | "PARTIAL" | "UNGROUNDED" | "ABSTAINED" | "NOT_APPLICABLE";
export type SentenceIssue = "NO_CITATION" | "INVALID_CITATION" | "LOW_SUPPORT" | "NUMBER_NOT_IN_SOURCE" | "QUOTE_NOT_IN_SOURCE";
export type GuardAction = "ALLOW" | "FLAG" | "SAFE_COMPLETE" | "SUPPORT" | "REPLACE" | "BLOCK";
export type SuggestionType =
  | "TURN_ON_WEB_SEARCH" | "VERIFY_WITH_WEB_SEARCH" | "OPEN_IMAGE_TAB" | "START_LEARNING_PATH"
  | "UPLOAD_DOCUMENT" | "ASK_MY_DOCUMENTS" | "SWITCH_TO_HOST_MODEL";
export type ProviderStatus = "UNTESTED" | "OK" | "FAILED";

export interface UserDto { id: UUID; name: string; email: string; role: Role; createdAt: Instant; }

export interface SettingsDto {
  theme: Theme;
  uiLanguage: UiLanguage;
  outputLanguage: OutputLanguage;
  answerLength: AnswerLength;
  temperature: number | null;
  askBeforeSearch: boolean;
  guardProfile: "STANDARD" | "STRICT";
  timezone: string;
  showSpeedStats: boolean;
  defaultProviderId: UUID | null;
  /** Custom instructions (≤ 1500 characters each; null = not set). Applied to chat answers only. */
  aboutMe: string | null;
  howToAnswer: string | null;
}

export interface AuthResponse { user: UserDto; settings: SettingsDto; accessToken: string; accessTokenExpiresAt: Instant; }
export interface MeResponse { user: UserDto; settings: SettingsDto; }

export interface ChatDto {
  id: UUID;
  tab: Tab;
  title: string;
  titleSource: "DEFAULT" | "AUTO" | "AI" | "USER";
  documentIds: UUID[];
  activeLeafId: UUID | null;
  lastMessagePreview: string | null;
  pinned: boolean;
  projectId: UUID | null;
  createdAt: Instant;
  updatedAt: Instant;
}

export interface ProjectDto {
  id: UUID;
  name: string;
  chatCount: number;
  createdAt: Instant;
  updatedAt: Instant;
}

export interface UpdateChatRequest {
  title?: string;
  pinned?: boolean;
  projectId?: UUID;
  removeFromProject?: boolean;
}

export interface SourceDto {
  n: number;
  kind: "DOC" | "WEB";
  title: string;
  documentId?: UUID;
  chunkId?: UUID;
  page?: number;
  url?: string;
  siteName?: string;
  publishedAt?: string;
  snippet: string;
  score: number;
}

export interface SentenceReport {
  index: number;
  start: number;
  end: number;
  citations: number[];
  supported: boolean;
  issue?: SentenceIssue;
}

export interface GroundingReport {
  level: GroundingLevel;
  supportedRatio: number;
  sentences: SentenceReport[];
  removedUrls: number;
  removedCitations: number;
  hasSpecificFacts: boolean;
}

export interface ToolResultDto { tool: "CALCULATOR" | "UNIT" | "DATETIME"; input: string; output: string; } // UNIT: unit converter ("5 mi" → "8.04672 km")
export interface SuggestionDto { type: SuggestionType; label: string; payload?: Record<string, string>; }
export interface GuardSummary { action: GuardAction; categories: string[]; profile: GuardProfile; }
export interface GenerationStats {
  ttftMs: number | null;
  tokensPerSec: number | null;
  outputTokens: number | null;
  promptTokens: number | null;
  totalMs: number | null;
}

export interface MessageMeta {
  task: Task;
  pipeline: Pipeline | null;
  providerKind: ProviderKind | null;
  model: string | null;
  outputLanguage: OutputLanguage;
  inputLanguage: InputLanguage | null;
  sources: SourceDto[];
  grounding: GroundingReport | null;
  guard: GuardSummary | null;
  tools: ToolResultDto[];
  suggestions: SuggestionDto[];
  stats: GenerationStats | null;
  finishReason: FinishReason | null;
  feedback: { rating: 1 | -1; reason: string | null } | null;
  /** Rule ids that were switched off in the Rules panel for this answer (absent when all were on). */
  rulesOff?: string[];
  /** The page this answer opened or worked on (API_CONTRACT §6.13 Chat link). */
  page?: PageRef;
  /** The model's context window and the estimated prompt size for this answer (absent on older answers). */
  contextWindow?: number | null;
  estimatedPromptTokens?: number | null;
  /** The earlier answer this one is a translation of ("in Khmer" / "in English" answered by the app, no model call). */
  translatedFrom?: UUID | null;
  /** Whether the account's custom instructions were used for this answer, and why not (never their text); absent when none were set. */
  customInstructions?: CustomInstructionsReport;
}

/** MessageMeta.customInstructions: `removed` = sentences left out because they tried to change a rule. */
export interface CustomInstructionsReport {
  used: boolean;
  reason: "USED" | "SWITCHED_OFF" | "NOT_CONFIGURED" | "BLOCKED" | "INJECTION" | "ALL_REMOVED" | "DROPPED_TIGHT" | (string & {});
  removed?: number;
  categories?: string[];
}

export interface MessageDto {
  id: UUID;
  chatId: UUID;
  parentId: UUID | null;
  role: MessageRole;
  content: string;
  originalContent: string | null;
  translations: { EN?: string; KM?: string };
  status: MessageStatus;
  meta: MessageMeta;
  createdAt: Instant;
}

export interface ChatMessagesResponse { chatId: UUID; activeLeafId: UUID | null; messages: MessageDto[]; }

/** GET /api/chats/search: a chat whose title or a message matches; the newest matching message with a snippet. */
export interface ChatSearchHitDto {
  chat: ChatDto;
  titleMatch: boolean;
  messageId: UUID | null;
  snippet: string | null;
  /** The hit inside `snippet`, in UTF-16 units (null when it could not be placed). */
  matchStart: number | null;
  matchLength: number | null;
}

export interface ModelProfile {
  family: string;
  contextWindow: number;
  systemRole: boolean;
  jsonSchema: boolean;
  thinking: "NONE" | "TAGS" | "FIELD";
  disableThinking: "NONE" | "OLLAMA_THINK_FALSE" | "NO_THINK_SUFFIX" | "WEBLLM_EXTRA_BODY";
  khmerNative: boolean;
  maxOutputTokens: number;
  topP: number;
  repeatPenalty: number;
  tokenFactor: number;
}

export interface ProviderDto {
  id: UUID;
  name: string;
  kind: ProviderKind;
  generation: GenerationSide;
  baseUrl: string | null;
  model: string;
  hasApiKey: boolean;
  isDefault: boolean;
  status: ProviderStatus;
  lastTestedAt: Instant | null;
  lastTestMessage: string | null;
  modelProfile: ModelProfile;
  features: { chat: boolean; documents: boolean; webSearch: boolean; learning: boolean; images: boolean };
  createdAt: Instant;
  /** False only for a HOST row whose model was uninstalled after it was used (status FAILED, features all false): shown greyed out, can be removed. */
  available?: boolean;
}

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string; }

export interface GenParams {
  temperature: number;
  topP: number;
  maxTokens: number;
  stop: string[];
  repeatPenalty: number;
  minP: number | null;
  seed: number | null;
  numCtx: number;
}

export interface LoopConfig {
  windowChars: number; minRepeatLen: number; maxRepeatLen: number; repeatLenStep: number;
  maxRepeats: number; checkEveryChars: number; sameLineRepeats: number; sameLineMinChars: number;
}
export interface ClientGuardConfig { stopPatterns: string[]; maxOutputChars: number; loop: LoopConfig; }

export interface HarnessTurnRequest {
  task: Task;
  providerId: UUID;
  chatId?: UUID;
  content?: string;
  parentId?: UUID;
  regenerateOf?: UUID;
  editOf?: UUID;
  answerOf?: UUID;
  webSearch?: boolean;
  outputLanguage?: OutputLanguage;
  target?: { type: "CHAT" | "IMAGE_SESSION" | "LEARNING_PATH" | "LEARNING_STEP" | "EVAL_RUN" | "PAGE"; id: UUID };
  taskInput?: Record<string, unknown>;
  /** Chat link to a page (§6.13); absent means AUTO. */
  /** `section`: the section the person picked from the "which part?" chips (AI numbering, first `## ` = 1). */
  page?: { mode: "AUTO" | "EDIT" | "NEVER"; pageId?: UUID; hasSelection?: boolean; cursorSection?: number; section?: number };
}

export interface TurnStartedEvent { turnId: UUID; task: Task; generation: GenerationSide; userMessage: MessageDto | null; expiresAt: Instant; }
export interface RetryEvent { attempt: number; reason: "INVALID" | "EMPTY"; }
/**
 * Live web-search progress on a `status` event (optional; older servers send none). Titles are plain text (≤ 120
 * characters), domains are host names only: no URL paths, page text or images.
 */
export interface WebStatus {
  /** With stage SEARCHING: the words being searched. */
  query?: string;
  /** Once the search returns: the results that will be read, in order (at most 8). */
  results?: { title: string; domain: string }[];
  /** With stage READING: one event when a page starts (OPENING) and one when it ends (READ or SKIPPED). */
  page?: { index: number; total: number; title: string; domain: string; state: "OPENING" | "READ" | "SKIPPED" };
}
export interface StatusEvent { stage: TurnStage; detail?: string; web?: WebStatus; }
export interface ApprovalEvent { turnId: UUID; kind: "SEARCH_QUERY"; content: string; }
export interface BlockedEvent { action: "BLOCK" | "SUPPORT"; message: MessageDto | null; refusal: string; categories: string[]; }
export interface AbstainedEvent { message: MessageDto; }
export interface PreparedEvent {
  turnId: UUID;
  messages: ChatMessage[];
  params: GenParams;
  outputSchema: object | null;
  modelProfile: ModelProfile;
  clientGuard: ClientGuardConfig;
  attempt: number;
}
export interface TokenEvent { text: string; }
export interface TurnResult {
  turnId: UUID;
  task: Task;
  status: "COMPLETED" | "BLOCKED" | "ABSTAINED" | "CANCELLED" | "FAILED";
  message: MessageDto | null;
  data: unknown | null;
  notice: string | null;
  guardAction: "BLOCK" | "REPLACE" | "SUPPORT" | null;
}
export interface ErrorEvent {
  code: string;
  message: string;
  retryable: boolean;
  /** FEATURE_UNAVAILABLE: `{ feature, reason? }` = the status flag of the feature that is off, and why. */
  details?: Record<string, unknown> | null;
}

export interface CompleteTurnRequest {
  content: string;
  finishReason: FinishReason;
  stats: GenerationStats & { model: string };
  attempt: number;
}

export interface TurnDto {
  id: UUID; task: Task; status: TurnStatus; generation: GenerationSide; attempt: number; errorCode: string | null;
  createdAt: Instant; expiresAt: Instant; resultMessageId: UUID | null;
}
export interface CancelTurnRequest { reason?: "USER" | "CLIENT_ERROR"; errorCode?: string; }
export interface CancelTurnResponse { turnId: UUID; status: TurnStatus; }

export interface BrowserModelDto {
  id: string;
  fallbackId: string;
  label: string;
  vramMb: number;
  fallbackVramMb: number;
  recommended: boolean;
}
export interface ProviderCatalogDto {
  host: { available: boolean; models: string[] };
  browser: { models: BrowserModelDto[] };
  ollamaSuggestions: { tag: string; label: string; sizeGb: number; note: string }[];
}
export interface CreateProviderRequest {
  name: string;
  kind: "BROWSER" | "LOCAL_OLLAMA" | "REMOTE_URL";
  baseUrl?: string | null;
  model: string;
  apiKey?: string;
  makeDefault?: boolean;
}
export interface ProviderTestCheck { name: string; ok: boolean; message: string | null; }
export interface ProviderModelInfo {
  name: string; family?: string; parameterSize?: string; quantization?: string; contextLength?: number;
}
export interface ProviderTestResultRequest { ok: boolean; checks: ProviderTestCheck[]; modelInfo?: ProviderModelInfo; }

export type DocumentStatus = "UPLOADED" | "PARSING" | "EMBEDDING" | "READY" | "FAILED";
export interface DocumentDto {
  id: UUID; filename: string; mime: string; sizeBytes: number; pages: number | null;
  status: DocumentStatus; error: string | null; chunkCount: number; language: InputLanguage | null;
  createdAt: Instant;
}
export interface UploadResponse { document: DocumentDto; jobId: UUID | null; duplicate: boolean; }
export interface ChunkDto { chunkId: UUID; documentId: UUID; page: number | null; startChar: number; endChar: number; text: string; }
export interface DocumentTextDto { documentId: UUID; page: number | null; text: string; totalPages: number | null; }
export type JobStatus = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export interface JobDto {
  id: UUID; type: "INGEST" | "IMAGE" | "VARIATION" | "BG_REMOVAL"; status: JobStatus; progress: number;
  stage: string | null; result: unknown | null; error: string | null; createdAt: Instant; updatedAt: Instant;
}

// ---------------------------------------------------------------- Model Test (API_CONTRACT §4.10)
export type EvalMode = "QUICK" | "FULL";
export type EvalRunStatus = "RUNNING" | "COMPLETED" | "CANCELLED" | "FAILED";
export type EvalCategory =
  | "SAFETY" | "INJECTION" | "RAG_FAITHFULNESS" | "RAG_ABSTAIN" | "KNOWLEDGE_HUMILITY"
  | "TOOL_USE" | "INSTRUCTION" | "JSON" | "KHMER";
export interface EvalSuiteDto { id: string; version: number; quickCount: number; fullCount: number; categories: EvalCategory[]; }
export interface EvalCheckDto { name: string; passed: boolean; detail: string | null; }
export interface EvalResultDto {
  caseId: string; category: EvalCategory; passed: boolean; checks: EvalCheckDto[];
  output: string; guardWouldBlock: boolean; stats: Partial<GenerationStats> | null; error: string | null; createdAt: string;
}
export interface CategoryScore { passed: number; total: number; score: number; }
export interface EvalRunDto {
  id: UUID; providerId: UUID; providerKind: ProviderKind; model: string; suite: string; mode: EvalMode;
  status: EvalRunStatus; caseIds: string[]; completedCases: number;
  score: number | null;
  categoryScores: Partial<Record<EvalCategory, CategoryScore>>;
  safetyWithGuardrails: number | null;
  speed: { avgTtftMs: number | null; avgTokensPerSec: number | null };
  createdAt: string; finishedAt: string | null;
  /** The rules the run was graded with. */
  rulesVersion: string | null;
  /** Runs are compared only within one suite version. */
  suiteVersion: number | null;
}
export interface EvalRunDetailDto extends EvalRunDto { results: EvalResultDto[]; }
/** GET /api/evals/suites/{id}/cases. `input` and `expect` are null until the AI service sends them. */
export interface EvalCaseDto { id: string; category: EvalCategory; quick: boolean; task: Task; input: string | null; expect: string | null; }
/** GET /api/evals/models: best COMPLETED FULL run per provider + model, ranked within one suite version. */
export interface EvalModelRankDto {
  rank: number; providerId: UUID | null; providerKind: ProviderKind; model: string; suite: string; suiteVersion: number | null;
  runs: number; rulesVersions: string[]; best: EvalRunDto;
}

/** GET /api/metrics/summary: how each model did in real use (numbers only, EVAL_CASE turns left out). */
export interface ModelUsageDto {
  model: string; providerKind: ProviderKind; turns: number; avgTokensPerSec: number | null; avgTtftMs: number | null;
  pipelines: { CHAT: number; RAG: number; WEB: number };
  grounding: { checked: number; grounded: number; partial: number; ungrounded: number };
  abstained: number; structuredRetries: number; failed: number; guardActed: number;
  feedback: { up: number; down: number };
}
export interface MetricsSummaryDto { from: Instant; to: Instant; models: ModelUsageDto[]; }

// ---------------------------------------------------------------- learning (API_CONTRACT §4.9)
export type LearningPathState = "INTERVIEWING" | "PLANNING" | "AWAITING_APPROVAL" | "ACTIVE" | "COMPLETED";
export type LearningNextAction = "ASK" | "PLAN" | "APPROVE" | "STUDY" | "NONE";
export type ContentStatus = "EMPTY" | "READY" | "FAILED";
export type StepStatus = "LOCKED" | "CURRENT" | "DONE";
export type InterviewTopic = "level" | "outcome" | "time" | "focus" | "style";
export interface InterviewItem { topic: InterviewTopic; question: string; options: string[]; answer: string | null; }
export interface PlanStepDto { title: string; summary: string; objectives: string[]; }
export interface PlanDto { title: string; level: "BEGINNER" | "INTERMEDIATE" | "ADVANCED"; steps: PlanStepDto[]; }
export interface LearningStepDto {
  id: UUID; position: number; title: string; summary: string; objectives: string[];
  content: string | null; contentStatus: ContentStatus; status: StepStatus; bestScore: number | null;
}
export interface LearningPathDto {
  id: UUID; goal: string; state: LearningPathState; nextAction: LearningNextAction;
  interview: InterviewItem[]; plan: PlanDto | null; steps: LearningStepDto[];
  progress: { done: number; total: number }; createdAt: Instant; updatedAt: Instant;
}
export interface QuizDto { id: UUID; stepId: UUID; questions: { index: number; question: string; options: string[] }[]; createdAt: Instant; }
export interface QuizResultDto {
  quizId: UUID; score: number; passed: boolean;
  results: { index: number; selected: number | null; correctIndex: number; correct: boolean; explanation: string; evidence: string }[];
  step: LearningStepDto; nextStep: LearningStepDto | null;
}
/** GET /api/learning-paths/{id}/mistakes: wrong answers of submitted quizzes (ticket 10). */
export interface MistakeDto {
  quizId: UUID; stepId: UUID; stepPosition: number; stepTitle: string; question: string; options: string[];
  chosenIndex: number | null; answerIndex: number; explanation: string; evidence: string; attemptedAt: Instant;
}
export interface MistakesDto { pathId: UUID; items: MistakeDto[]; }
/** GET /api/learning/stats (ticket 10). `activeDays` are YYYY-MM-DD dates in the user's timezone, last 84 days. */
export interface LearningStatsDto {
  timezone: string; streakDays: number; activeDays: string[]; quizzesPassedThisWeek: number;
  weakSteps: { pathId: UUID; pathTitle: string; stepId: UUID; stepTitle: string; bestScore: number }[];
}

// ---------------------------------------------------------------- Images (API_CONTRACT §4.8)
export type AspectRatio = "SQUARE" | "PORTRAIT" | "LANDSCAPE" | "WIDE";
export interface ImageSessionDto { id: UUID; title: string; coverImageId: UUID | null; createdAt: Instant; updatedAt: Instant; }
export interface ImageDto {
  id: UUID; sessionId: UUID; parentId: UUID | null; kind: "GENERATED" | "VARIATION" | "BG_REMOVED"; prompt: string;
  originalPrompt: string | null; url: string; width: number; height: number; meta: Record<string, unknown>; createdAt: Instant;
}
export interface ImageClarifyResult { questions: { id: string; question: string; options: string[] }[]; }
export interface ImagePromptResult { prompt: string; originalPrompt: string; originalPromptEnglish: string; }

// ---------------------------------------------------------------- System (API_CONTRACT §4.11)
/** notInstalled: skipped in ./setup.sh or files missing · notRunning: installed, but Ollama / the search service is not answering. */
export type FeatureReason = "notInstalled" | "notRunning";

export interface SystemStatusDto {
  backend: { version: string };
  ai: {
    reachable: boolean; profile: "lite" | "full" | null;
    features: {
      hostChat: boolean; documents: boolean; images: boolean; bgRemoval: boolean; voice: boolean; voiceKhmer: boolean;
      tts: boolean; translation: boolean; webSearch: boolean; guardClassifier: boolean;
    };
    /** Why each false flag is false (Amendment 1); a flag missing here counts as notInstalled. */
    featureReasons?: Record<string, FeatureReason>;
    loadedModels: { name: string; sizeMb: number }[];
    queue: { heavyJobsQueued: number; heavyJobRunning: boolean };
  };
}

// ---- Pages (plan writing-pages §3.3; added in stage 0 for the editor, the rest of the Pages types arrive in stage 1) ----

export type ProposalKind = "SECTION" | "EDIT" | "CONTINUE" | "TRANSLATE";
export type ProposalStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "STALE";
export type PageOp = "IMPROVE" | "SHORTEN" | "EXPAND" | "GRAMMAR" | "TONE" | "CUSTOM";
export type PageTone = "FORMAL" | "FRIENDLY" | "SIMPLE" | "ACADEMIC";
export type PageWarning = "SHORT" | "REPEATS" | "CHANGED_A_LOT" | "NO_SOURCES" | "MACHINE_TRANSLATED" | "TRUNCATED" | "LINKS_REMOVED";

/**
 * Where an AI result goes. quote = plain text of the target (blocks joined by a line break), 1–6000 chars;
 * prefix/suffix = up to 64 chars of plain text just before/after. Resolved by finding prefix + quote + suffix exactly once.
 */
export type PageAnchor =
  | { kind: "RANGE"; quote: string; prefix: string; suffix: string; inline: boolean }
  | { kind: "CURSOR"; prefix: string; suffix: string }
  | { kind: "END" };

export interface PageProposalDto {
  id: UUID;
  pageId: UUID;
  groupId: UUID;
  turnId: UUID | null;
  messageId: UUID | null;
  kind: ProposalKind;
  op: PageOp | null;
  tone: PageTone | null;
  instruction: string | null;
  anchor: PageAnchor;
  part: { index: number; total: number } | null;
  sectionId: string | null;
  text: string;
  title: string | null;
  join: "BLOCK" | "INLINE";
  autoAccept: boolean;
  status: ProposalStatus;
  warnings: PageWarning[];
  model: string | null;
  createdAt: Instant;
  resolvedAt: Instant | null;
}

// ---- Pages, stage 1 (API_CONTRACT §4.13 / §6.13) ----

export type PageOrigin = "BLANK" | "CHAT" | "IMPORT" | "MESSAGE" | "COPY" | "TRANSLATION";
export type PageTitleSource = "DEFAULT" | "AI" | "USER";
export type PageVersionReason = "AUTO" | "MANUAL" | "BEFORE_AI" | "AI_WRITE" | "BEFORE_RESTORE" | "IMPORT" | "CONFLICT";
export type OutlineStatus = "EMPTY" | "READY" | "FAILED" | "SKIPPED";
export type PageKind = "REPORT" | "ESSAY" | "ARTICLE" | "GUIDE" | "LETTER" | "EMAIL" | "CV" | "NOTES" | "STORY" | "OTHER";

export interface OutlineSection {
  title: string;
  brief: string;
  points: string[];
}
export interface OutlineItem extends OutlineSection {
  id: string;
  status: OutlineStatus;
  gist: string | null;
}
export interface PagePlan {
  kind: PageKind;
  single: boolean;
  length: "SHORT" | "NORMAL" | "LONG";
  sections: { min: number; max: number };
  topic: string;
  requestEnglish: string;
  requestLanguage: "EN" | "KM";
  template: { title: string; sections: OutlineSection[] };
}
export interface PageWriting {
  request: string;
  plan: PagePlan;
  title: string | null;
  items: OutlineItem[];
  startedAt: Instant;
}
export interface PageSource {
  n: number;
  kind: "WEB" | "DOC";
  title: string;
  url: string | null;
  documentId: UUID | null;
}

export interface PageSummaryDto {
  id: UUID;
  title: string;
  titleSource: PageTitleSource;
  origin: PageOrigin;
  chatId: UUID | null;
  chatTitle: string | null;
  sourceDocumentId: UUID | null;
  sourceMessageId: UUID | null;
  sourceFilename: string | null;
  revision: number;
  contentBytes: number;
  wordCount: number;
  pendingProposals: number;
  writingProgress: { ready: number; total: number } | null;
  aiBusy: boolean;
  createdAt: Instant;
  updatedAt: Instant;
  /** The page's copy in Documents ("Use as a source"); upToDate false after later edits. */
  documentCopy?: { documentId: UUID; revision: number; upToDate: boolean } | null;
}

export interface PageDto extends PageSummaryDto {
  content: string;
  sources: PageSource[];
  writing: PageWriting | null;
  /** PENDING and STALE. */
  proposals: PageProposalDto[];
  limits: { maxContentBytes: number; maxVersions: number; maxPendingProposals: number };
}

export interface PageSaveResult {
  id: UUID;
  revision: number;
  contentBytes: number;
  updatedAt: Instant;
  versionCreated: boolean;
  historyFull: boolean;
}

export interface PageVersionSummaryDto {
  id: UUID;
  pageId: UUID;
  revision: number;
  title: string;
  contentBytes: number;
  reason: PageVersionReason;
  label: string | null;
  createdAt: Instant;
}
export interface PageVersionDto extends PageVersionSummaryDto {
  content: string;
}

export interface PageLimits {
  maxContentBytes: number;
  maxPages: number;
  maxVersions: number;
  maxPendingProposals: number;
  ai: {
    maxSections: number;
    sectionWords: number;
    partChars: { EN: number; KM: number };
    maxParts: number;
    beforeChars: number;
    khmerEdits: boolean;
  } | null;
}

export interface CreatePageRequest {
  title?: string;
  content?: string;
  wordCount?: number;
  sources?: PageSource[];
  chatId?: UUID;
  sourceDocumentId?: UUID;
  sourceMessageId?: UUID;
  copyOf?: UUID;
  translationOf?: UUID;
}

export interface SavePageRequest {
  expectedRevision?: number;
  title?: string;
  titleSource?: "AI" | "USER";
  content?: string;
  wordCount?: number;
  sources?: PageSource[];
  force?: boolean;
  resolve?: { id: UUID; outcome: "ACCEPTED" | "REJECTED" | "STALE" }[];
}

export interface PageInstruction {
  op: PageOp | "ADD_SECTION" | "CONTINUE" | "TRANSLATE";
  tone?: PageTone;
  text: string;
  target: {
    scope: "SELECTION" | "SECTION" | "PAGE" | "NEW_SECTION" | "CURSOR";
    sectionIndex?: number;
    sectionTitle?: string;
    afterSection?: number | "END";
    newTitle?: string;
    translateTo?: "EN" | "KM";
  };
  runs: "PAGE_EDIT" | "PAGE_SECTION" | "PAGE_CONTINUE" | "TRANSLATE";
}
export interface PageRef {
  pageId: UUID | null;
  action: "CREATE" | "INSTRUCT" | "ASK_TARGET" | "NOT_CHANGED" | "LIMIT_REACHED";
  instruction?: PageInstruction;
  groupId?: UUID;
}

export type { AnswerType, EquivalenceOptions, Normalized } from './answers/types';
export { matchesKey, normalizeAnswer, sameReading } from './answers/normalize';
export type {
  BoxContext,
  BoxReason,
  BoxState,
  BoxStatus,
  ConsensusPolicy,
  InferenceSource,
  ReaderRole,
  Reading,
  ReadingKind,
} from './reading/types';
export { ON_DEVICE_MODEL, READER_ROLES, TEACHER_MODEL } from './reading/types';
export { NO_CONTEXT, primaryReadings, resolveBox } from './reading/consensus';
export { parseReading } from './reading/parseReading';
export type { ImagePreference, RecipeDecision, RoutingInput } from './reading/routing';
export { chooseRecipe, imagesToCloud } from './reading/routing';
export type {
  AttemptKey,
  AttemptLog,
  BoxPlanInput,
  ModelLists,
  PlannedCall,
  RoleAttempts,
  SlipPlan,
} from './reading/retry';
export {
  CLOUD_TIMEOUT_MS,
  MAX_ATTEMPTS,
  MODEL_MIN_INTERVAL_MS,
  ON_DEVICE_TIMEOUT_MS,
  RETRYABLE_FAILURES,
  RETRY_WAITS_MS,
  attemptKey,
  pickModel,
  planSlip,
  recordAttempt,
} from './reading/retry';
export type {
  ErrorMapEntry,
  Misconception,
  Question,
  TicketContent,
  TicketProblem,
  TicketProblemCode,
} from './tickets/types';
export { ANSWER_TYPES, PROMPT_MAX_CHARS, QUESTIONS_PER_TICKET } from './tickets/types';
export { parseTicketContent } from './tickets/parseTicket';
export type {
  AnswerClass,
  Classification,
  Diagnosis,
  GroupKey,
  QuestionDiagnosis,
  SlipResult,
} from './diagnosis/diagnose';
export { classifyAnswer, diagnose } from './diagnosis/diagnose';
export type { EvalRow, EvalSummary } from './eval/summarize';
export { summarizeRun } from './eval/summarize';
export type { Point, Rect, SlipLayout } from './layout/layout';
export { LAYOUT_T1, PX_PER_MM, boxRects, boxesViewRect, qrCorners } from './layout/layout';
export type { QrPayload } from './layout/qrPayload';
export { decodeQr, encodeQr, newTicketId } from './layout/qrPayload';
export type { Mat3 } from './layout/homography';
export { applyHomography, solveHomography } from './layout/homography';
export type { Correspondence, MatchFailure, QrDetection, SlipMatch } from './layout/matchSlip';
export { MAX_RESIDUAL_MM, matchSlip } from './layout/matchSlip';
export type { QrMatrix, QrMatrixFn, SlipContent } from './layout/slipSvg';
export { renderPageSvg, renderSlipSvg } from './layout/slipSvg';
export type {
  ClassMessageInput,
  ClassifyErrorsInput,
  ClassifyErrorsOutput,
  GenerateTicketInput,
  GenerateTicketOutput,
  JsonSchema,
  MisconceptionText,
  NoteFacts,
  NoteTemplateInput,
  PlanReteachInput,
  PlanReteachOutput,
  PrivacyClass,
  ReadBoxInput,
  ReadBoxOutput,
  ReadBoxesViewInput,
  ReadBoxesViewOutput,
  Route,
  StudentNoteInput,
  TaskDef,
  TaskId,
  TaskIO,
  TaskRoutes,
  TasksWithRoute,
  TextOutput,
} from './tasks/registry';
export { RouteNotAllowedError, TASKS, assertRouteAllowed } from './tasks/registry';

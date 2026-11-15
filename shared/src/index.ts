export type { AnswerType, EquivalenceOptions, Normalized } from './answers/types';
export { matchesKey, normalizeAnswer, sameReading } from './answers/normalize';
export type {
  BoxState,
  BoxStatus,
  ConsensusPolicy,
  InferenceSource,
  Reading,
  ReadingKind,
} from './reading/types';
export { resolveBox } from './reading/consensus';

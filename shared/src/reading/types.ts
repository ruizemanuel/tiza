export type InferenceSource = 'ON_DEVICE' | 'IN_CLOUD' | 'TEACHER' | 'RECORDED';

export type ReadingKind = 'per_box' | 'boxes_view' | 'arbiter' | 'teacher';

/** Who read and on which image. The model goes separately, in `Reading.model`. */
export type ReaderRole =
  | 'nano:per_box'
  | 'nano:boxes_view'
  | 'cloud:boxes_view'
  | 'cloud:boxes_view_reversed'
  | 'cloud:arbiter'
  | 'teacher';

export const READER_ROLES: readonly ReaderRole[] = [
  'nano:per_box',
  'nano:boxes_view',
  'cloud:boxes_view',
  'cloud:boxes_view_reversed',
  'cloud:arbiter',
  'teacher',
];

/** The `model` of every reading of a `nano:` role. */
export const ON_DEVICE_MODEL = 'gemini-nano';
/** The `model` of every reading by the teacher. */
export const TEACHER_MODEL = 'teacher';

export interface Reading {
  readerId: ReaderRole;
  kind: ReadingKind; // comes from the role: see parseReading
  source: InferenceSource;
  model: string; // ON_DEVICE_MODEL, the cloud model requested, or TEACHER_MODEL
  raw: string;
  mark?: 'illegible'; // only kind 'teacher'
  ms?: number;
  at: number; // epoch ms
}

export type BoxStatus =
  | 'pending'
  | 'accepted'
  | 'blank'
  | 'disputed'
  | 'arbitrated'
  | 'needs_review'
  | 'reviewed';

/** Why a box was not accepted on its own. `improper_fraction`: an improper fraction without a whole part, like 81/2. */
export type BoxReason =
  | 'disagree'
  | 'arbiter_unconfirmed'
  | 'word_local'
  | 'crop_flagged'
  | 'same_model'
  | 'retries_exhausted'
  | 'improper_fraction';

export interface BoxState {
  status: BoxStatus;
  value: string | null; // canonical, except a teacher's text that is not normalized: it goes as they wrote it; null if blank, illegible or unresolved
  blank: boolean;
  illegible: boolean;
  candidates: string[]; // distinct canonicals to show the teacher
  resolvedBy: 'consensus' | 'arbiter' | 'teacher' | null;
  reason: BoxReason | null; // null in accepted, blank, arbitrated, reviewed, and in pending for lack of readings
}

export interface ConsensusPolicy {
  arbiterAutoAccept: boolean;
}

/** What resolveBox knows about the box besides its readings. */
export interface BoxContext {
  cropFlagged: boolean; // the crop shows a printed edge
  retriesExhausted: boolean; // no retries left to complete the readings
}

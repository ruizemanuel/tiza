export type InferenceSource = 'ON_DEVICE' | 'IN_CLOUD' | 'TEACHER' | 'RECORDED';

export type ReadingKind = 'per_box' | 'boxes_view' | 'arbiter' | 'teacher';

/** Quién leyó y sobre qué imagen. El modelo va aparte, en `Reading.model`. */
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

/** El `model` de toda lectura de un rol `nano:`. */
export const ON_DEVICE_MODEL = 'gemini-nano';
/** El `model` de toda lectura del docente. */
export const TEACHER_MODEL = 'teacher';

export interface Reading {
  readerId: ReaderRole;
  kind: ReadingKind; // sale del rol: ver parseReading
  source: InferenceSource;
  model: string; // ON_DEVICE_MODEL, el modelo de nube pedido, o TEACHER_MODEL
  raw: string;
  mark?: 'illegible'; // solo kind 'teacher'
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

/** Por qué un casillero no se aceptó solo. `improper_fraction`: una fracción impropia sin parte entera, como 81/2. */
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
  value: string | null; // canónico, salvo el texto de un docente que no se normaliza: va tal cual lo escribió; null si en blanco, ilegible o sin resolver
  blank: boolean;
  illegible: boolean;
  candidates: string[]; // canónicos distintos para mostrar al docente
  resolvedBy: 'consensus' | 'arbiter' | 'teacher' | null;
  reason: BoxReason | null; // null en accepted, blank, arbitrated, reviewed, y en pending por falta de lecturas
}

export interface ConsensusPolicy {
  arbiterAutoAccept: boolean;
}

/** Lo que resolveBox sabe del casillero además de sus lecturas. */
export interface BoxContext {
  cropFlagged: boolean; // el recorte muestra un borde impreso
  retriesExhausted: boolean; // no quedan reintentos para completar las lecturas
}

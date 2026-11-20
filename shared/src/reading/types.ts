export type InferenceSource = 'ON_DEVICE' | 'IN_CLOUD' | 'TEACHER' | 'RECORDED';

export type ReadingKind = 'per_box' | 'boxes_view' | 'arbiter' | 'teacher';

export interface Reading {
  readerId: string; // p. ej. 'nano:per_box', 'cloud:gemini-3.8-flash:boxes_view'
  kind: ReadingKind;
  source: InferenceSource;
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

export interface BoxState {
  status: BoxStatus;
  value: string | null; // canónico, salvo el texto de un docente que no se normaliza: va tal cual lo escribió; null si en blanco, ilegible o sin resolver
  blank: boolean;
  illegible: boolean;
  candidates: string[]; // canónicos distintos para mostrar al docente
  resolvedBy: 'consensus' | 'arbiter' | 'teacher' | null;
}

export interface ConsensusPolicy {
  arbiterAutoAccept: boolean;
}

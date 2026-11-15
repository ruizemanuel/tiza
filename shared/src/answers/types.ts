export type AnswerType = 'integer' | 'decimal' | 'fraction' | 'percent' | 'choice' | 'word';

export type Normalized =
  | { kind: 'blank' }
  | { kind: 'value'; canonical: string }
  | { kind: 'invalid'; raw: string };

export interface EquivalenceOptions {
  acceptEquivalentFractions: boolean;
}

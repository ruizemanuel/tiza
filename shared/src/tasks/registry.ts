import type { AnswerType } from '../answers/types';

export type PrivacyClass = 'imagen_anonima' | 'texto_anonimo' | 'individual';
export type Route = 'on_device' | 'cloud';
export type TaskId = 'read_box' | 'read_boxes_view' | 'arbitrate_box';
export type JsonSchema = Record<string, unknown>;

export interface ReadBoxInput {
  type: AnswerType;
  language: 'es' | 'en';
}
export interface ReadBoxOutput {
  text: string;
}
export interface ReadBoxesViewInput {
  boxes: { n: number; type: AnswerType }[];
  language: 'es' | 'en';
}
export interface ReadBoxesViewOutput {
  answers: { box: number; text: string }[];
}

export interface TaskDef<I> {
  id: TaskId;
  privacy: PrivacyClass;
  allowedRoutes: Route[];
  system: string;
  userText(input: I): string;
  schema(input: I): JsonSchema;
  inputLanguages(input: I): string[];
}

const SYSTEM =
  'You read handwriting in photos of school answer boxes. Transcribe exactly what is handwritten inside each box. ' +
  'Keep the original notation. Do not solve, correct, complete or explain anything. ' +
  'Ignore printed borders and printed labels. If a box is empty, answer with an empty string.';

function typeHint(type: AnswerType, language: 'es' | 'en'): string {
  switch (type) {
    case 'integer':
      return 'The box contains a whole number written by hand. Transcribe the digits.';
    case 'decimal':
      return 'The box contains a decimal number written by hand, with a comma or a point. Transcribe it with the same separator.';
    case 'fraction':
      return 'The box contains a fraction written by hand, possibly stacked vertically or with a whole part. Transcribe it as numerator/denominator, for example 3/4 or 1 1/2.';
    case 'percent':
      return 'The box contains a percentage written by hand. Transcribe the number and the % sign if it is there.';
    case 'choice':
      return 'The box contains one capital letter: A, B, C or D.';
    case 'word':
      return `The box contains one handwritten word in ${language === 'es' ? 'Spanish' : 'English'}. Transcribe it letter by letter.`;
  }
}

function inputLanguages(input: { language: 'es' | 'en' }): string[] {
  return input.language === 'es' ? ['en', 'es'] : ['en'];
}

function readBoxSchema(input: ReadBoxInput): JsonSchema {
  const text = input.type === 'choice' ? { type: 'string', enum: ['A', 'B', 'C', 'D', ''] } : { type: 'string' };
  return { type: 'object', properties: { text }, required: ['text'] };
}

function readBoxesViewSchema(): JsonSchema {
  return {
    type: 'object',
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          properties: { box: { type: 'integer' }, text: { type: 'string' } },
          required: ['box', 'text'],
        },
      },
    },
    required: ['answers'],
  };
}

export const TASKS: {
  read_box: TaskDef<ReadBoxInput>;
  read_boxes_view: TaskDef<ReadBoxesViewInput>;
  arbitrate_box: TaskDef<ReadBoxInput>;
} = {
  read_box: {
    id: 'read_box',
    privacy: 'imagen_anonima',
    allowedRoutes: ['on_device', 'cloud'],
    system: SYSTEM,
    userText: (input) => typeHint(input.type, input.language),
    schema: readBoxSchema,
    inputLanguages,
  },
  read_boxes_view: {
    id: 'read_boxes_view',
    privacy: 'imagen_anonima',
    allowedRoutes: ['on_device', 'cloud'],
    system: SYSTEM,
    userText: (input) =>
      [
        `This image shows ${input.boxes.length} answer boxes in a row. Box 1 is the leftmost.`,
        ...input.boxes.map((b) => `Box ${b.n}: ${typeHint(b.type, input.language)}`),
        'Return one entry per box.',
      ].join(' '),
    schema: readBoxesViewSchema,
    inputLanguages,
  },
  arbitrate_box: {
    id: 'arbitrate_box',
    privacy: 'imagen_anonima',
    allowedRoutes: ['cloud'],
    system: SYSTEM,
    userText: (input) => typeHint(input.type, input.language),
    schema: readBoxSchema,
    inputLanguages,
  },
};

export class RouteNotAllowedError extends Error {}

/** Lanza si la ruta no está en allowedRoutes, o si privacy es 'individual' y la ruta es 'cloud'. */
export function assertRouteAllowed(task: { privacy: PrivacyClass; allowedRoutes: Route[] }, route: Route): void {
  if (!task.allowedRoutes.includes(route)) {
    throw new RouteNotAllowedError(`la ruta ${route} no está en allowedRoutes [${task.allowedRoutes.join(', ')}]`);
  }
  if (task.privacy === 'individual' && route === 'cloud') {
    throw new RouteNotAllowedError('una tarea individual nunca va a la nube');
  }
}

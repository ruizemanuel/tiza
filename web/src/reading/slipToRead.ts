import type { AnswerType } from '@tiza/shared';
import type { SlipToRead } from '../ai/readSlip';
import type { SlipImagesDoc } from '../data/schema';

function jpeg(bytes: Uint8Array): Blob {
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
}

/**
 * The slip's saved images, ready to read: each bytes as an `image/jpeg` Blob and box i (from 1) with the type
 * `types[i − 1]`. Throws if there is not one image per type.
 */
export function slipToRead(images: SlipImagesDoc, types: AnswerType[], language: 'es' | 'en'): SlipToRead {
  if (images.boxes.length !== types.length) {
    throw new Error(`The slip has ${images.boxes.length} box images and the ticket, ${types.length} questions`);
  }
  return {
    boxes: images.boxes.map((bytes, i) => ({ n: i + 1, type: types[i], image: jpeg(bytes) })),
    boxesView: jpeg(images.boxesView),
    boxesViewReversed: jpeg(images.boxesViewReversed),
    language,
  };
}

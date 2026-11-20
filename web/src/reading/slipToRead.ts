import type { AnswerType } from '@tiza/shared';
import type { SlipToRead } from '../ai/readSlip';
import type { SlipImagesDoc } from '../data/schema';

function jpeg(bytes: Uint8Array): Blob {
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
}

/**
 * Las imágenes guardadas de una tira, listas para leer: cada bytes como un Blob `image/jpeg` y el casillero i (desde
 * 1) con el tipo `types[i − 1]`. Lanza si no hay una imagen por tipo.
 */
export function slipToRead(images: SlipImagesDoc, types: AnswerType[], language: 'es' | 'en'): SlipToRead {
  if (images.boxes.length !== types.length) {
    throw new Error(`La tira tiene ${images.boxes.length} imágenes de casilleros y el ticket, ${types.length} preguntas`);
  }
  return {
    boxes: images.boxes.map((bytes, i) => ({ n: i + 1, type: types[i], image: jpeg(bytes) })),
    boxesView: jpeg(images.boxesView),
    boxesViewReversed: jpeg(images.boxesViewReversed),
    language,
  };
}

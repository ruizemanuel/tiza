// Encabezados JPEG armados a mano, para las pruebas de jpegSize y de captureSlip: solo los segmentos, sin imagen.

/** Un segmento: 0xFF, el marcador, el largo en 2 bytes (que cuenta los 2 del largo) y la carga. */
export function segment(marker: number, payload: Uint8Array | number[] = []): number[] {
  const body = Array.from(payload);
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...body];
}

/** La carga de un SOF: precisión de 8 bits, alto, ancho y 3 componentes. */
export function sofPayload(width: number, height: number): number[] {
  return [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
}

/** SOI, los segmentos dados y, si se pide, un SOS con unos bytes de datos y EOI. */
export function jpegBytes(segments: number[][], { scan = true }: { scan?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const tail = scan ? [...segment(0xda, [1, 1, 0, 0, 0x3f, 0]), 0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9] : [];
  return Uint8Array.from([0xff, 0xd8, ...segments.flat(), ...tail]);
}

/** El APP0 de JFIF de 16 bytes. */
export const APP0_JFIF = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

/** Un JPEG de base (SOF0) de `width` x `height`, con JFIF, una tabla de cuantización y una de Huffman antes del SOF. */
export function baselineJpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
  return jpegBytes([APP0_JFIF, segment(0xdb, new Array(65).fill(1)), segment(0xc4, new Array(29).fill(0)), segment(0xc0, sofPayload(width, height))]);
}

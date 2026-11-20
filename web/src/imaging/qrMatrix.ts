import QRCode from 'qrcode';
import type { QrMatrixFn } from '@tiza/shared';

/** Matriz del QR con corrección M; `qrcode` da los módulos como 0 o 1. */
export const qrMatrix: QrMatrixFn = (text) => {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  return { size: modules.size, get: (row, col) => modules.get(row, col) === 1 };
};

import QRCode from 'qrcode';
import type { QrMatrixFn } from '@tiza/shared';

/** QR matrix with M correction; `qrcode` gives the modules as 0 or 1. */
export const qrMatrix: QrMatrixFn = (text) => {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  return { size: modules.size, get: (row, col) => modules.get(row, col) === 1 };
};

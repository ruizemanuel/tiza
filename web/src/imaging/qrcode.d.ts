// Minimal declaration of the `qrcode` package (CommonJS): only what qrMatrix.ts uses. It replaces @types/qrcode,
// which brings the Node types (Buffer, process, stream) into the browser program.
declare module 'qrcode' {
  /** The symbol's modules, `size` x `size`: `get(row, col)` gives 1 if the module is dark and 0 if not. */
  interface BitMatrix {
    readonly size: number;
    get(row: number, col: number): number;
  }
  interface QRCodeSymbol {
    modules: BitMatrix;
  }
  interface QRCodeCreateOptions {
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' | 'low' | 'medium' | 'quartile' | 'high';
  }
  const QRCode: {
    create(text: string, options?: QRCodeCreateOptions): QRCodeSymbol;
  };
  export default QRCode;
}

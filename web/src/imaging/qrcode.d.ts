// Declaración mínima del paquete `qrcode` (CommonJS): solo lo que usa qrMatrix.ts. Reemplaza a @types/qrcode, que trae los
// tipos de Node (Buffer, process, stream) al programa del navegador.
declare module 'qrcode' {
  /** Los módulos del símbolo, `size` x `size`: `get(fila, columna)` da 1 si el módulo es oscuro y 0 si no. */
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

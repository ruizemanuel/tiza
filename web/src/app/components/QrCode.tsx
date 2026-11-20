import { useMemo } from 'react';
import { qrMatrix } from '../../imaging/qrMatrix';

/** Módulos de blanco alrededor del símbolo: la zona de silencio que pide la norma del QR. */
const QUIET_MODULES = 4;

/** Un subtrazo por tramo horizontal de módulos negros, en unidades de módulo (como las tiras de shared/slipSvg). */
function modulesPath(text: string): { size: number; d: string } {
  const m = qrMatrix(text);
  let d = '';
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.get(r, c)) continue;
      const start = c;
      while (c + 1 < m.size && m.get(r, c + 1)) c++;
      const run = c - start + 1;
      d += `M${start} ${r}h${run}v1h-${run}z`;
    }
  }
  return { size: m.size, d };
}

/** El QR de `text` (corrección M) como SVG, negro sobre blanco con su zona de silencio. El tamaño lo pone el CSS. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, d } = useMemo(() => modulesPath(text), [text]);
  const side = size + 2 * QUIET_MODULES;
  return (
    <svg className="tz-qr" viewBox={`0 0 ${side} ${side}`} role="img" aria-label={label}>
      <rect width={side} height={side} fill="#fff" />
      <path transform={`translate(${QUIET_MODULES} ${QUIET_MODULES})`} d={d} fill="#000" shapeRendering="crispEdges" />
    </svg>
  );
}

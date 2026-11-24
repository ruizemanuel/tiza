import { useMemo } from 'react';
import { qrMatrix } from '../../imaging/qrMatrix';

/** Blank modules around the symbol: the quiet zone that the QR standard asks for. */
const QUIET_MODULES = 4;

/** One subpath per horizontal run of black modules, in module units (like the strips of shared/slipSvg). */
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

/** The QR of `text` (correction M) as SVG, black on white with its quiet zone. The size is set by the CSS. */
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

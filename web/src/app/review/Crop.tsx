import { useMemo } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';

/** Los bytes JPEG del recorte como URL `data:`: un recorte pesa pocos kB, y así no hay URL de objeto que revocar. */
function jpegDataUrl(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * El recorte de un casillero o, sin imagen (borrada, o de otra captura), el aviso. Todo es contenido de frase, así
 * puede ir dentro de un botón (la grilla de evidencia). El tamaño lo pone quien lo contiene.
 */
export function Crop({ bytes, alt }: { bytes: Uint8Array | null; alt: string }): JSX.Element {
  const t = useT();
  const src = useMemo(() => (bytes ? jpegDataUrl(bytes) : null), [bytes]);
  if (!src) return <span className="tz-crop tz-crop--none tz-muted">{t('review.noCrop')}</span>;
  return <img className="tz-crop" src={src} alt={alt} />;
}

import { useMemo } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';

/** The JPEG bytes of the crop as a `data:` URL: a crop weighs a few kB, and so there is no object URL to revoke. */
function jpegDataUrl(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * The crop of a box or, without an image (deleted, or from another capture), the notice. Everything is phrasing
 * content, so it can go inside a button (the evidence grid). The size is set by whatever contains it.
 */
export function Crop({ bytes, alt }: { bytes: Uint8Array | null; alt: string }): JSX.Element {
  const t = useT();
  const src = useMemo(() => (bytes ? jpegDataUrl(bytes) : null), [bytes]);
  if (!src) return <span className="tz-crop tz-crop--none tz-muted">{t('review.noCrop')}</span>;
  return <img className="tz-crop" src={src} alt={alt} />;
}

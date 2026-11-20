import { useId, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { decodeLinkPayload, encodeLinkPayload } from '../../crypto/linkPayload';
import { decodeRecoveryCode } from '../../crypto/recoveryCode';
import { detectQrs } from '../../imaging/detectQr';
import { fileToPixelBuffer } from '../../imaging/pixelBuffer';
import { useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import { keyOpensRoster, useClassKey, useClassKeys } from '../classes/roster';
import type { RosterState } from '../classes/roster';
import { QrCode } from '../components/QrCode';
import { Button } from '../components/ui';

type Notice = 'done' | 'noQr' | 'otherClass' | 'wrongKey' | 'invalidCode' | 'photoError' | 'saveError';

const NOTICE_TEXT: Record<Notice, StringKey> = {
  done: 'link.done',
  noQr: 'link.noQr',
  otherClass: 'link.otherClass',
  wrongKey: 'link.wrongKey',
  invalidCode: 'link.invalidCode',
  photoError: 'link.photoError',
  saveError: 'link.saveError',
};

/** El texto del QR de vínculo, o null si el id del curso no entra en el formato (no pasa con un id automático). */
function linkPayload(classId: string, key: Uint8Array): string | null {
  try {
    return encodeLinkPayload(classId, key);
  } catch {
    return null;
  }
}

/**
 * Vincular un dispositivo, dentro de la página del curso. Con una clave que sirve (abre la lista, o el curso no tiene
 * lista), ofrece mostrar el QR de vínculo: no queda a la vista, porque lleva la clave y la pantalla puede estar
 * proyectada en el aula. Sin clave, o con una que no abre la lista, ofrece escanear el QR de otro dispositivo (la
 * cámara del teléfono, o un archivo en la compu) o tipear el código de recuperación. Una clave nueva se guarda solo si
 * abre la lista del curso, y un QR de otro curso se rechaza.
 */
export function LinkDevice({ classId, envelope, state }: { classId: string; envelope: Uint8Array | null; state: RosterState }) {
  const t = useT();
  const keys = useClassKeys();
  const key = useClassKey(classId);
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [showQr, setShowQr] = useState(false);
  const [typing, setTyping] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'reading' | 'checking' | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const known = key !== undefined && state !== 'loading';
  const working = known && key !== null && (state === 'ok' || state === 'empty');
  const payload = working && key ? linkPayload(classId, key) : null;

  /** Guarda la clave si abre la lista del curso. */
  async function adopt(candidate: Uint8Array): Promise<Notice> {
    if (!(await keyOpensRoster(classId, envelope, candidate))) return 'wrongKey';
    try {
      await keys.save(classId, candidate);
      return 'done';
    } catch (error) {
      console.error('No se pudo guardar la clave del curso en este equipo', error);
      return 'saveError';
    }
  }

  async function scan(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Así elegir otra vez la misma foto vuelve a avisar.
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    setBusy('reading');
    try {
      let texts: string[];
      try {
        texts = (await detectQrs(await fileToPixelBuffer(file))).map((d) => d.text);
      } catch (error) {
        console.error('No se pudo leer la foto del código de vínculo', error);
        setNotice('photoError');
        return;
      }
      const payloads = texts.map(decodeLinkPayload).filter((p) => p !== null);
      const mine = payloads.find((p) => p.classId === classId);
      setNotice(mine ? await adopt(mine.key) : payloads.length > 0 ? 'otherClass' : 'noQr');
    } finally {
      setBusy(null);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    setBusy('checking');
    try {
      // El códec ignora espacios y guiones: un código pegado en varias líneas o con tabulaciones también sirve.
      const candidate = await decodeRecoveryCode(code.replace(/[\r\n\t]/g, ' '));
      const result = candidate ? await adopt(candidate) : 'invalidCode';
      setNotice(result);
      if (result === 'done') {
        setCode('');
        setTyping(false);
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('link.title')}
      </h2>
      {working && (
        <>
          <p className="tz-muted">{t('link.hasKey')}</p>
          {payload && (
            <div className="tz-actions">
              <Button variant="secondary" aria-expanded={showQr} onClick={() => setShowQr((v) => !v)}>
                {showQr ? t('link.hide') : t('link.show')}
              </Button>
            </div>
          )}
          {payload && showQr && (
            <div className="tz-link-qr">
              <QrCode text={payload} label={t('link.qrLabel')} />
            </div>
          )}
        </>
      )}
      {known && !working && (
        <>
          <p className="tz-muted">{t('link.noKey')}</p>
          <div className="tz-actions">
            <Button onClick={() => fileInput.current?.click()} disabled={busy !== null}>
              {t('link.scan')}
            </Button>
            <Button variant="secondary" aria-expanded={typing} onClick={() => setTyping((v) => !v)} disabled={busy !== null}>
              {t('link.type')}
            </Button>
          </div>
          <input ref={fileInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void scan(e)} />
          {typing && (
            <form className="tz-form tz-link-code" onSubmit={(e) => void submitCode(e)}>
              <div className="tz-field">
                <label className="tz-label" htmlFor={`${id}-code`}>
                  {t('recovery.codeLabel')}
                </label>
                <textarea
                  id={`${id}-code`}
                  className="tz-input tz-textarea tz-code-input"
                  rows={3}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  translate="no"
                  autoFocus
                />
              </div>
              <div className="tz-actions">
                <Button type="submit" disabled={busy !== null || !code.trim()}>
                  {t('link.useCode')}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      <p className={notice && notice !== 'done' ? 'tz-status tz-error-text' : 'tz-status'} role="status">
        {busy === 'reading' ? t('link.reading') : busy === 'checking' ? t('link.checking') : notice ? t(NOTICE_TEXT[notice]) : ''}
      </p>
    </section>
  );
}

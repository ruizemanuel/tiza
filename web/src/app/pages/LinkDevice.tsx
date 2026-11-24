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

/** The link QR's text, or null if the class id does not fit the format (it does not happen with an automatic id). */
function linkPayload(classId: string, key: Uint8Array): string | null {
  try {
    return encodeLinkPayload(classId, key);
  } catch {
    return null;
  }
}

/**
 * Link a device, inside the class page. With a key that works (it opens the list, or the class has no list), it offers
 * to show the link QR: it is not left in view, because it carries the key and the screen may be projected in the
 * classroom. Without a key, or with one that does not open the list, it offers to scan another device's QR (the phone's
 * camera, or a file on the computer) or to type the recovery code. A new key is saved only if it opens the class list,
 * and a QR from another class is rejected.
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

  /** Saves the key if it opens the class list. */
  async function adopt(candidate: Uint8Array): Promise<Notice> {
    if (!(await keyOpensRoster(classId, envelope, candidate))) return 'wrongKey';
    try {
      await keys.save(classId, candidate);
      return 'done';
    } catch (error) {
      console.error('could not save the class key on this device', error);
      return 'saveError';
    }
  }

  async function scan(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // So that choosing the same photo again notifies again.
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    setBusy('reading');
    try {
      let texts: string[];
      try {
        texts = (await detectQrs(await fileToPixelBuffer(file))).map((d) => d.text);
      } catch (error) {
        console.error('could not read the photo of the link code', error);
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
      // The codec ignores spaces and hyphens: a code pasted over several lines or with tabs works too.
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

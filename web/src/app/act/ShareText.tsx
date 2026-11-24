import { useState } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';
import { Button } from '../components/ui';

type Status = 'copied' | 'copyError' | 'shareError';

/**
 * Shares an "Act" text: copies it to the clipboard and, if the browser has it, opens the system share sheet
 * (`navigator.share`). Both need the teacher's gesture, so they are called directly in the click. If the teacher
 * closes the sheet, it is not a failure. `describedBy` says what is shared.
 */
export function ShareText({ text, describedBy }: { text: string; describedBy?: string }): JSX.Element {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const canShare = typeof navigator.share === 'function';

  function copy() {
    setStatus(null);
    // Without the clipboard API (outside a secure context, for example) the text stays on screen to copy it.
    if (!navigator.clipboard) {
      setStatus('copyError');
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => setStatus('copied'),
      (error: unknown) => {
        console.warn('could not copy the text', error);
        setStatus('copyError');
      },
    );
  }

  function share() {
    setStatus(null);
    navigator.share({ text }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.warn('could not open the share sheet', error);
      setStatus('shareError');
    });
  }

  return (
    <div className="tz-act__share">
      <Button variant="secondary" onClick={copy} aria-describedby={describedBy}>
        {t('act.share.copy')}
      </Button>
      {canShare && (
        <Button variant="secondary" onClick={share} aria-describedby={describedBy}>
          {t('act.share.share')}
        </Button>
      )}
      <span className={`tz-status${status === 'copied' ? '' : ' tz-error-text'}`} role="status">
        {status && t(`act.share.${status}`)}
      </span>
    </div>
  );
}

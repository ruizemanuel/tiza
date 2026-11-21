import { useState } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';
import { Button } from '../components/ui';

type Status = 'copied' | 'copyError' | 'shareError';

/**
 * Compartir un texto de "Actuar": copiarlo al portapapeles y, si el navegador la tiene, abrir la hoja de compartir del
 * sistema (`navigator.share`). Los dos necesitan el gesto del docente, así que se llaman directo en el clic. Si el
 * docente cierra la hoja, no es una falla. `describedBy` dice qué se comparte.
 */
export function ShareText({ text, describedBy }: { text: string; describedBy?: string }): JSX.Element {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const canShare = typeof navigator.share === 'function';

  function copy() {
    setStatus(null);
    // Sin el API del portapapeles (fuera de un contexto seguro, por ejemplo) el texto sigue en pantalla para copiarlo.
    if (!navigator.clipboard) {
      setStatus('copyError');
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => setStatus('copied'),
      (error: unknown) => {
        console.warn('No se pudo copiar el texto', error);
        setStatus('copyError');
      },
    );
  }

  function share() {
    setStatus(null);
    navigator.share({ text }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.warn('No se pudo abrir la hoja de compartir', error);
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

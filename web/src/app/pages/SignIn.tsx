import { useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { signInForDemo, signInWithGoogle } from '../../data/auth';
import { useLang, useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { Button } from '../components/ui';
import { useSession } from '../session';

/** Cuando el docente cierra la ventana de Google o abre otra: no es un error que haya que mostrar. */
const CANCELLED = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

const LANGS: readonly Lang[] = ['en', 'es'];

/**
 * Ingreso con Google o con la cuenta anónima de la demo. Con un usuario, vuelve a la ruta que pidió ingreso (o al
 * inicio); la demo va a /demo.
 */
export function SignIn() {
  const t = useT();
  const [lang, setLang] = useLang();
  const { user } = useSession();
  const location = useLocation();
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle');
  const [target, setTarget] = useState<string | null>(null);

  const from = (location.state as { from?: unknown } | null)?.from;
  if (user) return <Navigate to={target ?? (typeof from === 'string' ? from : '/')} replace />;

  async function run(signIn: () => Promise<void>, after: string | null) {
    setState('working');
    setTarget(after);
    try {
      await signIn();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && CANCELLED.has(code)) {
        setState('idle');
        return;
      }
      console.error('No se pudo ingresar', error);
      setState('error');
    }
  }

  return (
    <section className="tz-signin">
      <h1 className="tz-signin__title">{t('signin.title')}</h1>
      <p className="tz-lead">{t('signin.lead')}</p>
      {/* Los casilleros de una tira, vacíos: lo que el docente imprime. */}
      <div className="tz-signin__boxes" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      <div className="tz-signin__actions">
        <Button onClick={() => void run(signInWithGoogle, null)} disabled={state === 'working'}>
          {t('signin.google')}
        </Button>
        <div className="tz-signin__demo">
          <Button variant="secondary" onClick={() => void run(signInForDemo, '/demo')} disabled={state === 'working'}>
            {t('signin.demo')}
          </Button>
          <p className="tz-muted">{t('signin.demoHint')}</p>
        </div>
      </div>
      <p className="tz-signin__status" role="status">
        {state === 'working' ? t('signin.working') : ''}
      </p>
      {state === 'error' && (
        <p className="tz-error-text" role="alert">
          {t('signin.error')}
        </p>
      )}
      <div className="tz-segmented" role="group" aria-label={t('signin.language')}>
        {LANGS.map((l) => (
          <button key={l} type="button" className="tz-segmented__option" lang={l} aria-pressed={l === lang} onClick={() => setLang(l)}>
            {LANGUAGE_NAMES[l]}
          </button>
        ))}
      </div>
    </section>
  );
}

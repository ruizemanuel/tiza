import { useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { signInWithGoogle } from '../../data/auth';
import { useLang, useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { Button, ButtonLink } from '../components/ui';
import { useSession } from '../session';

/** When the teacher closes the Google window or opens another: it is not an error to show. */
const CANCELLED = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

const LANGS: readonly Lang[] = ['en', 'es'];

/**
 * Sign-in with Google. With a user, it goes back to the route that asked for sign-in (or to the home). "Try the demo"
 * only leads to /demo, which opens the anonymous account with its single button: so the judge presses only once.
 */
export function SignIn() {
  const t = useT();
  const [lang, setLang] = useLang();
  const { user } = useSession();
  const location = useLocation();
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle');

  const from = (location.state as { from?: unknown } | null)?.from;
  if (user) return <Navigate to={typeof from === 'string' ? from : '/'} replace />;

  async function google() {
    setState('working');
    try {
      await signInWithGoogle();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && CANCELLED.has(code)) {
        setState('idle');
        return;
      }
      console.error('could not sign in', error);
      setState('error');
    }
  }

  return (
    <section className="tz-signin">
      <h1 className="tz-signin__title">{t('signin.title')}</h1>
      <p className="tz-lead">{t('signin.lead')}</p>
      {/* The boxes of a slip, empty: what the teacher prints. */}
      <div className="tz-signin__boxes" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
      <div className="tz-signin__actions">
        <Button onClick={() => void google()} disabled={state === 'working'}>
          {t('signin.google')}
        </Button>
        <div className="tz-signin__demo">
          <ButtonLink to="/demo" variant="secondary">
            {t('signin.demo')}
          </ButtonLink>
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

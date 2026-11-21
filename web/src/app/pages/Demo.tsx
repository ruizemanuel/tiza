import { useState } from 'react';
import { useNavigate } from 'react-router';
import { signInForDemo, signOutUser } from '../../data/auth';
import { useT } from '../../i18n/i18n';
import { useClassKeys } from '../classes/roster';
import { Button, PageHeader } from '../components/ui';
import { useSession } from '../session';

type Failure = 'offline' | 'signin' | 'signout' | 'seed';
type State = { kind: 'idle' } | { kind: 'working' } | { kind: 'failed'; failure: Failure };

const FAILURE_TEXT = {
  offline: 'demo.error.offline',
  signin: 'demo.error.signin',
  signout: 'demo.error.signout',
  seed: 'demo.error.seed',
} as const;

/**
 * /demo, la entrada de los jueces (spec §9): pública, con un solo botón. Sin sesión, "Probar Tiza sin cuenta" entra con
 * la cuenta anónima, siembra el curso de la demo (ensureDemoSeeded, idempotente) y abre la captura del ticket de la
 * demo, donde lo primero es "Usar fotos de ejemplo". Con la cuenta anónima ya abierta, sigue con la misma. Con Google,
 * la demo corre en una sesión de invitado aparte: el botón sale de la cuenta y después hace lo mismo, así el curso de
 * la demo nunca entra en una cuenta de Google. Un error se dice en llano; el detalle va a la consola. El código que
 * siembra (con el ticket de la demo) se carga al pulsar.
 */
export function Demo() {
  const t = useT();
  const navigate = useNavigate();
  const keys = useClassKeys();
  const { user, online } = useSession();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const working = state.kind === 'working';

  async function start() {
    if (working) return;
    if (!online) {
      setState({ kind: 'failed', failure: 'offline' });
      return;
    }
    setState({ kind: 'working' });
    if (user && !user.isAnonymous) {
      try {
        await signOutUser();
      } catch (error) {
        console.error('No se pudo salir de la cuenta para abrir la demo', error);
        setState({ kind: 'failed', failure: 'signout' });
        return;
      }
    }
    let uid: string;
    try {
      uid = user?.isAnonymous ? user.uid : await signInForDemo();
    } catch (error) {
      console.error('No se pudo abrir la sesión de la demo', error);
      setState({ kind: 'failed', failure: 'signin' });
      return;
    }
    try {
      const { ensureDemoSeeded } = await import('../../demo/seedDemo');
      const { ticketId } = await ensureDemoSeeded(uid, keys);
      navigate(`/ticket/${ticketId}/capture`);
    } catch (error) {
      console.error('No se pudo preparar el curso de la demo', error);
      setState({ kind: 'failed', failure: 'seed' });
    }
  }

  const google = user !== null && !user.isAnonymous;
  const label = google ? t('demo.switch') : user?.isAnonymous ? t('demo.continue') : t('demo.start');

  return (
    <>
      <PageHeader title={t('page.demo')} lead={t('demo.lead')} />
      <p className="tz-muted">{t(google ? 'demo.google' : 'demo.guest')}</p>
      <div className="tz-actions">
        <Button onClick={() => void start()} disabled={working}>
          {label}
        </Button>
      </div>
      <p className="tz-status" role="status">
        {working ? t('demo.working') : ''}
      </p>
      {state.kind === 'failed' && (
        <p className="tz-error-text" role="alert">
          {t(FAILURE_TEXT[state.failure])}
        </p>
      )}
    </>
  );
}

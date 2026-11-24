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
 * /demo, the judges' entry (spec §9): public, with a single button. Without a session, "Try Tiza without an account"
 * signs in with the anonymous account, seeds the demo class (ensureDemoSeeded, idempotent) and opens the capture of the
 * demo ticket, where the first thing is "Use sample photos". With the anonymous account already open, it goes on with
 * the same one. With Google, the demo runs in a separate guest session: the button signs out of the account and then
 * does the same, so the demo class never enters a Google account. An error is told in plain words; the detail goes to
 * the console. The code that seeds (with the demo ticket) is loaded on press.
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
        console.error('could not sign out of the account to open the demo', error);
        setState({ kind: 'failed', failure: 'signout' });
        return;
      }
    }
    let uid: string;
    try {
      uid = user?.isAnonymous ? user.uid : await signInForDemo();
    } catch (error) {
      console.error('could not open the demo session', error);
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

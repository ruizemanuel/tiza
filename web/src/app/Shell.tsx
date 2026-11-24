import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import type { TizaConfig } from '../data/remoteConfig';
import { subscribeWriteErrors } from '../data/repo';
import { useT } from '../i18n/i18n';
import { Banner } from './components/ui';
import { ReadingContext, useEngine } from './reading/useEngine';
import { useSession } from './session';
import { useUpdateNotice } from './useUpdateNotice';

/** The users for whom retention already ran in this page load. */
const retained = new Set<string>();

/**
 * Image retention (spec §8), once per user and page load, when the user is known and online (offline it would do
 * nothing): with the days and the policy of the configuration at that moment. The code is loaded separately; a failure
 * goes only to the console.
 */
function useRetention(uid: string | null, online: boolean, config: TizaConfig): void {
  const latest = useRef(config);
  useEffect(() => {
    latest.current = config;
  });
  useEffect(() => {
    if (!uid || !online || retained.has(uid)) return;
    retained.add(uid);
    const { retentionDays, arbiterAutoAccept } = latest.current;
    import('../data/retention')
      .then(({ runRetention }) => runRetention(uid, Date.now(), { retentionDays, policy: { arbiterAutoAccept } }))
      .catch((error: unknown) => console.error('image retention failed', error));
  }, [uid, online]);
}

/**
 * The frame of every page of the product: the bar with the brand and the navigation, the project-wide notices (offline,
 * cloud images off, a change the server rejected, the demo while the user is anonymous, a new version of the app
 * waiting) and the content. With a user, it starts this device's reading (useEngine: the local capability, the
 * heartbeat and the engine, in a single tab per browser) and offers it to the pages in ReadingContext, and runs
 * retention.
 */
export function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { user, config, online } = useSession();
  const [writeFailed, setWriteFailed] = useState(false);
  const reading = useEngine();
  const update = useUpdateNotice();
  useRetention(user?.uid ?? null, online, config);

  useEffect(
    () =>
      subscribeWriteErrors((e) => {
        // The teacher sees a notice without codes; the detail stays in the console.
        console.error(`${e.op}: the server rejected the write of ${e.path} (${e.code})`, e.message);
        setWriteFailed(true);
      }),
    [],
  );

  return (
    <ReadingContext value={reading}>
      <a className="tz-skip-link" href="#tz-main">
        {t('common.skipToContent')}
      </a>
      <header className="tz-bar">
        <div className="tz-bar__inner">
          {user ? (
            <Link to="/" className="tz-wordmark">
              Tiza
            </Link>
          ) : (
            <span className="tz-wordmark">Tiza</span>
          )}
          {user && (
            <nav className="tz-nav" aria-label={t('nav.label')}>
              <NavLink to="/" end className="tz-nav__link">
                {t('nav.home')}
              </NavLink>
              <NavLink to="/settings" className="tz-nav__link">
                {t('nav.settings')}
              </NavLink>
            </nav>
          )}
        </div>
      </header>
      <div className="tz-notices">
        {user?.isAnonymous && <Banner tone="info">{t('shell.demo')}</Banner>}
        {!online && <Banner tone="info">{t('shell.offline')}</Banner>}
        {!config.cloudImagesEnabled && <Banner tone="warning">{t('shell.cloudImagesOff')}</Banner>}
        {update.ready && (
          <Banner tone="info" action={{ label: t('shell.updateReload'), onClick: update.reload }} onDismiss={update.dismiss}>
            {t('shell.updateReady')}
          </Banner>
        )}
        {writeFailed && (
          <Banner tone="error" alert onDismiss={() => setWriteFailed(false)}>
            {t('shell.writeError')}
          </Banner>
        )}
      </div>
      <main id="tz-main" className="tz-main" tabIndex={-1}>
        {children}
      </main>
    </ReadingContext>
  );
}

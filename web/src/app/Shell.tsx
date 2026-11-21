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

/** Los usuarios con los que ya corrió la retención en esta carga de la página. */
const retained = new Set<string>();

/**
 * La retención de imágenes (spec §8), una vez por usuario y carga de la página, al conocerse el usuario y con conexión
 * (sin ella no haría nada): con los días y la política de la configuración de ese momento. El código se carga aparte;
 * una falla va solo a la consola.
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
      .catch((error: unknown) => console.error('La retención de imágenes falló', error));
  }, [uid, online]);
}

/**
 * El marco de toda página del producto: la barra con la marca y la navegación, los avisos de todo el proyecto (sin
 * conexión, imágenes en la nube apagadas, un cambio que el servidor rechazó, la demo mientras el usuario es anónimo,
 * una versión nueva de la app esperando) y el contenido. Con un usuario, arranca la lectura de este equipo (useEngine:
 * la capacidad local, el latido y el motor, en una sola pestaña por navegador) y la ofrece a las páginas en
 * ReadingContext, y corre la retención.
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
        // El docente ve un aviso sin códigos; el detalle queda en la consola.
        console.error(`${e.op}: el servidor rechazó la escritura de ${e.path} (${e.code})`, e.message);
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

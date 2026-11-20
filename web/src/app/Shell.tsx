import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { startHeartbeat } from '../data/device';
import { subscribeWriteErrors } from '../data/repo';
import { useT } from '../i18n/i18n';
import { Banner } from './components/ui';
import { useSession } from './session';

/** Si este navegador puede leer tiras en local. El latido lo consulta en cada aviso. */
const canReadLocal = (): boolean => false;

/**
 * El marco de toda página del producto: la barra con la marca y la navegación, los avisos de todo el proyecto (sin
 * conexión, imágenes en la nube apagadas, un cambio que el servidor rechazó) y el contenido. Con un usuario, avisa
 * cada tanto que este equipo está activo.
 */
export function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { user, config, online } = useSession();
  const [writeFailed, setWriteFailed] = useState(false);
  const uid = user?.uid;

  useEffect(() => (uid ? startHeartbeat(uid, canReadLocal) : undefined), [uid]);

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
    <>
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
        {!online && <Banner tone="info">{t('shell.offline')}</Banner>}
        {!config.cloudImagesEnabled && <Banner tone="warning">{t('shell.cloudImagesOff')}</Banner>}
        {writeFailed && (
          <Banner tone="error" alert onDismiss={() => setWriteFailed(false)}>
            {t('shell.writeError')}
          </Banner>
        )}
      </div>
      <main id="tz-main" className="tz-main" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}

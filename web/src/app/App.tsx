import { useCallback } from 'react';
import { I18nProvider } from '../i18n/i18n';
import type { Lang } from '../i18n/strings';
import { AppRoutes } from './routes';
import { SessionProvider, useSession } from './session';
import { Shell } from './Shell';
import './theme.css';

/** El idioma de la interfaz sale de los ajustes de la sesión; cambiarlo los guarda. */
function LocalizedApp() {
  const { settings, saveSettings } = useSession();
  const onLangChange = useCallback(
    (lang: Lang) => {
      saveSettings({ uiLanguage: lang }).catch((error: unknown) => console.error('No se pudo guardar el idioma', error));
    },
    [saveSettings],
  );
  return (
    <I18nProvider lang={settings.uiLanguage} onLangChange={onLangChange}>
      <div className="tz-app">
        <Shell>
          <AppRoutes />
        </Shell>
      </div>
    </I18nProvider>
  );
}

/** El producto: todo lo que no es /lab. */
export function App() {
  return (
    <SessionProvider>
      <LocalizedApp />
    </SessionProvider>
  );
}

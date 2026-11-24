import { useCallback } from 'react';
import { I18nProvider } from '../i18n/i18n';
import type { Lang } from '../i18n/strings';
import { AppRoutes } from './routes';
import { SessionProvider, useSession } from './session';
import { Shell } from './Shell';
import './theme.css';

/** The interface language comes from the session settings; changing it saves them. */
function LocalizedApp() {
  const { settings, saveSettings } = useSession();
  const onLangChange = useCallback(
    (lang: Lang) => {
      saveSettings({ uiLanguage: lang }).catch((error: unknown) => console.error('could not save the language', error));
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

/** The product: everything that is not /lab. */
export function App() {
  return (
    <SessionProvider>
      <LocalizedApp />
    </SessionProvider>
  );
}

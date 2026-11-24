import { useState } from 'react';
import type { ImagePreference } from '@tiza/shared';
import { signOutUser } from '../../data/auth';
import type { SettingsDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { Button, PageHeader } from '../components/ui';
import { useSession } from '../session';

const PREFERENCES: readonly ImagePreference[] = ['devices_only', 'auto', 'cloud'];
const LANGS: readonly Lang[] = ['en', 'es'];

type Section = 'images' | 'language' | 'account';
type Status = { section: Section; state: 'saved' | 'error' } | null;

/**
 * The settings: the image preference (spec §6.4), the interface language and sign-out. Each change is saved when it is
 * chosen; "Saved" means it stayed on this device, and it uploads when there is a connection.
 */
export function Settings() {
  const t = useT();
  const { user, config, settings, saveSettings } = useSession();
  const [status, setStatus] = useState<Status>(null);

  async function change(section: Section, patch: Partial<SettingsDoc>) {
    setStatus(null);
    try {
      await saveSettings(patch);
      setStatus({ section, state: 'saved' });
    } catch (error) {
      console.error('could not save the settings', error);
      setStatus({ section, state: 'error' });
    }
  }

  async function signOut() {
    setStatus(null);
    try {
      await signOutUser();
    } catch (error) {
      console.error('could not sign out', error);
      setStatus({ section: 'account', state: 'error' });
    }
  }

  function statusLine(section: Section, errorKey: 'settings.saveError' | 'settings.signOutError' = 'settings.saveError') {
    const mine = status?.section === section ? status.state : null;
    return (
      <p className={mine === 'error' ? 'tz-status tz-error-text' : 'tz-status'} role="status">
        {mine === 'saved' ? t('settings.saved') : mine === 'error' ? t(errorKey) : ''}
      </p>
    );
  }

  return (
    <>
      <PageHeader title={t('nav.settings')} />

      <fieldset className="tz-fieldset">
        <legend className="tz-legend">{t('settings.images.title')}</legend>
        <p className="tz-muted">{t('settings.images.hint')}</p>
        <div className="tz-choices">
          {PREFERENCES.map((preference) => (
            <label key={preference} className="tz-choice">
              <input
                type="radio"
                name="imagePreference"
                value={preference}
                checked={settings.imagePreference === preference}
                onChange={() => void change('images', { imagePreference: preference })}
              />
              <span className="tz-choice__body">
                <span className="tz-choice__title">
                  {t(`settings.images.${preference}.title`)}
                  {preference === 'auto' && <span className="tz-tag">{t('settings.images.default')}</span>}
                </span>
                <span className="tz-choice__text">{t(`settings.images.${preference}.body`)}</span>
                {preference === 'auto' && !config.arbiterAutoAccept && (
                  <span className="tz-choice__text">{t('settings.images.auto.tiebreakOff')}</span>
                )}
              </span>
            </label>
          ))}
        </div>
        {statusLine('images')}
      </fieldset>

      <fieldset className="tz-fieldset">
        <legend className="tz-legend">{t('settings.language.title')}</legend>
        <p className="tz-muted">{t('settings.language.hint')}</p>
        <div className="tz-choices tz-choices--inline">
          {LANGS.map((lang) => (
            <label key={lang} className="tz-choice tz-choice--compact">
              <input
                type="radio"
                name="uiLanguage"
                value={lang}
                checked={settings.uiLanguage === lang}
                onChange={() => void change('language', { uiLanguage: lang })}
              />
              <span className="tz-choice__title" lang={lang}>
                {LANGUAGE_NAMES[lang]}
              </span>
            </label>
          ))}
        </div>
        {statusLine('language')}
      </fieldset>

      <section className="tz-fieldset" aria-labelledby="tz-account-title">
        <h2 id="tz-account-title" className="tz-legend">
          {t('settings.account.title')}
        </h2>
        {user?.isAnonymous ? (
          <>
            <p>{t('settings.account.demo')}</p>
            <p className="tz-muted">{t('settings.account.demoHint')}</p>
          </>
        ) : (
          <p>{user?.displayName ? t('settings.account.google', { name: user.displayName }) : t('settings.account.googleNoName')}</p>
        )}
        <div className="tz-actions">
          <Button variant="secondary" onClick={() => void signOut()}>
            {t('settings.signOut')}
          </Button>
        </div>
        {statusLine('account', 'settings.signOutError')}
      </section>
    </>
  );
}

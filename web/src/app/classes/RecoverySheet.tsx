import { createPortal } from 'react-dom';
import { useLang, useT } from '../../i18n/i18n';

/**
 * The printed sheet of the recovery code: the class, the grade, the code, the date and how to use it. It never carries
 * student names. It goes directly in <body>, outside the app: it is not seen on screen and, while mounted, when
 * printing (with "Print" or from the browser) only it comes out (theme.css, `.tz-recovery-sheet`).
 */
export function RecoverySheet({ name, grade, code, createdAt }: { name: string; grade: string; code: string; createdAt: number }) {
  const t = useT();
  const [lang] = useLang();
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(createdAt);
  return createPortal(
    <div className="tz-recovery-sheet" lang={lang}>
      <p className="tz-recovery-sheet__brand">Tiza</p>
      <h1 className="tz-recovery-sheet__title">{t('recovery.codeLabel')}</h1>
      <p>{t('recovery.sheet.class', { name })}</p>
      <p>{t('class.grade', { grade })}</p>
      <p>{t('recovery.sheet.date', { date })}</p>
      {/* The code is a secret: the page's translation does not send it, like the one shown on screen. */}
      <p className="tz-recovery-sheet__code" translate="no">
        {code}
      </p>
      <ul className="tz-recovery-sheet__steps">
        <li>{t('recovery.sheet.use')}</li>
        <li>{t('recovery.sheet.chars')}</li>
        <li>{t('recovery.sheet.keep')}</li>
      </ul>
    </div>,
    document.body,
  );
}

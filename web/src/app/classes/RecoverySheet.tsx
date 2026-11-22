import { createPortal } from 'react-dom';
import { useLang, useT } from '../../i18n/i18n';

/**
 * La hoja impresa del código de recuperación: el curso, el grado, el código, la fecha y cómo usarlo. Nunca lleva
 * nombres de alumnos. Va directo en <body>, fuera de la app: en pantalla no se ve y, mientras está montada, al imprimir
 * (con "Imprimir" o desde el navegador) sale solo ella (theme.css, `.tz-recovery-sheet`).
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
      {/* El código es un secreto: la traducción de la página no lo manda, como el que se ve en pantalla. */}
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

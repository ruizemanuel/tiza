import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { generateClassKey, sealRoster } from '../../crypto/envelope';
import type { Roster } from '../../crypto/envelope';
import { encodeRecoveryCode } from '../../crypto/recoveryCode';
import { createClass, newClassId } from '../../data/repo';
import type { ClassDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { NamesField } from '../classes/NamesField';
import { RecoverySheet } from '../classes/RecoverySheet';
import { parseNamesText, useClassKeys } from '../classes/roster';
import type { ClassKeys } from '../classes/roster';
import { Banner, Button, PageHeader } from '../components/ui';
import { useSession } from '../session';

const LANGS: readonly Lang[] = ['en', 'es'];

/** De 1 a 99, sin ceros a la izquierda: el campo del número de lista en el QR de la tira es `[1-9][0-9]?`. */
const SEAT_COUNT = /^[1-9][0-9]?$/;

interface Created {
  classId: string;
  name: string;
  grade: string;
  code: string;
  createdAt: number;
}

type ClassFields = Pick<ClassDoc, 'name' | 'grade' | 'language' | 'seatCount'>;

/**
 * El orden importa: el id existe antes del sobre (que va atado a él), y la clave se guarda en este equipo antes de
 * crear el curso. Si no se puede guardar, no se crea nada (`key_not_saved`). La lista se sella siempre, también sin
 * nombres (`{ names: {} }`): así toda clave escaneada o tipeada después se puede comprobar contra ella.
 */
async function createClassWithKey(uid: string, keys: ClassKeys, fields: ClassFields, roster: Roster): Promise<Created | 'key_not_saved'> {
  const classId = newClassId(uid);
  const key = generateClassKey();
  try {
    await keys.save(classId, key);
  } catch (error) {
    console.error('No se pudo guardar la clave del curso en este equipo', error);
    return 'key_not_saved';
  }
  const sealed = await sealRoster(key, classId, roster);
  const createdAt = Date.now();
  await createClass(uid, { ...fields, roster: sealed, createdAt, demo: false }, classId);
  return { classId, name: fields.name, grade: fields.grade, code: await encodeRecoveryCode(key), createdAt };
}

/**
 * Crear un curso: nombre, grado, idioma, cantidad de alumnos y, si se quiere, los nombres. Al crear: un id nuevo, la
 * clave del curso guardada en este equipo (si no se puede guardar, no se crea nada), la lista sellada con la clave y
 * atada al id (también sin nombres) y el curso guardado. Después, el código de recuperación con "Imprimir" y
 * "Lo guardé", que hace falta para seguir.
 */
export function NewClass() {
  const t = useT();
  const [uiLang] = useLang();
  const { user } = useSession();
  const keys = useClassKeys();
  const id = useId();
  const [name, setName] = useState('');
  const [grade, setGrade] = useState('');
  // El idioma del curso sigue al de la interfaz hasta que el docente elige uno: al cargar la página directo, los
  // ajustes guardados llegan después del primer render.
  const [chosenLanguage, setChosenLanguage] = useState<Lang | null>(null);
  const language = chosenLanguage ?? uiLang;
  const [seats, setSeats] = useState('');
  const [names, setNames] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'key' | 'create' | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  if (created) return <RecoveryStep created={created} />;

  const seatCount = SEAT_COUNT.test(seats.trim()) ? Number(seats.trim()) : null;
  const parsed = seatCount === null ? null : parseNamesText(names, seatCount);
  const errors = {
    name: !name.trim(),
    grade: !grade.trim(),
    seats: seatCount === null,
    names: (parsed?.problems.length ?? 0) > 0,
  };
  const fieldId = (field: keyof typeof errors) => `${id}-${field}`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !user) return;
    setFailure(null);
    const firstInvalid = (Object.keys(errors) as (keyof typeof errors)[]).find((field) => errors[field]);
    if (firstInvalid || seatCount === null || !parsed) {
      setShowErrors(true);
      document.getElementById(fieldId(firstInvalid ?? 'seats'))?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await createClassWithKey(user.uid, keys, { name: name.trim(), grade: grade.trim(), language, seatCount }, parsed.roster);
      if (result === 'key_not_saved') setFailure('key');
      else setCreated(result);
    } catch (error) {
      console.error('No se pudo crear el curso', error);
      setFailure('create');
    } finally {
      setBusy(false);
    }
  }

  const invalid = (field: keyof typeof errors) => showErrors && errors[field];
  const errorLine = (field: 'name' | 'grade' | 'seats', key: 'classNew.error.name' | 'classNew.error.grade' | 'classNew.error.seatCount') =>
    invalid(field) && (
      <p className="tz-field__error tz-error-text" id={`${fieldId(field)}-error`}>
        {t(key)}
      </p>
    );
  const describedBy = (field: 'name' | 'grade' | 'seats', hint?: string) =>
    [hint, invalid(field) ? `${fieldId(field)}-error` : null].filter(Boolean).join(' ') || undefined;

  return (
    <>
      <PageHeader title={t('page.classNew')} lead={t('classNew.lead')} />
      <form className="tz-form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="tz-field">
          <label className="tz-label" htmlFor={fieldId('name')}>
            {t('classNew.name')}
          </label>
          <input
            id={fieldId('name')}
            className="tz-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('classNew.namePlaceholder')}
            autoComplete="off"
            aria-invalid={invalid('name')}
            aria-describedby={describedBy('name')}
          />
          {errorLine('name', 'classNew.error.name')}
        </div>

        <div className="tz-field">
          <label className="tz-label" htmlFor={fieldId('grade')}>
            {t('classNew.grade')}
          </label>
          <p className="tz-hint" id={`${fieldId('grade')}-hint`}>
            {t('classNew.gradeHint')}
          </p>
          <input
            id={fieldId('grade')}
            className="tz-input tz-input--short"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
            autoComplete="off"
            aria-invalid={invalid('grade')}
            aria-describedby={describedBy('grade', `${fieldId('grade')}-hint`)}
          />
          {errorLine('grade', 'classNew.error.grade')}
        </div>

        <fieldset className="tz-field tz-field--group">
          <legend className="tz-label">{t('classNew.language')}</legend>
          <p className="tz-hint">{t('classNew.languageHint')}</p>
          <div className="tz-choices tz-choices--inline">
            {LANGS.map((lang) => (
              <label key={lang} className="tz-choice tz-choice--compact">
                <input type="radio" name="classLanguage" value={lang} checked={language === lang} onChange={() => setChosenLanguage(lang)} />
                <span className="tz-choice__title" lang={lang}>
                  {LANGUAGE_NAMES[lang]}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="tz-field">
          <label className="tz-label" htmlFor={fieldId('seats')}>
            {t('classNew.seatCount')}
          </label>
          <p className="tz-hint" id={`${fieldId('seats')}-hint`}>
            {t('classNew.seatCountHint')}
          </p>
          <input
            id={fieldId('seats')}
            className="tz-input tz-input--short"
            type="number"
            inputMode="numeric"
            min={1}
            max={99}
            step={1}
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
            aria-invalid={invalid('seats')}
            aria-describedby={describedBy('seats', `${fieldId('seats')}-hint`)}
          />
          {errorLine('seats', 'classNew.error.seatCount')}
        </div>

        <NamesField
          id={fieldId('names')}
          value={names}
          onChange={setNames}
          seatCount={seatCount}
          invalid={invalid('names')}
          label={t('classNew.names')}
        />
        {invalid('names') && <p className="tz-field__error tz-error-text">{t('classNew.error.names')}</p>}

        {failure && (
          <Banner tone="error" alert>
            {t(failure === 'key' ? 'classNew.keyError' : 'classNew.createError')}
          </Banner>
        )}
        <div className="tz-actions">
          <Button type="submit" disabled={busy}>
            {busy ? t('classNew.creating') : t('classNew.create')}
          </Button>
        </div>
      </form>
    </>
  );
}

/** El código de recuperación del curso recién creado. "Ir al curso" pide marcar antes "Lo guardé". */
function RecoveryStep({ created }: { created: Created }) {
  const t = useT();
  const navigate = useNavigate();
  const [saved, setSaved] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  // El formulario desaparece: el foco pasa al título, así un lector de pantalla anuncia el paso nuevo.
  useEffect(() => title.current?.focus(), []);

  return (
    <>
      <header className="tz-page-header">
        <h1 className="tz-page-title" ref={title} tabIndex={-1}>
          {t('recovery.title', { name: created.name })}
        </h1>
        <p className="tz-lead">{t('recovery.lead')}</p>
      </header>
      <section className="tz-recovery" aria-label={t('recovery.codeLabel')}>
        <p className="tz-code" translate="no">
          {created.code}
        </p>
        <p className="tz-muted">{t('recovery.keep')}</p>
        <div className="tz-actions">
          <Button variant="secondary" onClick={() => window.print()}>
            {t('recovery.print')}
          </Button>
        </div>
        <label className="tz-check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          <span>{t('recovery.saved')}</span>
        </label>
        <div className="tz-actions">
          <Button disabled={!saved} onClick={() => navigate(`/class/${created.classId}`, { replace: true })}>
            {t('recovery.continue')}
          </Button>
        </div>
      </section>
      <RecoverySheet name={created.name} grade={created.grade} code={created.code} createdAt={created.createdAt} />
    </>
  );
}

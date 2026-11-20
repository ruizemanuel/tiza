import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { newTicketId } from '@tiza/shared';
import type { GenerateTicketInput } from '@tiza/shared';
import type { ModelClient } from '../../ai/modelClient';
import { runTextTask } from '../../ai/textTask';
import { privacyViolationField } from '../../ai/runTask';
import type { TaskFailure } from '../../ai/runTask';
import { saveTicket, subscribeClasses } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { ClassDoc, TicketDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { useRoster } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { Banner, Button, ButtonLink, PageHeader } from '../components/ui';
import { useSession } from '../session';
import { blankDraft, draftFromOutput } from '../tickets/draft';
import type { TicketDraft } from '../tickets/draft';

const LANGS: readonly Lang[] = ['en', 'es'];
const COUNTS: readonly GenerateTicketInput['questionCount'][] = [4, 5];

/**
 * El cliente de AI Logic, creado una sola vez y recién al generar: Firebase AI no entra en la carga de la página. Si
 * el módulo no se pudo cargar, el próximo pedido lo vuelve a intentar.
 */
let modelClient: Promise<ModelClient> | null = null;
function appModelClient(): Promise<ModelClient> {
  modelClient ??= import('../../ai/firebaseModelClient').then(
    (m) => m.createFirebaseModelClient(),
    (error: unknown) => {
      modelClient = null;
      throw error;
    },
  );
  return modelClient;
}

/** Un número en [0, 1) de `crypto.getRandomValues`, para el id del ticket. */
function cryptoRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/**
 * Los textos que nunca salen en una tarea de texto: los nombres de la lista abierta, completos y tal como están
 * guardados. Sin la lista abierta en este equipo (sin clave, con otra clave o sin nombres) no hay nombres en claro acá.
 */
function forbiddenNames(roster: RosterView): string[] {
  return roster.state === 'ok' && roster.names ? Object.values(roster.names) : [];
}

/** El documento de un ticket nuevo del curso: un borrador, todavía sin aprobar. */
function newTicketDoc(draft: TicketDraft, c: Entry<ClassDoc>, generatedBy: TicketDoc['generatedBy']): TicketDoc {
  return {
    ...draft,
    classId: c.id,
    status: 'draft',
    layoutId: 'T1',
    createdAt: Date.now(),
    approvedAt: null,
    generatedBy,
    groupOverrides: {},
    demo: c.doc.demo,
  };
}

/**
 * "Nuevo ticket": curso, tema, grado e idioma (por defecto los del curso) y 4 o 5 preguntas. "Generar" escribe el
 * borrador en la nube con los modelos de texto de Remote Config, sin que salga ningún nombre de la lista; "Empezar en
 * blanco" sirve sin conexión. El borrador se guarda como ticket `draft` y se abre el editor.
 */
export function TicketNew() {
  const t = useT();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const [params] = useSearchParams();
  const [classes, setClasses] = useState<Entry<ClassDoc>[] | 'failed' | null>(null);

  useEffect(() => {
    if (!uid) return undefined;
    return subscribeClasses(uid, setClasses, () => setClasses('failed'));
  }, [uid]);

  let body;
  if (classes === null) body = <p className="tz-muted">{t('common.loading')}</p>;
  else if (classes === 'failed') body = <p className="tz-muted">{t('ticketNew.loadError')}</p>;
  else if (classes.length === 0) {
    body = (
      <>
        <p className="tz-muted">{t('ticketNew.noClasses')}</p>
        <div className="tz-actions">
          <ButtonLink to="/class/new">{t('ticketNew.createClass')}</ButtonLink>
        </div>
      </>
    );
  } else body = <TicketForm uid={uid} classes={classes} initialClassId={params.get('classId')} />;

  return (
    <>
      <PageHeader title={t('page.ticketNew')} lead={t('ticketNew.lead')} />
      {body}
    </>
  );
}

/** `privacy_other`: un nombre en un campo que el docente no escribió; el texto no culpa al tema ni al grado. */
type Failure = TaskFailure | 'privacy_other' | 'save';

/** Los campos de la entrada que el docente escribe en esta página. */
const TYPED_FIELDS: readonly string[] = ['input.topic', 'input.grade'];

/** La falla que se muestra: una privacy_violation fuera del tema y del grado tiene su propio texto. */
function shownFailure(failure: TaskFailure, detail: string): Failure {
  if (failure !== 'privacy_violation') return failure;
  return TYPED_FIELDS.includes(privacyViolationField(detail) ?? '') ? failure : 'privacy_other';
}

function TicketForm({ uid, classes, initialClassId }: { uid: string; classes: Entry<ClassDoc>[]; initialClassId: string | null }) {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const { config, online } = useSession();
  const [classId, setClassId] = useState(() => (classes.some((c) => c.id === initialClassId) ? initialClassId! : classes[0].id));
  // Grado e idioma siguen al curso elegido hasta que el docente los cambia; al elegir otro curso, vuelven a los suyos.
  const [edited, setEdited] = useState<{ classId: string; grade?: string; language?: Lang }>({ classId });
  const [topic, setTopic] = useState('');
  const [questionCount, setQuestionCount] = useState<GenerateTicketInput['questionCount']>(5);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<'generate' | 'blank' | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  // Si el curso elegido desaparece (borrado en otro equipo), queda el primero.
  const chosen = classes.find((c) => c.id === classId) ?? classes[0];
  const own = edited.classId === chosen.id ? edited : { classId: chosen.id };
  const grade = own.grade ?? chosen.doc.grade;
  const language = own.language ?? chosen.doc.language;
  const roster = useRoster(chosen.id, chosen.doc.roster);

  const errors = { topic: !topic.trim(), grade: !grade.trim() };
  const fieldId = (field: string) => `${id}-${field}`;
  const invalid = (field: keyof typeof errors) => showErrors && errors[field];

  /** La entrada de la tarea, o null si falta el tema o el grado (y entonces se marcan). */
  function ticketInput(): GenerateTicketInput | null {
    const firstInvalid = (Object.keys(errors) as (keyof typeof errors)[]).find((field) => errors[field]);
    if (firstInvalid) {
      setShowErrors(true);
      document.getElementById(fieldId(firstInvalid))?.focus();
      return null;
    }
    return { topic: topic.trim(), grade: grade.trim(), language, questionCount };
  }

  async function create(draft: TicketDraft, generatedBy: TicketDoc['generatedBy']) {
    const ticketId = newTicketId(cryptoRandom);
    await saveTicket(uid, ticketId, newTicketDoc(draft, chosen, generatedBy));
    navigate(`/ticket/${ticketId}/edit`);
  }

  const canGenerate = online && roster.state !== 'loading' && busy === null;

  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (!canGenerate) return;
    const input = ticketInput();
    if (!input) return;
    setBusy('generate');
    setFailure(null);
    try {
      let client: ModelClient;
      try {
        client = await appModelClient();
      } catch (error) {
        console.error('No se pudo cargar el cliente de AI Logic', error);
        setFailure('model_error');
        return;
      }
      const r = await runTextTask(client, 'generate_ticket', input, config.textModels, forbiddenNames(roster));
      if (!r.ok) {
        // El detalle nunca trae un nombre: en privacy_violation es solo el campo.
        console.warn('No se pudo generar el ticket', { failure: r.failure, detail: r.detail, tried: r.tried });
        setFailure(shownFailure(r.failure, r.detail));
        return;
      }
      await create(draftFromOutput(r.json, input), { source: 'IN_CLOUD', model: r.model });
    } catch (error) {
      console.error('No se pudo generar o guardar el ticket', error);
      setFailure('save');
    } finally {
      setBusy(null);
    }
  }

  async function startBlank() {
    if (busy !== null) return;
    const input = ticketInput();
    if (!input) return;
    setBusy('blank');
    setFailure(null);
    try {
      await create(blankDraft(input), null);
    } catch (error) {
      console.error('No se pudo guardar el ticket', error);
      setFailure('save');
    } finally {
      setBusy(null);
    }
  }

  const describedBy = (field: keyof typeof errors, hint?: string) =>
    [hint, invalid(field) ? `${fieldId(field)}-error` : null].filter(Boolean).join(' ') || undefined;
  const errorLine = (field: keyof typeof errors) =>
    invalid(field) && (
      <p className="tz-field__error tz-error-text" id={`${fieldId(field)}-error`}>
        {t(field === 'topic' ? 'ticketNew.error.topic' : 'ticketNew.error.grade')}
      </p>
    );

  return (
    <form className="tz-form" onSubmit={(e) => void generate(e)} noValidate>
      <div className="tz-field">
        <label className="tz-label" htmlFor={fieldId('class')}>
          {t('ticketNew.class')}
        </label>
        <select id={fieldId('class')} className="tz-input" value={chosen.id} onChange={(e) => setClassId(e.target.value)}>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.doc.name}
            </option>
          ))}
        </select>
      </div>

      <div className="tz-field">
        <label className="tz-label" htmlFor={fieldId('topic')}>
          {t('ticketNew.topic')}
        </label>
        <p className="tz-hint" id={`${fieldId('topic')}-hint`}>
          {t('ticketNew.topicHint')}
        </p>
        <input
          id={fieldId('topic')}
          className="tz-input"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder={t('ticketNew.topicPlaceholder')}
          autoComplete="off"
          lang={language}
          aria-invalid={invalid('topic')}
          aria-describedby={describedBy('topic', `${fieldId('topic')}-hint`)}
        />
        {errorLine('topic')}
      </div>

      <div className="tz-field">
        <label className="tz-label" htmlFor={fieldId('grade')}>
          {t('ticketNew.grade')}
        </label>
        <input
          id={fieldId('grade')}
          className="tz-input tz-input--short"
          value={grade}
          onChange={(e) => setEdited({ ...own, grade: e.target.value })}
          autoComplete="off"
          aria-invalid={invalid('grade')}
          aria-describedby={describedBy('grade')}
        />
        {errorLine('grade')}
      </div>

      <fieldset className="tz-field tz-field--group">
        <legend className="tz-label">{t('ticketNew.language')}</legend>
        <div className="tz-choices tz-choices--inline">
          {LANGS.map((lang) => (
            <label key={lang} className="tz-choice tz-choice--compact">
              <input type="radio" name={fieldId('language')} value={lang} checked={language === lang} onChange={() => setEdited({ ...own, language: lang })} />
              <span className="tz-choice__title" lang={lang}>
                {LANGUAGE_NAMES[lang]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="tz-field tz-field--group">
        <legend className="tz-label">{t('ticketNew.questionCount')}</legend>
        <div className="tz-choices tz-choices--inline">
          {COUNTS.map((count) => (
            <label key={count} className="tz-choice tz-choice--compact">
              <input type="radio" name={fieldId('count')} value={count} checked={questionCount === count} onChange={() => setQuestionCount(count)} />
              <span className="tz-choice__title">{t('ticketNew.questions', { count })}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {failure && (
        <Banner tone="error" alert>
          {t(failure === 'save' ? 'ticketNew.saveError' : `ticketNew.failure.${failure}`)}
        </Banner>
      )}
      <div>
        <div className="tz-actions">
          <Button type="submit" disabled={!canGenerate} aria-describedby={fieldId('generate-note')}>
            {busy === 'generate' ? t('ticketNew.generating') : failure && failure !== 'save' ? t('ticketNew.retry') : t('ticketNew.generate')}
          </Button>
          <Button variant="secondary" onClick={() => void startBlank()} disabled={busy !== null}>
            {t('ticketNew.blank')}
          </Button>
        </div>
        <p className="tz-hint tz-status" id={fieldId('generate-note')}>
          {!online ? `${t('ticketNew.offline')} ${t('ticketNew.blankHint')}` : roster.state === 'loading' ? t('ticketNew.rosterLoading') : ''}
        </p>
      </div>
    </form>
  );
}

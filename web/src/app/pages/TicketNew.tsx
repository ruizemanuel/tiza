import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { GenerateTicketInput } from '@tiza/shared';
import { demoBudget, demoFailure, isDemoFailure, runWithAppClient } from '../../ai/appTask';
import type { DemoFailure } from '../../ai/appTask';
import { runTextTask } from '../../ai/textTask';
import { privacyViolationField } from '../../ai/runTask';
import type { TaskFailure } from '../../ai/runTask';
import { subscribeClasses } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { ClassDoc, TicketDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import type { Lang } from '../../i18n/strings';
import { forbiddenNames, useRoster } from '../classes/roster';
import { Banner, Button, ButtonLink, PageHeader } from '../components/ui';
import { useSession } from '../session';
import { blankDraft, draftFromOutput } from '../tickets/draft';
import type { TicketDraft } from '../tickets/draft';
import { saveDraftTicket } from '../tickets/newTicket';

const LANGS: readonly Lang[] = ['en', 'es'];
const COUNTS: readonly GenerateTicketInput['questionCount'][] = [4, 5];

/**
 * "New ticket": class, topic, grade and language (by default those of the class) and 4 or 5 questions. "Generate"
 * writes the draft in the cloud with the Remote Config text models, without any name from the list going out; "Start
 * blank" works offline. The draft is saved as a `draft` ticket and the editor is opened.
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

/**
 * `privacy_other`: a name in a field that the teacher did not write; the text does not blame the topic or the grade.
 * The demo's failures (DemoFailure) have their own text, the same on all pages.
 */
type Failure = TaskFailure | 'privacy_other' | 'save' | DemoFailure;

/** The fields of the input that the teacher types on this page. */
const TYPED_FIELDS: readonly string[] = ['input.topic', 'input.grade'];

/** The failure that is shown: a privacy_violation outside the topic and the grade has its own text. */
function shownFailure(failure: TaskFailure, detail: string): Failure {
  if (failure !== 'privacy_violation') return failure;
  return TYPED_FIELDS.includes(privacyViolationField(detail) ?? '') ? failure : 'privacy_other';
}

function TicketForm({ uid, classes, initialClassId }: { uid: string; classes: Entry<ClassDoc>[]; initialClassId: string | null }) {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const { user, config, online } = useSession();
  const [classId, setClassId] = useState(() => (classes.some((c) => c.id === initialClassId) ? initialClassId! : classes[0].id));
  // Grade and language follow the chosen class until the teacher changes them; when choosing another class, they go
  // back to its own.
  const [edited, setEdited] = useState<{ classId: string; grade?: string; language?: Lang }>({ classId });
  const [topic, setTopic] = useState('');
  const [questionCount, setQuestionCount] = useState<GenerateTicketInput['questionCount']>(5);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState<'generate' | 'blank' | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  // If the chosen class disappears (deleted on another device), the first one remains.
  const chosen = classes.find((c) => c.id === classId) ?? classes[0];
  const own = edited.classId === chosen.id ? edited : { classId: chosen.id };
  const grade = own.grade ?? chosen.doc.grade;
  const language = own.language ?? chosen.doc.language;
  const roster = useRoster(chosen.id, chosen.doc.roster);

  const errors = { topic: !topic.trim(), grade: !grade.trim() };
  const fieldId = (field: string) => `${id}-${field}`;
  const invalid = (field: keyof typeof errors) => showErrors && errors[field];

  /** The task input, or null if the topic or the grade is missing (and then they are marked). */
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
    const ticketId = await saveDraftTicket(uid, draft, { id: chosen.id, demo: chosen.doc.demo }, generatedBy);
    navigate(`/ticket/${ticketId}/edit`);
  }

  // Past the demo's daily cap, generating cannot go out until the next day, and each attempt would count one more call:
  // the button waits. "Start blank" keeps working.
  const canGenerate = online && roster.state !== 'loading' && busy === null && failure !== 'demo_limit';
  const retry = failure !== null && failure !== 'save' && !isDemoFailure(failure);

  async function generate(e?: FormEvent) {
    e?.preventDefault();
    if (!canGenerate) return;
    const input = ticketInput();
    if (!input) return;
    setBusy('generate');
    setFailure(null);
    try {
      const r = await runWithAppClient('could not generate the ticket', demoBudget(user, config), (client) =>
        runTextTask(client, 'generate_ticket', input, config.textModels, forbiddenNames(roster)),
      );
      if (!r.ok) {
        setFailure(demoFailure(r) ?? shownFailure(r.failure, r.detail));
        return;
      }
      await create(draftFromOutput(r.json, input), { source: 'IN_CLOUD', model: r.model });
    } catch (error) {
      console.error('could not generate or save the ticket', error);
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
      console.error('could not save the ticket', error);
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
          {t(failure === 'save' ? 'ticketNew.saveError' : isDemoFailure(failure) ? `failure.${failure}` : `ticketNew.failure.${failure}`)}
        </Banner>
      )}
      <div>
        <div className="tz-actions">
          <Button type="submit" disabled={!canGenerate} aria-describedby={fieldId('generate-note')}>
            {busy === 'generate' ? t('ticketNew.generating') : retry ? t('ticketNew.retry') : t('ticketNew.generate')}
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

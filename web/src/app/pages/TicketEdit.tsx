import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { ANSWER_TYPES, PROMPT_MAX_CHARS, QUESTIONS_PER_TICKET, parseTicketContent } from '@tiza/shared';
import type { AnswerType, ErrorMapEntry, Misconception, Question, TicketProblemCode } from '@tiza/shared';
import { saveTicket, subscribeTicket } from '../../data/repo';
import type { TicketDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { SourceBadge } from '../components/SourceBadge';
import { Banner, Button, ButtonLink } from '../components/ui';
import { useSession } from '../session';
import { draftReducer } from '../tickets/draft';
import type { DraftAction, TicketDraft } from '../tickets/draft';

/** Espera desde el último cambio hasta guardar el borrador. */
export const AUTOSAVE_MS = 1000;

type Translate = ReturnType<typeof useT>;
type Change = (action: DraftAction) => void;

function listOr<T>(value: T[] | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

/** El contenido del documento. Una lista que falta (un documento dañado) queda vacía: se ve como un problema más. */
function contentOf(doc: TicketDoc): TicketDraft {
  const { topic, grade, language } = doc;
  return { topic, grade, language, questions: listOr(doc.questions), misconceptions: listOr(doc.misconceptions), errorMap: listOr(doc.errorMap) };
}

function chars(text: string): number {
  return Array.from(text.trim()).length;
}

function isAnswerType(value: string): value is AnswerType {
  return (ANSWER_TYPES as readonly string[]).includes(value);
}

/** Si la entrada del mapa es de una pregunta del ticket: si no, no se ve bajo ninguna. */
function shownUnderQuestion(entry: ErrorMapEntry, questionCount: number): boolean {
  return Number.isInteger(entry.question) && entry.question >= 1 && entry.question <= questionCount;
}

/** Los problemas por ruta, en el orden de parseTicketContent. */
function byPath(problems: readonly { path: string; code: TicketProblemCode }[]): Map<string, TicketProblemCode[]> {
  const index = new Map<string, TicketProblemCode[]>();
  for (const { path, code } of problems) index.set(path, [...(index.get(path) ?? []), code]);
  return index;
}

/**
 * Si el editor muestra los problemas de `path` junto a un campo. Los demás (tema, grado, idioma, un mapa dañado, una
 * respuesta incorrecta de una pregunta que no existe) van a la lista de arriba.
 */
function hasField(path: string, draft: TicketDraft): boolean {
  if (/^questions(\[\d+\]\.(n|prompt|type|key))?$/.test(path)) return true;
  if (/^misconceptions(\[\d+\]\.(id|name|explanation|hint))?$/.test(path)) return true;
  const entry = /^errorMap\[(\d+)\](\.(answer|misconceptionId))?$/.exec(path);
  return entry !== null && shownUnderQuestion(draft.errorMap[Number(entry[1])], draft.questions.length);
}

function ProblemList({ id, codes }: { id?: string; codes: readonly TicketProblemCode[] }) {
  const t = useT();
  if (codes.length === 0) return null;
  return (
    <ul className="tz-field__problems tz-error-text" id={id}>
      {codes.map((code, i) => (
        <li key={i}>{t(`problem.${code}`, { max: PROMPT_MAX_CHARS })}</li>
      ))}
    </ul>
  );
}

/** La página de edición de `/ticket/:ticketId/edit`. TicketLayout ya muestra "no existe" y los errores de lectura. */
export function TicketEdit() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const [loaded, setLoaded] = useState<{ ticketId: string; doc: TicketDoc | null } | null>(null);

  useEffect(() => {
    if (!uid) return undefined;
    return subscribeTicket(uid, ticketId, (doc) => setLoaded({ ticketId, doc }));
  }, [uid, ticketId]);

  const current = loaded?.ticketId === ticketId ? loaded : null;
  if (!current) return <p className="tz-muted">{t('common.loading')}</p>;
  if (!current.doc) return null;
  return <TicketEditor key={ticketId} uid={uid} ticketId={ticketId} doc={current.doc} />;
}

/**
 * El editor de un borrador. Arranca con el contenido que había al abrirlo; desde ahí manda lo local, y cada cambio se
 * guarda solo, un segundo después del último, y enseguida al salir de la página. Las escrituras se cumplen al quedar
 * en este equipo (sirven sin conexión); un rechazo del servidor lo avisa el marco de la app. Un ticket aprobado, acá o
 * en otro equipo, ya no se edita ni se guarda como borrador.
 */
function TicketEditor({ uid, ticketId, doc }: { uid: string; ticketId: string; doc: TicketDoc }) {
  const t = useT();
  const [draft, dispatch] = useReducer(draftReducer, doc, contentOf);
  const [saveState, setSaveState] = useState<'saving' | 'saved' | 'error' | null>(null);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState(false);

  const docRef = useRef(doc);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);
  const touched = useRef(false); // el docente cambió algo: hasta entonces no hay nada que guardar
  const pending = useRef<TicketDraft | null>(null); // cambios locales todavía sin guardar
  const approved = useRef(false); // aprobado desde este editor: nada más se guarda como borrador
  const writes = useRef(0);

  const flush = useCallback(() => {
    const next = pending.current;
    if (!next || approved.current || docRef.current.status !== 'draft') return;
    pending.current = null;
    const write = ++writes.current;
    saveTicket(uid, ticketId, { ...docRef.current, ...next }).then(
      () => {
        if (write === writes.current && pending.current === null) setSaveState('saved');
      },
      (error: unknown) => {
        console.error('No se pudo guardar el borrador del ticket', error);
        if (write === writes.current) setSaveState('error');
      },
    );
  }, [uid, ticketId]);

  useEffect(() => {
    if (!touched.current) return undefined;
    pending.current = draft;
    setSaveState('saving');
    const timer = setTimeout(flush, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft, flush]);

  // Al salir de la página (otra ruta, otra pestaña que la cierra, recargar), lo pendiente se guarda enseguida.
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  const parsed = useMemo(() => parseTicketContent(draft), [draft]);
  const index = useMemo(() => byPath(parsed.ok ? [] : parsed.problems), [parsed]);
  const problems = parsed.ok ? [] : parsed.problems;
  const at = (path: string) => index.get(path) ?? [];

  if (doc.status === 'approved') return <ApprovedTicket ticketId={ticketId} doc={doc} />;

  const change: Change = (action) => {
    touched.current = true;
    dispatch(action);
  };

  async function approve() {
    if (!parsed.ok || approving) return;
    approved.current = true;
    pending.current = null;
    setApproving(true);
    setApproveError(false);
    try {
      await saveTicket(uid, ticketId, { ...docRef.current, ...parsed.ticket, status: 'approved', approvedAt: Date.now() });
    } catch (error) {
      console.error('No se pudo aprobar el ticket', error);
      approved.current = false;
      pending.current = draft;
      setApproveError(true);
      setApproving(false);
    }
  }

  const general = problems.filter((p) => !hasField(p.path, draft));
  const orphans = draft.errorMap.filter((e) => !shownUnderQuestion(e, draft.questions.length));

  return (
    <div className="tz-editor">
      <div className="tz-editor__bar">
        {doc.generatedBy && (
          <p className="tz-editor__source">
            <span>{t('ticketEdit.generated')}</span>
            <SourceBadge source={doc.generatedBy.source} task="generate" model={doc.generatedBy.model} />
          </p>
        )}
        <p className={saveState === 'error' ? 'tz-status tz-error-text' : 'tz-status'} role="status">
          {saveState === null ? '' : t(saveState === 'saving' ? 'ticketEdit.saving' : saveState === 'saved' ? 'ticketEdit.saved' : 'ticketEdit.saveError')}
        </p>
      </div>

      {(general.length > 0 || orphans.length > 0) && (
        <section className="tz-card tz-card--problems">
          <h2 className="tz-card__title">{t('ticketEdit.problems')}</h2>
          <ProblemList codes={general.filter((p) => !p.path.startsWith('errorMap[')).map((p) => p.code)} />
          {orphans.length > 0 && (
            <ul className="tz-map">
              {orphans.map((entry, i) => (
                <li key={i} className="tz-map__entry">
                  <span>{t('ticketEdit.mapOrphan', { answer: entry.answer })}</span>
                  <Button variant="quiet" onClick={() => change({ type: 'remove_map_entry', question: entry.question, answer: entry.answer })}>
                    {t('ticketEdit.remove')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <QuestionsSection draft={draft} at={at} change={change} />
      <MisconceptionsSection draft={draft} at={at} change={change} />

      <section className="tz-section">
        {approveError && (
          <Banner tone="error" alert>
            {t('ticketEdit.approveError')}
          </Banner>
        )}
        <p className="tz-hint" id={`${ticketId}-approve-hint`}>
          {problems.length > 0 ? t('ticketEdit.approveBlocked') : t('ticketEdit.approveHint')}
        </p>
        <div className="tz-actions">
          <Button onClick={() => void approve()} disabled={problems.length > 0 || approving} aria-describedby={`${ticketId}-approve-hint`}>
            {approving ? t('ticketEdit.approving') : t('ticketEdit.approve')}
          </Button>
        </div>
      </section>
    </div>
  );
}

type At = (path: string) => TicketProblemCode[];

/** Un campo de texto con su etiqueta y sus problemas debajo. */
function TextField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  codes: readonly TicketProblemCode[];
  lang: string;
  hint?: ReactNode;
  short?: boolean;
}) {
  const id = useId();
  const describedBy = [props.hint ? `${id}-hint` : null, props.codes.length > 0 ? `${id}-problems` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="tz-field">
      <label className="tz-label" htmlFor={id}>
        {props.label}
      </label>
      <input
        id={id}
        className={props.short ? 'tz-input tz-input--short' : 'tz-input'}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        lang={props.lang}
        autoComplete="off"
        aria-invalid={props.codes.length > 0}
        aria-describedby={describedBy}
      />
      {props.hint && (
        <p className="tz-hint" id={`${id}-hint`}>
          {props.hint}
        </p>
      )}
      <ProblemList id={`${id}-problems`} codes={props.codes} />
    </div>
  );
}

/** Subir, bajar y quitar, dentro de un grupo con el nombre del elemento. */
function ItemTools({ labelledBy, place, count, canRemove, onMove, onRemove }: {
  labelledBy: string;
  place: number;
  count: number;
  canRemove: boolean;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const t = useT();
  return (
    <div className="tz-card__tools" role="group" aria-labelledby={labelledBy}>
      <Button variant="quiet" disabled={place === 1} onClick={() => onMove(place - 1)}>
        {t('ticketEdit.moveUp')}
      </Button>
      <Button variant="quiet" disabled={place === count} onClick={() => onMove(place + 1)}>
        {t('ticketEdit.moveDown')}
      </Button>
      <Button variant="quiet" disabled={!canRemove} onClick={onRemove}>
        {t('ticketEdit.remove')}
      </Button>
    </div>
  );
}

function QuestionsSection({ draft, at, change }: { draft: TicketDraft; at: At; change: Change }) {
  const t = useT();
  const id = useId();
  const count = draft.questions.length;
  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <div className="tz-section__head">
        <h2 className="tz-section-title" id={`${id}-title`}>
          {t('ticketEdit.questions')}
        </h2>
        <Button variant="secondary" disabled={count >= QUESTIONS_PER_TICKET.max} onClick={() => change({ type: 'add_question' })}>
          {t('ticketEdit.addQuestion')}
        </Button>
      </div>
      <p className="tz-hint">{t('ticketEdit.questionLimits')}</p>
      <ProblemList codes={at('questions')} />
      <ol className="tz-cards">
        {draft.questions.map((q, i) => (
          <QuestionCard key={i} q={q} i={i} draft={draft} at={at} change={change} />
        ))}
      </ol>
    </section>
  );
}

function QuestionCard({ q, i, draft, at, change }: { q: Question; i: number; draft: TicketDraft; at: At; change: Change }) {
  const t = useT();
  const id = useId();
  const n = i + 1;
  const path = `questions[${i}]`;
  const edit = (patch: Partial<Omit<Question, 'n'>>) => change({ type: 'edit_question', n, patch });
  const typeCodes = at(`${path}.type`);
  const type = isAnswerType(q.type) ? q.type : '';

  return (
    <li className="tz-card">
      <div className="tz-card__head">
        <h3 className="tz-card__title" id={`${id}-title`}>
          {t('ticketEdit.question', { n })}
        </h3>
        <ItemTools
          labelledBy={`${id}-title`}
          place={n}
          count={draft.questions.length}
          canRemove={draft.questions.length > QUESTIONS_PER_TICKET.min}
          onMove={(to) => change({ type: 'move_question', from: n, to })}
          onRemove={() => change({ type: 'remove_question', n })}
        />
      </div>
      <ProblemList codes={at(`${path}.n`)} />
      <TextField
        label={t('ticketEdit.prompt')}
        value={q.prompt}
        onChange={(prompt) => edit({ prompt })}
        codes={at(`${path}.prompt`)}
        lang={draft.language}
        hint={t('ticketEdit.promptCount', { count: chars(q.prompt), max: PROMPT_MAX_CHARS })}
      />
      <div className="tz-field">
        <label className="tz-label" htmlFor={`${id}-type`}>
          {t('ticketEdit.type')}
        </label>
        <select
          id={`${id}-type`}
          className="tz-input tz-input--select"
          value={type}
          onChange={(e) => {
            if (isAnswerType(e.target.value)) edit({ type: e.target.value });
          }}
          aria-invalid={typeCodes.length > 0}
          aria-describedby={typeCodes.length > 0 ? `${id}-type-problems` : undefined}
        >
          {type === '' && <option value="">{t('ticketEdit.typeNone')}</option>}
          {ANSWER_TYPES.map((answerType) => (
            <option key={answerType} value={answerType}>
              {t(`answerType.${answerType}`)}
            </option>
          ))}
        </select>
        <ProblemList id={`${id}-type-problems`} codes={typeCodes} />
      </div>
      <TextField label={t('ticketEdit.key')} value={q.key} onChange={(key) => edit({ key })} codes={at(`${path}.key`)} lang={draft.language} short />
      {q.type === 'fraction' && (
        <label className="tz-check tz-check--field">
          <input type="checkbox" checked={q.acceptEquivalentFractions} onChange={(e) => edit({ acceptEquivalentFractions: e.target.checked })} />
          <span>{t('ticketEdit.equivalent')}</span>
        </label>
      )}
      <QuestionMap n={n} draft={draft} at={at} change={change} />
    </li>
  );
}

/** El nombre de un error en una lista de opciones: el suyo o, sin nombre todavía, su lugar. */
function misconceptionLabel(t: Translate, m: Misconception, place: number): string {
  return m.name.trim() || t('ticketEdit.mapUnnamed', { n: place });
}

/** Las respuestas incorrectas previsibles de la pregunta `n`, cada una con su error, y el formulario para sumar una. */
function QuestionMap({ n, draft, at, change }: { n: number; draft: TicketDraft; at: At; change: Change }) {
  const t = useT();
  const id = useId();
  const [answer, setAnswer] = useState('');
  const [chosen, setChosen] = useState('');
  const ids = draft.misconceptions.map((m) => m.id);
  const selected = ids.includes(chosen) ? chosen : (ids[0] ?? '');
  const entries = draft.errorMap.map((entry, j) => ({ entry, j })).filter(({ entry }) => entry.question === n);

  function add() {
    if (!answer.trim() || !selected) return;
    change({ type: 'set_map_entry', question: n, answer, misconceptionId: selected });
    setAnswer('');
  }

  return (
    <div className="tz-map-block" role="group" aria-labelledby={`${id}-title`}>
      <h4 className="tz-label" id={`${id}-title`}>
        {t('ticketEdit.map')}
      </h4>
      {entries.length === 0 ? (
        <p className="tz-hint">{t('ticketEdit.mapEmpty')}</p>
      ) : (
        <ul className="tz-map">
          {entries.map(({ entry, j }) => {
            const known = ids.includes(entry.misconceptionId);
            const codes = [...at(`errorMap[${j}]`), ...at(`errorMap[${j}].answer`), ...at(`errorMap[${j}].misconceptionId`)];
            const answerId = `${id}-answer-${j}`;
            return (
              <li key={j} className="tz-map__entry">
                <span className="tz-map__answer" id={answerId} lang={draft.language}>
                  {entry.answer}
                </span>
                <select
                  className="tz-input tz-input--select"
                  aria-label={t('ticketEdit.mapMisconception')}
                  aria-describedby={answerId}
                  aria-invalid={codes.length > 0}
                  value={known ? entry.misconceptionId : ''}
                  onChange={(e) => change({ type: 'set_map_entry', question: n, answer: entry.answer, misconceptionId: e.target.value })}
                >
                  {!known && <option value="">{t('ticketEdit.mapNone')}</option>}
                  {draft.misconceptions.map((m, place) => (
                    <option key={m.id} value={m.id}>
                      {misconceptionLabel(t, m, place + 1)}
                    </option>
                  ))}
                </select>
                <Button variant="quiet" aria-describedby={answerId} onClick={() => change({ type: 'remove_map_entry', question: n, answer: entry.answer })}>
                  {t('ticketEdit.remove')}
                </Button>
                <ProblemList codes={codes} />
              </li>
            );
          })}
        </ul>
      )}
      <div className="tz-map__add">
        <div className="tz-field">
          <label className="tz-label tz-label--small" htmlFor={`${id}-new`}>
            {t('ticketEdit.mapAnswer')}
          </label>
          <input
            id={`${id}-new`}
            className="tz-input tz-input--short"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            lang={draft.language}
            autoComplete="off"
          />
        </div>
        <div className="tz-field">
          <label className="tz-label tz-label--small" htmlFor={`${id}-new-m`}>
            {t('ticketEdit.mapMisconception')}
          </label>
          <select id={`${id}-new-m`} className="tz-input tz-input--select" value={selected} onChange={(e) => setChosen(e.target.value)} disabled={ids.length === 0}>
            {draft.misconceptions.map((m, place) => (
              <option key={m.id} value={m.id}>
                {misconceptionLabel(t, m, place + 1)}
              </option>
            ))}
          </select>
        </div>
        <Button variant="secondary" disabled={!answer.trim() || !selected} onClick={add}>
          {t('ticketEdit.mapAdd')}
        </Button>
      </div>
    </div>
  );
}

function MisconceptionsSection({ draft, at, change }: { draft: TicketDraft; at: At; change: Change }) {
  const t = useT();
  const id = useId();
  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <div className="tz-section__head">
        <h2 className="tz-section-title" id={`${id}-title`}>
          {t('ticketEdit.misconceptions')}
        </h2>
        <Button variant="secondary" onClick={() => change({ type: 'add_misconception' })}>
          {t('ticketEdit.addMisconception')}
        </Button>
      </div>
      <p className="tz-hint">{t('ticketEdit.misconceptionsHint')}</p>
      <ProblemList codes={at('misconceptions')} />
      <ol className="tz-cards">
        {draft.misconceptions.map((m, i) => (
          <MisconceptionCard key={m.id} m={m} i={i} draft={draft} at={at} change={change} />
        ))}
      </ol>
    </section>
  );
}

function MisconceptionCard({ m, i, draft, at, change }: { m: Misconception; i: number; draft: TicketDraft; at: At; change: Change }) {
  const t = useT();
  const id = useId();
  const place = i + 1;
  const path = `misconceptions[${i}]`;
  const edit = (patch: Partial<Omit<Misconception, 'id'>>) => change({ type: 'edit_misconception', id: m.id, patch });
  return (
    <li className="tz-card">
      <div className="tz-card__head">
        <h3 className="tz-card__title" id={`${id}-title`}>
          {t('ticketEdit.misconception', { n: place })}
        </h3>
        <ItemTools
          labelledBy={`${id}-title`}
          place={place}
          count={draft.misconceptions.length}
          canRemove
          onMove={(to) => change({ type: 'move_misconception', from: place, to })}
          onRemove={() => change({ type: 'remove_misconception', id: m.id })}
        />
      </div>
      <ProblemList codes={at(`${path}.id`)} />
      <TextField label={t('ticketEdit.name')} value={m.name} onChange={(name) => edit({ name })} codes={at(`${path}.name`)} lang={draft.language} />
      <TextField
        label={t('ticketEdit.explanation')}
        value={m.explanation}
        onChange={(explanation) => edit({ explanation })}
        codes={at(`${path}.explanation`)}
        lang={draft.language}
      />
      <TextField label={t('ticketEdit.hint')} value={m.hint} onChange={(hint) => edit({ hint })} codes={at(`${path}.hint`)} lang={draft.language} />
    </li>
  );
}

/** Un ticket aprobado, sin campos: sus tiras pueden estar impresas. Lleva a imprimir. */
function ApprovedTicket({ ticketId, doc }: { ticketId: string; doc: TicketDoc }) {
  const t = useT();
  const content = contentOf(doc);
  const names = new Map(content.misconceptions.map((m, i) => [m.id, misconceptionLabel(t, m, i + 1)]));
  return (
    <div className="tz-editor">
      <p className="tz-muted">{t('ticketEdit.approved')}</p>
      {doc.generatedBy && (
        <p className="tz-editor__source">
          <span>{t('ticketEdit.generated')}</span>
          <SourceBadge source={doc.generatedBy.source} task="generate" model={doc.generatedBy.model} />
        </p>
      )}
      <div className="tz-actions">
        <ButtonLink to={`/ticket/${ticketId}/print`}>{t('ticketEdit.print')}</ButtonLink>
      </div>
      <section className="tz-section">
        <h2 className="tz-section-title">{t('ticketEdit.questions')}</h2>
        <ol className="tz-cards" lang={doc.language}>
          {content.questions.map((q) => (
            <li key={q.n} className="tz-card">
              <h3 className="tz-card__title">{t('ticketEdit.question', { n: q.n })}</h3>
              <p>{q.prompt}</p>
              <p className="tz-hint">
                {t(`answerType.${q.type}`)} · {t('ticketEdit.answer', { key: q.key })}
              </p>
              {q.type === 'fraction' && q.acceptEquivalentFractions && <p className="tz-hint">{t('ticketEdit.equivalentYes')}</p>}
              <ul className="tz-map">
                {content.errorMap
                  .filter((e) => e.question === q.n)
                  .map((e, j) => (
                    <li key={j}>{t('ticketEdit.mapEntry', { answer: e.answer, name: names.get(e.misconceptionId) ?? e.misconceptionId })}</li>
                  ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>
      <section className="tz-section">
        <h2 className="tz-section-title">{t('ticketEdit.misconceptions')}</h2>
        <ol className="tz-cards" lang={doc.language}>
          {content.misconceptions.map((m, i) => (
            <li key={m.id} className="tz-card">
              <h3 className="tz-card__title">{misconceptionLabel(t, m, i + 1)}</h3>
              <p>{m.explanation}</p>
              <p className="tz-hint">{m.hint}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

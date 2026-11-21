import { useId, useState } from 'react';
import type { FormEvent, JSX } from 'react';
import type { Diagnosis } from '@tiza/shared';
import { appModelClient } from '../../ai/appClient';
import type { ModelClient } from '../../ai/modelClient';
import type { TaskFailure } from '../../ai/runTask';
import { runTextTask } from '../../ai/textTask';
import { MAX_MISCONCEPTIONS, NeedsConnectionError, addMisconception, addSuggestions, setSuggestionStatus } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { SuggestionDoc, TicketDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { forbiddenNames } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { SuggestionBadge } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import { useSession } from '../session';
import { buildClassifyInput, suggestionDocs, withoutNames } from './classifyInput';

interface Props {
  uid: string;
  ticketId: string;
  ticket: TicketDoc;
  diagnosis: Diagnosis;
  suggestions: Entry<SuggestionDoc>[];
  roster: RosterView;
}

/** `empty`: el modelo contestó, pero nada de lo que dio se puede guardar. */
type ClassifyFailure = TaskFailure | 'empty' | 'save';

/**
 * Las respuestas imprevistas (spec §6.6). "Clasificar N respuestas imprevistas" manda las respuestas sin clasificar a
 * la nube (`classify_errors`, con los modelos de texto de Remote Config y los nombres de la lista como texto
 * prohibido), sin números de lista ni nombres, y guarda lo que vuelve como sugerencias. Una respuesta que contiene un
 * nombre de la lista no sale: queda sin clasificar. Mientras se abren los nombres, o sin conexión, el botón espera.
 * Debajo va cada sugerencia pendiente. Sin nada que clasificar ni sugerencias pendientes, la sección no se muestra.
 */
export function Suggestions({ uid, ticketId, ticket, diagnosis, suggestions, roster }: Props): JSX.Element | null {
  const t = useT();
  const id = useId();
  const { config, online } = useSession();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ClassifyFailure | null>(null);

  const names = forbiddenNames(roster);
  const input = withoutNames(buildClassifyInput(ticket, diagnosis, suggestions.map((s) => s.doc)), names);
  const count = input?.questions.reduce((sum, q) => sum + q.answers.length, 0) ?? 0;
  const pending = suggestions.filter((s) => s.doc.status === 'suggested');
  const canClassify = online && roster.state !== 'loading' && !busy;

  async function classify() {
    if (input === null || !canClassify) return;
    setBusy(true);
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
      const r = await runTextTask(client, 'classify_errors', input, config.textModels, names);
      if (!r.ok) {
        // El detalle nunca trae un nombre: en privacy_violation es solo el campo.
        console.warn('No se pudieron clasificar las respuestas', { failure: r.failure, detail: r.detail, tried: r.tried });
        setFailure(r.failure);
        return;
      }
      const docs = suggestionDocs(ticketId, ticket, input, r.json, r.model);
      if (docs.length === 0) {
        setFailure('empty');
        return;
      }
      await addSuggestions(uid, docs);
    } catch (error) {
      console.error('No se pudieron guardar las sugerencias', error);
      setFailure('save');
    } finally {
      setBusy(false);
    }
  }

  if (count === 0 && pending.length === 0 && failure === null) return null;
  const note = !online ? t('results.classify.offline') : roster.state === 'loading' ? t('results.classify.rosterLoading') : t('results.classify.hint');

  return (
    <section className="tz-section tz-suggestions" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('results.suggestions.title')}
      </h2>
      <p className="tz-muted">{t('results.suggestions.lead')}</p>
      {count > 0 && (
        <div>
          <div className="tz-actions">
            <Button onClick={() => void classify()} disabled={!canClassify} aria-describedby={`${id}-note`}>
              {busy ? t('results.classify.working') : t(count === 1 ? 'results.classify.one' : 'results.classify.other', { count })}
            </Button>
          </div>
          <p className="tz-hint tz-status" id={`${id}-note`}>
            {note}
          </p>
        </div>
      )}
      {failure && (
        <Banner tone="error" alert onDismiss={() => setFailure(null)}>
          {t(`results.classify.failure.${failure}`)}
        </Banner>
      )}
      {pending.length > 0 && (
        <ul className="tz-cards">
          {pending.map((s) => (
            <SuggestionCard key={s.id} uid={uid} ticketId={ticketId} ticket={ticket} suggestion={s} />
          ))}
        </ul>
      )}
    </section>
  );
}

interface CardProps {
  uid: string;
  ticketId: string;
  ticket: TicketDoc;
  suggestion: Entry<SuggestionDoc>;
}

/**
 * Una sugerencia pendiente: la pregunta, la respuesta, el error propuesto y su fuente real. El docente puede
 * confirmarla (con un error nuevo, `addMisconception` lo agrega al final de los del ticket mientras haya menos de
 * MAX_MISCONCEPTIONS; con el máximo, pide elegir uno de los que hay), cambiarla a otro error del ticket (queda
 * confirmada con ese id) o rechazarla (la respuesta sigue sin clasificar y no se vuelve a enviar).
 */
function SuggestionCard({ uid, ticketId, ticket, suggestion }: CardProps) {
  const t = useT();
  const id = useId();
  const { doc } = suggestion;
  const existing = ticket.misconceptions.find((m) => m.id === doc.misconceptionId) ?? null;
  const fresh = existing ? null : doc.newMisconception;
  const full = ticket.misconceptions.length >= MAX_MISCONCEPTIONS;
  const others = ticket.misconceptions.filter((m) => m.id !== existing?.id);
  const [target, setTarget] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'offline' | 'save' | null>(null);
  // Si el error elegido desaparece del ticket, queda el primero de los otros.
  const chosen = others.some((m) => m.id === target) ? target : (others[0]?.id ?? '');

  async function save(work: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (error) {
      console.error('No se pudo guardar la sugerencia', error);
      setFailure(error instanceof NeedsConnectionError ? 'offline' : 'save');
    } finally {
      setBusy(false);
    }
  }

  const confirm = () =>
    save(async () => {
      if (existing) return setSuggestionStatus(uid, suggestion.id, 'confirmed');
      if (!fresh) return;
      const added = await addMisconception(uid, ticketId, fresh);
      await setSuggestionStatus(uid, suggestion.id, 'confirmed', added);
    });

  function change(e: FormEvent) {
    e.preventDefault();
    if (chosen) void save(() => setSuggestionStatus(uid, suggestion.id, 'confirmed', chosen));
  }

  const titleId = `${id}-title`;
  return (
    <li className="tz-card tz-suggestion">
      <h3 className="tz-card__title" id={titleId}>
        {t('results.question', { n: doc.question })} ·{' '}
        <span className="tz-suggestion__answer" translate="no">
          {doc.answer}
        </span>
      </h3>
      <div>
        {existing && <p>{t('results.suggestion.existing', { name: existing.name })}</p>}
        {fresh && (
          <>
            <p>{t('results.suggestion.new', { name: fresh.name })}</p>
            <p className="tz-muted">{fresh.explanation}</p>
          </>
        )}
      </div>
      <div className="tz-evidence__tags">
        <span className="tz-tag tz-tag--pending">{t('results.suggested')}</span>
        <SuggestionBadge suggestions={[doc]} />
      </div>
      {fresh && full && <p className="tz-hint">{t('results.suggestion.full', { max: MAX_MISCONCEPTIONS })}</p>}
      <div className="tz-suggestion__row">
        {(existing || (fresh && !full)) && (
          <Button onClick={() => void confirm()} disabled={busy} aria-describedby={titleId}>
            {t('results.suggestion.confirm')}
          </Button>
        )}
        <Button variant="secondary" onClick={() => void save(() => setSuggestionStatus(uid, suggestion.id, 'rejected'))} disabled={busy} aria-describedby={titleId}>
          {t('results.suggestion.reject')}
        </Button>
      </div>
      {others.length > 0 && (
        <form className="tz-suggestion__row" onSubmit={change}>
          <div className="tz-field">
            <label className="tz-label tz-label--small" htmlFor={`${id}-to`}>
              {t('results.suggestion.changeTo')}
            </label>
            <select id={`${id}-to`} className="tz-input tz-input--select" value={chosen} onChange={(e) => setTarget(e.target.value)}>
              {others.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="secondary" disabled={busy} aria-describedby={titleId}>
            {t('results.suggestion.change')}
          </Button>
        </form>
      )}
      {failure && (
        <Banner tone="error" alert onDismiss={() => setFailure(null)}>
          {t(failure === 'offline' ? 'results.suggestion.offline' : 'results.suggestion.saveError')}
        </Banner>
      )}
    </li>
  );
}

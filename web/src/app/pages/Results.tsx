import { useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { matchesKey, normalizeAnswer } from '@tiza/shared';
import type { Question, QuestionDiagnosis } from '@tiza/shared';
import type { Entry } from '../../data/repo';
import type { SuggestionDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { storedAttempts } from '../../reading/boxStates';
import { useRoster } from '../classes/roster';
import { SuggestionBadge } from '../components/SourceBadge';
import type { TicketSlip } from '../../reading/ticketSlips';
import { EvidenceGrid } from '../results/EvidenceGrid';
import { Groups } from '../results/Groups';
import { Suggestions } from '../results/Suggestions';
import { TransparencyPanel } from '../results/TransparencyPanel';
import { transparencyCounts } from '../results/transparency';
import { useTicketData } from '../results/useTicketData';
import type { TicketData } from '../results/useTicketData';
import { useSession } from '../session';

/**
 * Los resultados de `/ticket/:ticketId/results` (spec §6.6): el diagnóstico por pregunta, la evidencia de cada número,
 * los grupos para mañana y el panel de transparencia. TicketLayout ya muestra "no existe" y los errores del ticket.
 */
export function Results() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const data = useTicketData(ticketId);
  if (data === null) return <p className="tz-muted">{t('common.loading')}</p>;
  if (data === 'failed') return <p className="tz-error-text">{t('results.loadError')}</p>;
  // Lo abierto es de un ticket: al cambiar, la página empieza de cero.
  return <ResultsView key={ticketId} ticketId={ticketId} data={data} />;
}

type T = ReturnType<typeof useT>;

/** Una fila de una pregunta: sus números de lista (de menor a mayor) y cuáles de ellos son de un error sugerido. */
interface Row {
  key: string; // correct, m:<id>, unclassified, blank, illegible, unresolved, waiting
  label: string;
  answers: string[]; // en las filas de un error, las respuestas que lo muestran
  seats: number[];
  suggested: Map<number, SuggestionDoc>; // número de lista → la sugerencia que lo puso en este error
}

const ascending = (seats: number[]) => [...seats].sort((a, b) => a - b);

/**
 * La sugerencia que puso un valor de la pregunta en el error `id`: como classifyAnswer, la primera sugerida de esa
 * pregunta, con ese error, cuya respuesta coincide con el valor con la equivalencia de la pregunta.
 */
function suggestionOf(q: Question, id: string, value: string | null | undefined, suggestions: readonly Entry<SuggestionDoc>[]): SuggestionDoc | null {
  const normalized = normalizeAnswer(q.type, value);
  if (normalized.kind !== 'value') return null;
  const options = { acceptEquivalentFractions: q.acceptEquivalentFractions };
  const found = suggestions.find(
    ({ doc }) => doc.status === 'suggested' && doc.question === q.n && doc.misconceptionId === id && matchesKey(q.type, normalized.canonical, doc.answer, options),
  );
  return found?.doc ?? null;
}

/**
 * Todas las filas de una pregunta, en orden: Bien, cada error del ticket, Sin clasificar, En blanco, Ilegible, Falta
 * revisar y Esperan una lectura. Los números de un error son los del mapa o confirmados más los sugeridos, que diagnose
 * nunca repite; cada sugerido lleva la sugerencia que lo puso ahí. Lo que diagnose deja sin resolver se separa por el
 * estado del casillero: un `pending` todavía espera sus lecturas (la revisión no lo muestra, salvo en la carga a mano);
 * el resto (en disputa, a revisión) falta revisar.
 */
function rowsOf(q: Question, qd: QuestionDiagnosis, data: TicketData, slipOf: Map<number, TicketSlip>, t: T): Row[] {
  const valueOf = (seat: number) => slipOf.get(seat)?.states[q.n - 1]?.value;
  const answersOf = (seats: number[]) => [...new Set(seats.flatMap((seat) => valueOf(seat) ?? []))];
  const misconceptions = qd.misconceptions.map((m): Row => {
    const seats = ascending([...m.seats, ...m.suggestedSeats]);
    const label = data.ticket.misconceptions.find((x) => x.id === m.id)?.name ?? m.id;
    const suggested = new Map(
      m.suggestedSeats.flatMap((seat) => {
        const suggestion = suggestionOf(q, m.id, valueOf(seat), data.suggestions);
        return suggestion ? [[seat, suggestion] as const] : [];
      }),
    );
    return { key: `m:${m.id}`, label, answers: answersOf(seats), seats, suggested };
  });
  const waiting = (seat: number) => slipOf.get(seat)?.states[q.n - 1]?.status === 'pending';
  const fixed = (key: 'correct' | 'unclassified' | 'blank' | 'illegible' | 'unresolved' | 'waiting', seats: number[]): Row => ({
    key,
    label: t(`results.row.${key}`),
    answers: [],
    seats,
    suggested: new Map(),
  });
  return [
    fixed('correct', qd.correct),
    ...misconceptions,
    fixed('unclassified', ascending(qd.unclassified.flatMap((u) => u.seats))),
    fixed('blank', qd.blank),
    fixed('illegible', qd.illegible),
    fixed('unresolved', qd.unresolved.filter((seat) => !waiting(seat))),
    fixed('waiting', qd.unresolved.filter(waiting)),
  ];
}

function ResultsView({ ticketId, data }: { ticketId: string; data: TicketData }) {
  const t = useT();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const { ticket, classDoc, diagnosis } = data;
  const roster = useRoster(classDoc.id, classDoc.roster);
  const names = roster.state === 'ok' ? roster.names : null;
  // Una sola grilla de evidencia abierta en la página: así hay a lo sumo un ReviewControls, con sus atajos.
  const [open, setOpen] = useState<{ question: number; row: string } | null>(null);

  // Como diagnose: si hubiera dos tiras del mismo alumno, vale la primera.
  const slipOf = useMemo(() => {
    const map = new Map<number, TicketSlip>();
    for (const slip of data.slips) if (!map.has(slip.doc.seat)) map.set(slip.doc.seat, slip);
    return map;
  }, [data.slips]);
  const counts = transparencyCounts(
    [...data.states.values()].flat(),
    data.batches,
    data.slips.map((s) => storedAttempts(s.doc).log),
  );

  return (
    <div className="tz-results">
      <p className="tz-results__summary">
        {t('results.header', {
          topic: ticket.topic,
          grade: ticket.grade,
          className: classDoc.name,
          submitted: diagnosis.submitted.length,
          total: classDoc.seatCount,
        })}
      </p>

      {ticket.questions.map((q, i) => {
        const rows = rowsOf(q, diagnosis.questions[i], data, slipOf, t);
        const openRow = open?.question === q.n ? (rows.find((row) => row.key === open.row) ?? null) : null;
        return (
          <QuestionResults key={q.n} question={q} rows={rows} openRow={openRow?.key ?? null} onOpen={(row) => setOpen(row ? { question: q.n, row } : null)}>
            {openRow && (
              // Una grilla por fila: al pasar a otra, el recorte abierto y el aviso de error no la siguen.
              <EvidenceGrid
                key={`${q.n}:${openRow.key}`}
                uid={uid}
                ticketId={ticketId}
                question={q}
                title={t('results.evidence.title', { n: q.n, label: openRow.label })}
                items={openRow.seats.flatMap((seat) => {
                  const slip = slipOf.get(seat);
                  return slip ? [{ slip, suggestion: openRow.suggested.get(seat) ?? null }] : [];
                })}
                images={data.images}
                names={names}
                onClose={() => setOpen(null)}
              />
            )}
          </QuestionResults>
        );
      })}

      <Suggestions uid={uid} ticketId={ticketId} ticket={ticket} diagnosis={diagnosis} suggestions={data.suggestions} roster={roster} />
      <Groups uid={uid} ticketId={ticketId} ticket={ticket} diagnosis={diagnosis} names={names} />
      <TransparencyPanel counts={counts} demo={ticket.demo} />
    </div>
  );
}

interface QuestionProps {
  question: Question;
  rows: Row[];
  openRow: string | null;
  onOpen(row: string | null): void;
  children?: ReactNode;
}

/**
 * Una pregunta: el enunciado y sus filas, cada una con su cuenta. Bien va siempre; las otras, solo con alguien (o
 * mientras su evidencia está abierta, aunque se haya vaciado). Tocar un número abre su evidencia debajo.
 */
function QuestionResults({ question, rows, openRow, onOpen, children }: QuestionProps) {
  const t = useT();
  const id = useId();
  const shown = rows.filter((row) => row.key === 'correct' || row.seats.length > 0 || row.key === openRow);
  return (
    <section className="tz-section tz-results-question" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('results.question', { n: question.n })}
      </h2>
      <p className="tz-results-question__prompt">{question.prompt}</p>
      <ul className="tz-results-rows">
        {shown.map((row) => {
          const count = row.seats.length;
          const isOpen = row.key === openRow;
          const some = row.suggested.size;
          const suggested = some === 0 ? null : some === count ? t('results.suggested') : t('results.suggestedSome', { count: some });
          return (
            <li key={row.key} className="tz-results-row">
              <span className="tz-results-row__label">
                {row.label}
                {row.answers.length > 0 && (
                  <span className="tz-results-row__answers" translate="no">
                    {' '}
                    ({row.answers.join(', ')})
                  </span>
                )}
                {suggested && (
                  <>
                    {' '}
                    <span className="tz-tag tz-tag--pending">{suggested}</span> <SuggestionBadge suggestions={[...row.suggested.values()]} />
                  </>
                )}
              </span>
              {count > 0 ? (
                <button
                  type="button"
                  className="tz-results-row__n"
                  aria-expanded={isOpen}
                  aria-label={t('results.evidence.open', { label: row.label, count })}
                  onClick={() => onOpen(isOpen ? null : row.key)}
                >
                  {count}
                </button>
              ) : (
                <span className="tz-results-row__n tz-results-row__n--zero">{count}</span>
              )}
            </li>
          );
        })}
      </ul>
      {children}
    </section>
  );
}

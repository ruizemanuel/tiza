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
 * The results of `/ticket/:ticketId/results` (spec §6.6): the diagnosis per question, the evidence of each number, the
 * groups for tomorrow and the transparency panel. TicketLayout already shows "This ticket does not exist" and the
 * ticket's errors.
 */
export function Results() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const data = useTicketData(ticketId);
  if (data === null) return <p className="tz-muted">{t('common.loading')}</p>;
  if (data === 'failed') return <p className="tz-error-text">{t('results.loadError')}</p>;
  // What was opened belongs to one ticket: when it changes, the page starts from zero.
  return <ResultsView key={ticketId} ticketId={ticketId} data={data} />;
}

type T = ReturnType<typeof useT>;

/** A question's row: its seat numbers (from lowest to highest) and which of them are from a suggested error. */
interface Row {
  key: string; // correct, m:<id>, unclassified, blank, illegible, unresolved, waiting
  label: string;
  answers: string[]; // in the rows of an error, the answers that show it
  seats: number[];
  suggested: Map<number, SuggestionDoc>; // seat number → the suggestion that put it in this error
}

const ascending = (seats: number[]) => [...seats].sort((a, b) => a - b);

/**
 * The suggestion that put a question's value in the error `id`: like classifyAnswer, the first suggested one of that
 * question, with that error, whose answer matches the value with the question's equivalence.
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
 * All the rows of a question, in order: Correct, each error of the ticket, Unclassified, Blank, Illegible, Still to
 * review and Waiting for a reading. The numbers of an error are those of the map or confirmed plus the suggested ones,
 * which diagnose never repeats; each suggested one carries the suggestion that put it there. What diagnose leaves
 * unresolved is split by the box's state: a `pending` still waits for its readings (the review does not show it,
 * except in manual entry); the rest (disputed, to review) still need review.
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
  // A single evidence grid open on the page: so there is at most one ReviewControls, with its shortcuts.
  const [open, setOpen] = useState<{ question: number; row: string } | null>(null);

  // Like diagnose: if there were two slips of the same student, the first one counts.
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
              // One grid per row: when moving to another, the open crop and the error notice do not follow.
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
 * A question: the prompt and its rows, each with its count. Correct is always shown; the others, only with someone (or
 * while their evidence is open, even if it has emptied). Tapping a number opens its evidence below.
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

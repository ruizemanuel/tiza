import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { subscribeClasses, subscribeTicket } from '../../data/repo';
import type { ClassDoc, TicketDoc } from '../../data/schema';
import { qrMatrix } from '../../imaging/qrMatrix';
import { useT } from '../../i18n/i18n';
import { useRoster } from '../classes/roster';
import type { RosterState } from '../classes/roster';
import { Button, ButtonLink } from '../components/ui';
import { pageSvgs, parseSeatList, seatProblem, slipsForTicket } from '../print/slips';
import { useSession } from '../session';
import '../print/print.css';

type Translate = ReturnType<typeof useT>;
type LoadedClass = { classId: string } & ({ state: 'ready'; doc: ClassDoc } | { state: 'missing' } | { state: 'failed' });

/**
 * The print page of `/ticket/:ticketId/print`. TicketLayout already shows "This ticket does not exist" and the ticket's
 * read errors. A draft is not printed: the page leads to editing it.
 */
export function TicketPrint() {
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
  if (current.doc.status !== 'approved') {
    return (
      <>
        <p className="tz-muted">{t('ticketPrint.draft')}</p>
        <div className="tz-actions">
          <ButtonLink to={`/ticket/${ticketId}/edit`}>{t('ticketPrint.toEdit')}</ButtonLink>
        </div>
      </>
    );
  }
  return <TicketClass uid={uid} ticketId={ticketId} ticket={current.doc} />;
}

/** The ticket's class: its name, its number of students and its encrypted list. */
function TicketClass({ uid, ticketId, ticket }: { uid: string; ticketId: string; ticket: TicketDoc }) {
  const t = useT();
  const { classId } = ticket;
  const [loaded, setLoaded] = useState<LoadedClass | null>(null);

  useEffect(
    () =>
      subscribeClasses(
        uid,
        (classes) => {
          const found = classes.find((c) => c.id === classId);
          setLoaded(found ? { classId, state: 'ready', doc: found.doc } : { classId, state: 'missing' });
        },
        () => setLoaded({ classId, state: 'failed' }),
      ),
    [uid, classId],
  );

  const current = loaded?.classId === classId ? loaded : null;
  if (!current) return <p className="tz-muted">{t('common.loading')}</p>;
  if (current.state === 'missing') return <p className="tz-muted">{t('ticketPrint.classMissing')}</p>;
  if (current.state === 'failed') return <p className="tz-muted">{t('ticketPrint.classLoadError')}</p>;
  // The options belong to one ticket: when moving to another, they go back to the usual ones.
  return <PrintView key={`${ticketId}/${classId}`} ticketId={ticketId} ticket={ticket} classId={classId} c={current.doc} />;
}

/** The notice under "Names" when they cannot be printed: wait, link this device or a class without names. */
function RosterNote({ state, classId }: { state: RosterState; classId: string }) {
  const t = useT();
  if (state === 'ok') return null;
  if (state === 'loading') return <p className="tz-hint print-root__note">{t('ticketPrint.names.loading')}</p>;
  if (state === 'empty') return <p className="tz-hint print-root__note">{t('ticketPrint.names.empty')}</p>;
  return (
    <p className="tz-hint print-root__note">
      {t(state === 'no_key' ? 'ticketPrint.names.noKey' : 'ticketPrint.names.badKey')}{' '}
      <Link to={`/class/${classId}`}>{t('ticketPrint.toClass')}</Link>
    </p>
  );
}

function problemText(t: Translate, problem: string, seatCount: number): string {
  const p = seatProblem(problem);
  if (p?.kind === 'out_of_range') return t('ticketPrint.seats.outOfRange', { seat: p.seat, count: seatCount });
  return t('ticketPrint.seats.badToken', { text: p?.kind === 'bad_token' ? p.text : problem });
}

/** "4 slips on 2 A4 sheets." / "4 tiras en 2 hojas A4." */
function summary(t: Translate, slips: number, sheets: number): string {
  return t('ticketPrint.summary', {
    slips: t(slips === 1 ? 'ticketPrint.slips.one' : 'ticketPrint.slips.other', { count: slips }),
    sheets: t(sheets === 1 ? 'ticketPrint.sheets.one' : 'ticketPrint.sheets.other', { count: sheets }),
  });
}

/**
 * The options and the preview of the sheets, which is what gets printed (print.css). With names only if the list opens
 * on this device; if not, only numbers, with a notice. "Print" is off while the numbers have problems or there are
 * none.
 */
function PrintView({ ticketId, ticket, classId, c }: { ticketId: string; ticket: TicketDoc; classId: string; c: ClassDoc }) {
  const t = useT();
  const id = useId();
  const roster = useRoster(classId, c.roster);
  const [wantNames, setWantNames] = useState(true);
  const [statements, setStatements] = useState(true);
  const [seatText, setSeatText] = useState('');

  const namesReady = roster.state === 'ok';
  const names = wantNames && namesReady;
  const parsed = useMemo(() => parseSeatList(seatText, c.seatCount), [seatText, c.seatCount]);
  const result = useMemo(() => {
    try {
      const slips = slipsForTicket({ ...ticket, id: ticketId }, c.name, roster.names, { names, statements, seats: parsed.seats });
      return { slips: slips.length, pages: pageSvgs(slips, qrMatrix), failed: false };
    } catch (error) {
      // The messages of slipSvg and the QR talk about quantities and the loading of the QR, never about names.
      console.error('could not draw the slips', error);
      return { slips: 0, pages: [], failed: true };
    }
  }, [ticket, ticketId, c.name, roster.names, names, statements, parsed.seats]);

  const problems = parsed.problems;
  const canPrint = result.pages.length > 0 && problems.length === 0;

  return (
    <div className="print-root">
      <div className="print-root__controls">
        <p className="tz-muted">{t('ticketPrint.lead')}</p>

        <fieldset className="tz-field tz-field--group">
          <legend className="tz-label">{t('ticketPrint.names')}</legend>
          <div className="tz-choices tz-choices--inline">
            <label className="tz-choice tz-choice--compact">
              <input type="radio" name={`${id}-names`} checked={names} disabled={!namesReady} onChange={() => setWantNames(true)} />
              <span className="tz-choice__title">{t('ticketPrint.names.with')}</span>
            </label>
            <label className="tz-choice tz-choice--compact">
              <input type="radio" name={`${id}-names`} checked={!names} onChange={() => setWantNames(false)} />
              <span className="tz-choice__title">{t('ticketPrint.names.without')}</span>
            </label>
          </div>
          <RosterNote state={roster.state} classId={classId} />
        </fieldset>

        <fieldset className="tz-field tz-field--group">
          <legend className="tz-label">{t('ticketPrint.questions')}</legend>
          <div className="tz-choices tz-choices--inline">
            <label className="tz-choice tz-choice--compact">
              <input type="radio" name={`${id}-questions`} checked={statements} onChange={() => setStatements(true)} />
              <span className="tz-choice__title">{t('ticketPrint.questions.with')}</span>
            </label>
            <label className="tz-choice tz-choice--compact">
              <input type="radio" name={`${id}-questions`} checked={!statements} onChange={() => setStatements(false)} />
              <span className="tz-choice__title">{t('ticketPrint.questions.without')}</span>
            </label>
          </div>
          <p className="tz-hint print-root__note">{t('ticketPrint.questions.hint')}</p>
        </fieldset>

        <div className="tz-field">
          <label className="tz-label" htmlFor={`${id}-seats`}>
            {t('ticketPrint.seats')}
          </label>
          <p className="tz-hint" id={`${id}-seats-hint`}>
            {t('ticketPrint.seats.hint', { count: c.seatCount })}
          </p>
          <input
            id={`${id}-seats`}
            className="tz-input"
            value={seatText}
            onChange={(e) => setSeatText(e.target.value)}
            placeholder={`1-${c.seatCount}`}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={problems.length > 0}
            aria-describedby={`${id}-seats-hint ${id}-seats-problems`}
          />
          <ul className="tz-field__problems" id={`${id}-seats-problems`} aria-live="polite">
            {problems.map((problem) => (
              <li key={problem} className="tz-error-text">
                {problemText(t, problem, c.seatCount)}
              </li>
            ))}
          </ul>
        </div>

        <div className="print-root__go">
          <p className="print-root__summary" role="status">
            {result.failed ? '' : result.pages.length === 0 ? t('ticketPrint.seats.none') : summary(t, result.slips, result.pages.length)}
          </p>
          <p className="tz-hint">{t('ticketPrint.scale')}</p>
          <div className="tz-actions">
            <Button onClick={() => window.print()} disabled={!canPrint}>
              {t('ticketPrint.print')}
            </Button>
          </div>
        </div>
      </div>

      <section className="print-root__preview" aria-label={t('ticketPrint.preview')}>
        {result.failed ? (
          <p className="tz-error-text" role="alert">
            {t('ticketPrint.renderError')}
          </p>
        ) : (
          result.pages.length > 0 && (
            // The names go on the sheets: so that the page's translation does not send them out.
            <div className="print-root__sheets" translate="no" lang={ticket.language}>
              {/* Only renderPageSvg's output goes in, which escapes all the content; nothing else is injected here. */}
              {result.pages.map((svg, i) => (
                <div
                  key={i}
                  className="print-root__sheet"
                  role="group"
                  aria-label={t('ticketPrint.sheet', { n: i + 1, count: result.pages.length })}
                  dangerouslySetInnerHTML={{ __html: svg }}
                />
              ))}
            </div>
          )
        )}
      </section>
    </div>
  );
}

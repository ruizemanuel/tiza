import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { StudentNoteInput } from '@tiza/shared';
import { demoBudget, demoFailure, runWithAppClient } from '../../ai/appTask';
import type { DemoFailure, TaskFailed } from '../../ai/appTask';
import { isDeviceTimeout } from '../../ai/modelClient';
import { runTask } from '../../ai/runTask';
import { runTextTask } from '../../ai/textTask';
import { noteAad, open, seal } from '../../crypto/envelope';
import { saveNote, subscribeNotes, subscribeTickets } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { NoteDoc, TicketDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { displayName, forbiddenNames, useClassKey } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { SourceBadge } from '../components/SourceBadge';
import { Banner, Button, ButtonLink } from '../components/ui';
import { useReading } from '../reading/useEngine';
import { useTicketResults } from '../results/useTicketData';
import type { TicketResults } from '../results/useTicketData';
import { useSession } from '../session';
import { noteTemplateInput, settledGroups } from './actInputs';
import { fillTemplate } from './fillTemplate';
import { noteFacts } from './noteFacts';
import type { TicketDiagnosis } from './noteFacts';
import { ShareText } from './ShareText';

interface Props {
  uid: string;
  ticketId: string;
  data: TicketResults;
  roster: RosterView;
}

/** `history`: the earlier tickets of the class are read; `writing`: the notes are written, one at a time. */
type Phase = { kind: 'idle' } | { kind: 'history' } | { kind: 'writing'; done: number; total: number };

/** A saved note, opened with this device's key; `text` null if it does not open. */
interface OpenedNote {
  text: string | null;
  kind: NoteDoc['kind'];
  source: NoteDoc['source'];
}

/**
 * The ticket's notes, opened with this device's class key and its `noteAad` (the class and ticket of this page): by
 * seat number. null while they are read or opened, or without a key. A note that does not open is not logged.
 */
function useOpenedNotes(uid: string, classId: string, ticketId: string, key: Uint8Array | null): Map<number, OpenedNote> | null {
  const [notes, setNotes] = useState<Entry<NoteDoc>[] | null>(null);
  const [opened, setOpened] = useState<{ notes: Entry<NoteDoc>[]; key: Uint8Array; byseat: Map<number, OpenedNote> } | null>(null);

  useEffect(
    () =>
      subscribeNotes(
        uid,
        ticketId,
        (list) => setNotes(list),
        () => setNotes([]),
      ),
    [uid, ticketId],
  );

  useEffect(() => {
    if (!notes || !key) return undefined;
    let live = true;
    void Promise.all(
      notes.map(async ({ doc }): Promise<[number, OpenedNote]> => {
        let text: string | null = null;
        try {
          text = await open(key, doc.sealed, noteAad(classId, ticketId, doc.seat));
        } catch {
          // Another key, or a broken envelope: it shows that it does not open, without logging anything.
        }
        return [doc.seat, { text, kind: doc.kind, source: doc.source }];
      }),
    ).then((list) => {
      if (live) setOpened({ notes, key, byseat: new Map(list) });
    });
    return () => {
      live = false;
    };
  }, [notes, key, classId, ticketId]);

  return opened && opened.notes === notes && opened.key === key ? opened.byseat : null;
}

/**
 * Notes per student (spec §6.7). Each note is sealed with the class key and `noteAad` and saved with its `kind` and its
 * source: without a key that opens the class on this device, nothing is offered to write.
 *
 * - With local reading ready in this tab, "Write the notes on this device": when asked, the earlier approved tickets of
 *   the class are read, and each note is written with `student_note` by the device (the individual task: it carries the
 *   name), one at a time and with progress, with `noteFacts`. If Gemini Nano stops answering (an expired deadline, or
 *   two failures in a row), the missing notes are not requested: a notice says so, the session counts a local failure
 *   and the section switches to templates until the page is reloaded. The notes already written stay.
 * - If not, "Write templates by group (in the cloud, without names)": `note_template` per group, and each name is
 *   filled in on this device with `fillTemplate`.
 *
 * Students of a group with a result get a note. The name from the list only with the list open; if not, the number.
 */
export function StudentNotes({ uid, ticketId, data, roster }: Props): JSX.Element {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const { user, config, online } = useSession();
  const { capability, reportLocalFailure } = useReading();
  const { ticket, classDoc, diagnosis } = data;
  const key = useClassKey(classDoc.id);
  const notes = useOpenedNotes(uid, classDoc.id, ticketId, key ?? null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [failed, setFailed] = useState(0);
  // If the demo did not let some call out: its daily cap or, offline, the count.
  const [blocked, setBlocked] = useState<DemoFailure | null>(null);
  // Gemini Nano stopped answering on this page: how many notes were not written (the notice) and, until reload,
  // templates.
  const [stopped, setStopped] = useState<number | null>(null);
  const [nanoStopped, setNanoStopped] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const groups = settledGroups(diagnosis);
  const seats = groups.flatMap((g) => g.seats).sort((a, b) => a - b);
  const skipped = diagnosis.groups.some((g) => g.key === 'to_review' || g.key === 'not_submitted');
  const names = roster.state === 'ok' ? roster.names : null;
  const onDevice = capability === 'ready' && !nanoStopped;
  const sealKey = key instanceof Uint8Array && (roster.state === 'ok' || roster.state === 'empty') ? key : null;
  // Past the demo's daily cap, another attempt would not go out and would count more calls: it waits until the notice
  // is closed.
  const canWrite = sealKey !== null && phase.kind === 'idle' && seats.length > 0 && (onDevice || online) && blocked !== 'demo_limit';

  /** The name that goes in the note: the one from the open list or, without it, the number, in the class language. */
  const nameOf = (seat: number) => names?.[seat] ?? displayName(seat, null, ticket.language);

  /** Seals the note of `seat` and saves it. false if it could not. */
  async function saveSealed(k: Uint8Array, seat: number, text: string, kind: NoteDoc['kind'], source: NoteDoc['source']): Promise<boolean> {
    try {
      const sealed = await seal(k, text, noteAad(classDoc.id, ticketId, seat));
      await saveNote(uid, { ticketId, classId: classDoc.id, seat, sealed, kind, source, createdAt: Date.now() });
      return true;
    } catch (error) {
      console.error('could not save a note', error);
      return false;
    }
  }

  /** Advances the progress, if the page is still open. */
  const progress = (done: number) => {
    if (alive.current) setPhase({ kind: 'writing', done, total: seats.length });
  };
  const finish = (failures: number, demo: DemoFailure | null = null, nanoStoppedNow = false) => {
    if (!alive.current) return;
    setFailed(nanoStoppedNow ? 0 : failures);
    setStopped(nanoStoppedNow ? failures : null);
    if (nanoStoppedNow) setNanoStopped(true);
    setBlocked(demo);
    setPhase({ kind: 'idle' });
  };
  const budget = demoBudget(user, config);
  /** The demo failure of `r`, if there was one, or the one already held. */
  const demoOf = (r: { ok: true } | TaskFailed, current: DemoFailure | null) => (r.ok ? current : (demoFailure(r) ?? current));

  async function writePersonal(k: Uint8Array, previous: TicketDiagnosis[]) {
    const current = { ticket, diagnosis };
    let failures = 0;
    let inARow = 0; // consecutive model failures
    let demo: DemoFailure | null = null;
    progress(0);
    for (const [i, seat] of seats.entries()) {
      if (!alive.current) return;
      const input: StudentNoteInput = { language: ticket.language, studentName: nameOf(seat), facts: noteFacts(current, previous, seat) };
      const r = await runWithAppClient('could not write the note of a student on this device', budget, (client) =>
        runTask(client, 'student_note', input, { route: 'on_device' }),
      );
      demo = demoOf(r, demo);
      inARow = r.ok ? 0 : inARow + 1;
      if (!r.ok || !(await saveSealed(k, seat, r.json.text, 'personal', r.source))) failures++;
      progress(i + 1);
      // Gemini Nano hung: each further note would wait its whole deadline (120 s). The missing ones are not requested.
      if (!r.ok && (isDeviceTimeout(r.detail) || inARow >= 2)) {
        reportLocalFailure();
        finish(failures + seats.length - (i + 1), demo, true);
        return;
      }
    }
    finish(failures, demo);
  }

  async function writeTemplates(k: Uint8Array) {
    let failures = 0;
    let done = 0;
    let demo: DemoFailure | null = null;
    progress(0);
    for (const g of groups) {
      if (!alive.current) return;
      const r = await runWithAppClient('could not write the template of a group', budget, (client) =>
        runTextTask(client, 'note_template', noteTemplateInput(ticket, g.key), config.textModels, forbiddenNames(roster)),
      );
      demo = demoOf(r, demo);
      for (const seat of g.seats) {
        if (!r.ok || !(await saveSealed(k, seat, fillTemplate(r.json.text, nameOf(seat)), 'template', r.source))) failures++;
        progress(++done);
      }
    }
    finish(failures, demo);
  }

  function start() {
    if (!canWrite) return;
    setFailed(0);
    setBlocked(null);
    setStopped(null);
    if (onDevice) setPhase({ kind: 'history' });
    else void writeTemplates(sealKey);
  }

  /** With the earlier tickets read, writes the notes on the device. PreviousTickets calls it only once. */
  const onHistory = (previous: TicketDiagnosis[]) => {
    if (sealKey) void writePersonal(sealKey, previous);
    else finish(0);
  };

  let body: JSX.Element;
  if (roster.state === 'loading' || key === undefined) {
    body = <p className="tz-muted">{t('common.loading')}</p>;
  } else if (sealKey === null) {
    body = (
      <>
        <p>{t(roster.state === 'bad_key' ? 'act.notes.badKey' : 'act.notes.noKey')}</p>
        <div className="tz-actions">
          <ButtonLink to={`/class/${classDoc.id}`} variant="secondary">
            {t('act.notes.classPage')}
          </ButtonLink>
        </div>
      </>
    );
  } else if (seats.length === 0) {
    body = <p className="tz-muted">{t('act.nothingYet')}</p>;
  } else {
    const status =
      phase.kind === 'history'
        ? t('act.notes.history')
        : phase.kind === 'writing'
          ? t('act.notes.progress', { done: Math.min(phase.done + 1, phase.total), total: phase.total })
          : !onDevice && !online
            ? t('act.offline')
            : '';
    body = (
      <>
        <p className="tz-muted">{t(onDevice ? 'act.notes.leadDevice' : 'act.notes.leadTemplate')}</p>
        <div>
          <div className="tz-actions">
            <Button onClick={start} disabled={!canWrite} aria-describedby={`${id}-status`}>
              {t(onDevice ? 'act.notes.writeDevice' : 'act.notes.writeTemplates')}
            </Button>
          </div>
          <p className="tz-hint tz-status" id={`${id}-status`} role="status">
            {status}
          </p>
        </div>
        {skipped && <p className="tz-hint">{t('act.notes.skipped')}</p>}
        {blocked === 'demo_limit' ? (
          // Past the cap, another attempt would not go out until the next day: a single notice, without "Try again".
          <Banner
            tone="error"
            alert
            onDismiss={() => {
              setBlocked(null);
              setFailed(0);
            }}
          >
            {t('failure.demo_limit')}
            {failed > 0 && ` ${t(failed === 1 ? 'act.notes.notWritten.one' : 'act.notes.notWritten.other', { count: failed })}`}
          </Banner>
        ) : (
          <>
            {blocked && (
              <Banner tone="error" alert onDismiss={() => setBlocked(null)}>
                {t(`failure.${blocked}`)}
              </Banner>
            )}
            {stopped !== null && (
              <Banner tone="error" alert onDismiss={() => setStopped(null)}>
                {t(stopped === 1 ? 'act.notes.nanoStopped.one' : 'act.notes.nanoStopped.other', { count: stopped })}
              </Banner>
            )}
            {failed > 0 && (
              <Banner tone="error" alert onDismiss={() => setFailed(0)}>
                {t(failed === 1 ? 'act.notes.failed.one' : 'act.notes.failed.other', { count: failed })}
              </Banner>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('act.notes.title')}
      </h2>
      {body}
      {phase.kind === 'history' && (
        <PreviousTickets uid={uid} classId={classDoc.id} ticketId={ticketId} before={ticket.approvedAt ?? Number.POSITIVE_INFINITY} onLoaded={onHistory} />
      )}
      {sealKey && notes && notes.size > 0 && (
        <ul className="tz-cards">
          {[...notes]
            .sort(([a], [b]) => a - b)
            .map(([seat, note]) => (
              <NoteCard key={seat} name={displayName(seat, names, lang)} note={note} language={ticket.language} />
            ))}
        </ul>
      )}
    </section>
  );
}

/**
 * A note: whose it is, the text, its real source and how to share it. Neither the name nor the note goes to
 * translation.
 */
function NoteCard({ name, note, language }: { name: string; note: OpenedNote; language: 'es' | 'en' }) {
  const t = useT();
  const titleId = useId();
  return (
    <li className="tz-card tz-act__note">
      <h3 className="tz-card__title" id={titleId} translate="no">
        {name}
      </h3>
      {note.text === null ? (
        <p className="tz-error-text">{t('act.notes.unreadable')}</p>
      ) : (
        <>
          <p className="tz-act__text" translate="no" lang={language}>
            {note.text}
          </p>
          <p>
            <SourceBadge source={note.source} task={note.kind === 'personal' ? 'note' : 'template'} />
          </p>
          <ShareText text={note.text} describedBy={titleId} />
        </>
      )}
    </li>
  );
}

interface PreviousProps {
  uid: string;
  classId: string;
  ticketId: string;
  before: number; // the approval of the current ticket: those approved earlier count
  onLoaded(previous: TicketDiagnosis[]): void;
}

/**
 * While mounted, reads the earlier approved tickets of the class with the results subscriptions (`useTicketResults`,
 * which builds the diagnosis with `buildTicketData`) and calls `onLoaded` only once, when all have arrived. A ticket
 * that could not be read is left out: the note comes out without that part of the history.
 */
function PreviousTickets({ uid, classId, ticketId, before, onLoaded }: PreviousProps) {
  const [tickets, setTickets] = useState<Entry<TicketDoc>[] | 'failed' | null>(null);
  const [results, setResults] = useState<ReadonlyMap<string, TicketResults | 'failed'>>(new Map());
  const reported = useRef(false);

  useEffect(
    () =>
      subscribeTickets(
        uid,
        classId,
        (list) => setTickets(list),
        () => setTickets('failed'),
      ),
    [uid, classId],
  );

  const earlier = Array.isArray(tickets)
    ? tickets.filter((e) => e.id !== ticketId && e.doc.status === 'approved' && e.doc.approvedAt !== null && e.doc.approvedAt < before)
    : [];
  const report = useCallback((id: string, r: TicketResults | 'failed') => setResults((prev) => (prev.has(id) ? prev : new Map(prev).set(id, r))), []);
  const ready = tickets === 'failed' || (tickets !== null && earlier.every((e) => results.has(e.id)));

  useEffect(() => {
    if (!ready || reported.current) return;
    reported.current = true;
    const loaded = earlier.flatMap((e) => {
      const r = results.get(e.id);
      return r && r !== 'failed' ? [{ ticket: r.ticket, diagnosis: r.diagnosis }] : [];
    });
    if (tickets === 'failed' || loaded.length < earlier.length) console.warn('could not read all the earlier tickets of the class: the notes go without that part of the history');
    onLoaded(loaded);
  });

  return (
    <>
      {earlier.map((e) => (
        <PreviousResults key={e.id} ticketId={e.id} onResult={report} />
      ))}
    </>
  );
}

/** The results of an earlier ticket, which it hands to whoever asked as soon as they arrive. It shows nothing. */
function PreviousResults({ ticketId, onResult }: { ticketId: string; onResult(id: string, r: TicketResults | 'failed'): void }) {
  const r = useTicketResults(ticketId);
  useEffect(() => {
    if (r !== null) onResult(ticketId, r);
  }, [r, ticketId, onResult]);
  return null;
}

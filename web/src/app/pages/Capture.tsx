import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { useParams } from 'react-router';
import { captureSlip } from '../../capture/captureSlip';
import type { CaptureContext, CaptureRejection, CaptureResult } from '../../capture/captureSlip';
import { deviceKind } from '../../data/device';
import { putCapture, subscribeClasses, subscribeSlips, subscribeTicket } from '../../data/repo';
import type { SlipEntry } from '../../data/repo';
import type { ClassDoc, TicketDoc } from '../../data/schema';
import { DEMO_PHOTOS } from '../../demo/demoAssets';
import { DEMO_TICKET_ID } from '../../demo/demoTicket';
import { useLang, useT } from '../../i18n/i18n';
import type { Lang, StringKey } from '../../i18n/strings';
import { displayName, useRoster } from '../classes/roster';
import { Button, ButtonLink } from '../components/ui';
import { useSession } from '../session';

type Translate = ReturnType<typeof useT>;
type Names = Record<number, string> | null;
type LoadedClass = { classId: string } & ({ state: 'ready'; doc: ClassDoc } | { state: 'missing' } | { state: 'failed' });
type Slips = { state: 'loading' } | { state: 'ready'; list: SlipEntry[] } | { state: 'failed' };

/**
/**
 * The capture page of `/ticket/:ticketId/capture`: upload the slip photos on the computer, or take them with the
 * phone's camera. TicketLayout already shows "This ticket does not exist" and the ticket's read errors. A draft is not
 * captured: the page leads to editing it.
 */
export function Capture() {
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
        <p className="tz-muted">{t('capture.draft')}</p>
        <div className="tz-actions">
          <ButtonLink to={`/ticket/${ticketId}/edit`}>{t('capture.toEdit')}</ButtonLink>
        </div>
      </>
    );
  }
  return <TicketClass uid={uid} ticketId={ticketId} ticket={current.doc} />;
}

/** The ticket's class: its number of students and its encrypted list. */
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
  if (current.state === 'missing') return <p className="tz-muted">{t('capture.classMissing')}</p>;
  if (current.state === 'failed') return <p className="tz-muted">{t('capture.classLoadError')}</p>;
  // The cards belong to one ticket: when moving to another, the page starts from zero.
  return <CaptureView key={`${ticketId}/${classId}`} uid={uid} ticketId={ticketId} ticket={ticket} classId={classId} c={current.doc} />;
}

/** The ticket's slips, from Firestore or, offline, from its cache. */
function useTicketSlips(uid: string, ticketId: string): Slips {
  const [slips, setSlips] = useState<{ ticketId: string; slips: Slips } | null>(null);
  useEffect(
    () =>
      subscribeSlips(
        uid,
        ticketId,
        (list) => setSlips({ ticketId, slips: { state: 'ready', list } }),
        () => setSlips({ ticketId, slips: { state: 'failed' } }),
      ),
    [uid, ticketId],
  );
  return slips?.ticketId === ticketId ? slips.slips : { state: 'loading' };
}

/** The numbers from 1 to `seatCount` that already handed in (have a slip) and those missing, in order. */
function delivered(slips: readonly SlipEntry[], seatCount: number): { done: number; missing: number[] } {
  const seats = new Set(slips.map((s) => s.doc.seat));
  const missing: number[] = [];
  for (let seat = 1; seat <= seatCount; seat++) if (!seats.has(seat)) missing.push(seat);
  return { done: seatCount - missing.length, missing };
}

// ---------------------------------------------------------------------------------------------------------------
// Photos, one at a time

type CardState =
  | { status: 'waiting' }
  | { status: 'processing' }
  | { status: 'saved'; seat: number; captureId: string; capturedAt: number; replaced: boolean; refined: boolean; crops: string[]; kept: boolean }
  | { status: 'rejected'; reason: CaptureRejection; detail: string }
  | { status: 'failed'; what: 'fetch' | 'process' | 'save' };

/** An added photo: `n` is its number on this page, from 1; `url`, the path of a sample photo (null: the user's own). */
type Card = { id: number; n: number; url: string | null } & CardState;

/** How long each sample photo is waited for (about 350 KB): one that does not arrive does not jam the queue. */
const SAMPLE_PHOTO_TIMEOUT_MS = 60_000;

/** What waits in the queue: a chosen photo, or the path of a sample photo, which is downloaded only on its turn. */
type QueueItem = { id: number; sample: false; file: File } | { id: number; sample: true; url: string };

interface QueueInput { uid: string; ticketId: string; boxCount: number; seatCount: number; deviceId: string; slips: readonly SlipEntry[] }

/**
 * The page's photo queue. They are processed one at a time, in the order they arrive, so as not to exhaust the phone's
 * memory: each photo is decoded, straightened, encoded and saved (putCapture) before the next one is opened. The demo's
 * sample photos (`addSamples`) enter the same queue: each one is downloaded on its turn and captured with
 * `sample: true`, the mark that allows the recorded reading; the others carry `sample: false`. A sample photo that does
 * not download is a failed card, and `retryDownload` puts only that photo back in the queue, in the same card.
 * putCapture is fulfilled when the batch is in the local cache, without waiting for the server: offline, the card
 * still stays "Saved on this device". "Replaces" means that, when capturing it, there was already a slip of that number
 * (in the subscription, or saved earlier on this page). The crops are shown with object URLs, which are revoked on
 * exit.
 */
function useCaptureQueue(input: QueueInput) {
  const [cards, setCards] = useState<Card[]>([]);
  const latest = useRef(input);
  const queue = useRef<QueueItem[]>([]);
  const running = useRef(false);
  const added = useRef(0);
  const savedSeats = useRef(new Set<number>());
  const urls = useRef<string[]>([]);
  const live = useRef(true);

  useEffect(() => {
    latest.current = input;
  });

  useEffect(() => {
    live.current = true;
    const owned = urls.current;
    return () => {
      live.current = false;
      for (const url of owned.splice(0)) URL.revokeObjectURL(url);
    };
  }, []);

  function update(id: number, state: CardState) {
    setCards((cs) => cs.map((c) => (c.id === id ? { id: c.id, n: c.n, url: c.url, ...state } : c)));
  }

  /** The sample photo, downloaded from Hosting; null if it does not arrive or is not an image. */
  async function download(url: string): Promise<File | null> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(SAMPLE_PHOTO_TIMEOUT_MS) });
      const blob = response.ok ? await response.blob() : null;
      if (!blob?.type.startsWith('image/')) throw new Error(`${url}: ${response.status} ${blob?.type ?? ''}`);
      return new File([blob], url.slice(url.lastIndexOf('/') + 1), { type: blob.type });
    } catch (error) {
      console.error('could not download the sample photo', error);
      return null;
    }
  }

  async function processOne(item: QueueItem): Promise<CardState> {
    const file = item.sample ? await download(item.url) : item.file;
    if (!file) return { status: 'failed', what: 'fetch' };
    const { uid, ticketId, boxCount, seatCount, deviceId } = latest.current;
    const ctx: CaptureContext = { ticketId, boxCount, seatCount, deviceId, now: Date.now(), newId: () => crypto.randomUUID(), sample: item.sample };
    let result: CaptureResult;
    try {
      result = await captureSlip(file, ctx);
    } catch (error) {
      console.error('could not process the photo', error);
      return { status: 'failed', what: 'process' };
    }
    if (!result.ok) return { status: 'rejected', reason: result.reason, detail: result.detail };

    const { slip, images } = result.captured;
    const replaced = savedSeats.current.has(slip.seat) || latest.current.slips.some((s) => s.doc.seat === slip.seat);
    try {
      await putCapture(uid, slip, { boxesView: images.boxesView, boxesViewReversed: images.boxesViewReversed, boxes: images.boxes });
    } catch (error) {
      console.error('could not save the slip', error);
      return { status: 'failed', what: 'save' };
    }
    savedSeats.current.add(slip.seat);
    const crops = images.boxes.map((bytes) => URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })));
    if (live.current) urls.current.push(...crops);
    else for (const url of crops) URL.revokeObjectURL(url);
    return { status: 'saved', seat: slip.seat, captureId: slip.captureId, capturedAt: slip.capturedAt, replaced, refined: slip.refined, crops, kept: false };
  }

  async function pump() {
    if (running.current) return;
    running.current = true;
    try {
      for (let item = queue.current.shift(); item; item = queue.current.shift()) {
        update(item.id, { status: 'processing' });
        update(item.id, await processOne(item));
      }
    } finally {
      running.current = false;
    }
  }

  function enqueue(items: QueueItem[]) {
    if (items.length === 0) return;
    // The newest, on top.
    setCards((cs) => [...items.map((item): Card => ({ id: item.id, n: item.id, url: item.sample ? item.url : null, status: 'waiting' })).reverse(), ...cs]);
    queue.current.push(...items);
    void pump();
  }

  const add = (files: File[]) => enqueue(files.map((file) => ({ id: ++added.current, sample: false, file })));
  const addSamples = (urls: readonly string[]) => enqueue(urls.map((url) => ({ id: ++added.current, sample: true, url })));

  function keep(id: number) {
    setCards((cs) => cs.map((c) => (c.id === id && c.status === 'saved' ? { ...c, kept: true } : c)));
  }

  /** Downloads again the sample photo of a card that did not download, in the same card; the others are not touched. */
  function retryDownload(card: Card) {
    if (card.url === null || card.status !== 'failed' || card.what !== 'fetch') return;
    update(card.id, { status: 'waiting' });
    queue.current.push({ id: card.id, sample: true, url: card.url });
    void pump();
  }

  return { cards, add, addSamples, keep, retryDownload };
}

// ---------------------------------------------------------------------------------------------------------------
// The page

/**
 * On top, how many handed in and who is missing, with the ticket's slips (it works offline, with Firestore's cache). On
 * the computer, a zone to drop photos and a multiple selector; on the phone, "Take a photo" (the camera, one at a time)
 * and "Choose photos". In the demo, with the demo ticket (the QR codes of other tickets are not those of the photos),
 * also "Use sample photos", which is not offered again while its photos wait. Below, a card per photo. The names come
 * from the list only if it opens on this device; if not, only numbers.
 */
function CaptureView({ uid, ticketId, ticket, classId, c }: { uid: string; ticketId: string; ticket: TicketDoc; classId: string; c: ClassDoc }) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const { user, deviceId } = useSession();
  const roster = useRoster(classId, c.roster);
  const names = roster.state === 'ok' ? roster.names : null;
  const [phone] = useState(() => deviceKind() === 'web_mobile');
  const [over, setOver] = useState(false);
  const cameraInput = useRef<HTMLInputElement>(null);
  const chooseInput = useRef<HTMLInputElement>(null);
  const slips = useTicketSlips(uid, ticketId);
  const list = slips.state === 'ready' ? slips.list : [];
  const ready = slips.state === 'ready';
  const { cards, add, addSamples, keep, retryDownload } = useCaptureQueue({ uid, ticketId, boxCount: ticket.questions.length, seatCount: c.seatCount, deviceId, slips: list });
  const samples = user?.isAnonymous === true && ticketId === DEMO_TICKET_ID;
  const sampling = cards.some((card) => card.url !== null && (card.status === 'waiting' || card.status === 'processing'));

  function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    // So that choosing the same photo again processes it again.
    e.target.value = '';
    add(files);
  }

  function onDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (ready) setOver(true);
  }

  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setOver(false);
    if (ready) add(Array.from(e.dataTransfer.files));
  }

  const retake = () => (phone ? cameraInput : chooseInput).current?.click();

  return (
    <div className="tz-capture">
      <Delivered slips={slips} seatCount={c.seatCount} names={names} />
      <p className="tz-muted">{t('capture.lead')}</p>

      {phone ? (
        <div className="tz-capture__phone">
          <Button className="tz-capture__take" onClick={() => cameraInput.current?.click()} disabled={!ready}>
            {t('capture.takePhoto')}
          </Button>
          <Button variant="secondary" onClick={() => chooseInput.current?.click()} disabled={!ready}>
            {t('capture.choose')}
          </Button>
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} />
        </div>
      ) : (
        <div className={`tz-drop${over ? ' tz-drop--over' : ''}`} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
          <p className="tz-drop__text">{t(over ? 'capture.dropping' : 'capture.drop')}</p>
          <Button variant="secondary" onClick={() => chooseInput.current?.click()} disabled={!ready}>
            {t('capture.choose')}
          </Button>
        </div>
      )}
      <input ref={chooseInput} type="file" accept="image/*" multiple hidden onChange={onFiles} />

      {samples && (
        <div>
          <div className="tz-actions">
            <Button variant="secondary" onClick={() => addSamples(DEMO_PHOTOS)} disabled={!ready || sampling} aria-describedby={`${id}-sample`}>
              {t('capture.sample')}
            </Button>
          </div>
          <p className="tz-hint" id={`${id}-sample`}>
            {t('capture.sampleHint')}
          </p>
        </div>
      )}

      {cards.length > 0 && (
        <section className="tz-section" aria-labelledby={`${id}-photos`}>
          <h2 className="tz-section-title" id={`${id}-photos`}>
            {t('capture.photos')}
          </h2>
          <ol className="tz-capture__cards">
            {cards.map((card) => (
              <li key={card.id}>
                <CaptureCard
                  card={card}
                  slips={list}
                  names={names}
                  lang={lang}
                  onRetake={retake}
                  onKeep={() => keep(card.id)}
                  onDownloadAgain={() => retryDownload(card)}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/** "12 of 14 handed in. Missing: No. 13 · Mason D., No. 14 · Nora F." */
function Delivered({ slips, seatCount, names }: { slips: Slips; seatCount: number; names: Names }) {
  const t = useT();
  const [lang] = useLang();
  if (slips.state === 'loading') return <p className="tz-capture__summary tz-muted">{t('common.loading')}</p>;
  if (slips.state === 'failed') return <p className="tz-capture__summary tz-error-text">{t('capture.slipsLoadError')}</p>;
  const { done, missing } = delivered(slips.list, seatCount);
  return (
    <p className="tz-capture__summary" role="status">
      <strong>{t('capture.delivered', { done, count: seatCount })}</strong>
      {missing.length > 0 && (
        <>
          {' '}
          {/* The names in the clear do not go to the page's translation. */}
          <span translate="no">{t('capture.missing', { list: missing.map((seat) => displayName(seat, names, lang)).join(', ') })}</span>
        </>
      )}
    </p>
  );
}

const ADVICE: Record<CaptureRejection, StringKey> = {
  no_qr: 'capture.reject.qrs',
  one_qr: 'capture.reject.qrs',
  multiple_slips: 'capture.reject.multiple',
  bad_payload: 'capture.reject.notTiza',
  bad_geometry: 'capture.reject.geometry',
  out_of_frame: 'capture.reject.outOfFrame',
  too_small: 'capture.reject.tooSmall',
  other_ticket: 'capture.reject.otherTicket',
  seat_out_of_range: 'capture.reject.seat',
  decode_failed: 'capture.reject.decode',
  images_too_large: 'capture.reject.imagesTooLarge',
  photo_too_large: 'capture.reject.photoTooLarge',
};

/** The advice for a rejection: the other ticket's id or the seat number come from `detail`. */
function advice(t: Translate, reason: CaptureRejection, detail: string): string {
  if (reason === 'other_ticket') return t(ADVICE[reason], { id: detail });
  if (reason === 'seat_out_of_range') return t(ADVICE[reason], { seat: detail });
  return t(ADVICE[reason]);
}

const FAILED_TEXT = { fetch: 'capture.card.fetchError', process: 'capture.card.processError', save: 'capture.card.saveError' } as const;

type Sync = 'local' | 'synced' | 'superseded';

const SYNC_TEXT: Record<Sync, StringKey> = { local: 'capture.card.local', synced: 'capture.card.synced', superseded: 'capture.card.superseded' };

/**
 * Where a saved slip is: `local` while it has writes not yet uploaded (or the subscription does not bring it yet),
 * `synced` when it has already reached the server, and `superseded` if its number already has another capture, equally
 * new or newer.
 */
function syncOf(card: Extract<CardState, { status: 'saved' }>, slips: readonly SlipEntry[]): Sync {
  const entry = slips.find((s) => s.doc.seat === card.seat);
  if (!entry) return 'local';
  if (entry.doc.captureId !== card.captureId) return entry.doc.capturedAt >= card.capturedAt ? 'superseded' : 'local';
  return entry.hasPendingWrites ? 'local' : 'synced';
}

interface CardProps {
  card: Card;
  slips: readonly SlipEntry[];
  names: Names;
  lang: Lang;
  onRetake: () => void;
  onKeep: () => void;
  onDownloadAgain: () => void;
}

/** A photo's card: its crops, the number and the name, and its state. */
function CaptureCard({ card, slips, names, lang, onRetake, onKeep, onDownloadAgain }: CardProps) {
  const t = useT();
  if (card.status !== 'saved') {
    const tag = {
      waiting: { text: t('capture.card.waiting'), tone: ' tz-tag--pending' },
      processing: { text: t('capture.card.processing'), tone: ' tz-tag--pending' },
      rejected: { text: t('capture.card.rejected'), tone: ' tz-tag--error' },
      failed: { text: t('capture.card.rejected'), tone: ' tz-tag--error' },
    }[card.status];
    const message =
      card.status === 'rejected' ? advice(t, card.reason, card.detail) : card.status === 'failed' ? t(FAILED_TEXT[card.what]) : null;
    return (
      <article className={`tz-card tz-capture-card${message ? ' tz-capture-card--rejected' : ''}`}>
        <div className="tz-card__head">
          <h3 className="tz-card__title">{t('capture.card.photo', { n: card.n })}</h3>
          <span className={`tz-tag${tag.tone}`} role="status">
            {tag.text}
          </span>
        </div>
        {message && <p className="tz-capture-card__advice">{message}</p>}
        {card.status === 'failed' && card.what === 'fetch' && card.url !== null && (
          <div className="tz-actions">
            <Button variant="secondary" onClick={onDownloadAgain}>
              {t('capture.card.downloadAgain')}
            </Button>
          </div>
        )}
      </article>
    );
  }

  const sync = syncOf(card, slips);
  return (
    <article className="tz-card tz-capture-card">
      <div className="tz-card__head">
        <h3 className="tz-card__title" translate="no">
          {displayName(card.seat, names, lang)}
        </h3>
        <span className={`tz-tag${sync === 'synced' ? '' : ' tz-tag--pending'}`} role="status">
          {t(SYNC_TEXT[sync])}
        </span>
      </div>
      <div className="tz-capture-card__crops" role="group" aria-label={t('capture.card.boxes')}>
        {card.crops.map((url, k) => (
          <img key={url} src={url} alt={t('capture.card.box', { n: k + 1 })} />
        ))}
      </div>
      {card.replaced && <p className="tz-hint">{t('capture.card.replaced')}</p>}
      {!card.refined && !card.kept && sync !== 'superseded' && (
        <div className="tz-capture-card__warn">
          <p>{t('capture.card.notRefined')}</p>
          <div className="tz-actions">
            <Button onClick={onRetake}>{t('capture.card.retake')}</Button>
            <Button variant="secondary" onClick={onKeep}>
              {t('capture.card.keep')}
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

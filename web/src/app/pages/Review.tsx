import { useId, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useLang, useT } from '../../i18n/i18n';
import { boxSources } from '../../reading/boxStates';
import { displayName, useRoster } from '../classes/roster';
import { SourceBadges } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import { useSlipImages } from '../reading/useSlipImages';
import { useTicketSlips } from '../reading/useTicketSlips';
import type { TicketSlip } from '../../reading/ticketSlips';
import { Crop } from '../review/Crop';
import { ReviewControls } from '../review/ReviewControls';
import { reviewItemKey, reviewQueue, toReviewSlip } from '../review/reviewQueue';
import type { ReviewItem } from '../review/reviewQueue';
import { saveTeacherReading } from '../review/saveTeacherReading';
import { useReviewShortcuts } from '../review/shortcuts';
import { useSession } from '../session';

/**
 * The one-tap review of `/ticket/:ticketId/review` (spec §6.5). With `?manual=1`, manual entry: the pending boxes come
 * in too. TicketLayout already shows "This ticket does not exist" and the ticket's read errors.
 */
export function Review() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const [params] = useSearchParams();
  const manual = params.get('manual') === '1';
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const data = useTicketSlips(uid, ticketId);

  if (data.status === 'loading') return <p className="tz-muted">{t('common.loading')}</p>;
  if (data.status === 'failed') return <p className="tz-error-text">{t('read.loadError')}</p>;
  if (data.status === 'missing') return null;
  // The position and what was just saved belong to one ticket and one mode: on change, the review starts from zero.
  return (
    <ReviewView
      key={`${ticketId}/${manual}`}
      uid={uid}
      ticketId={ticketId}
      classId={data.ticket.classId}
      roster={data.classDoc?.roster ?? null}
      slips={data.slips}
      manual={manual}
    />
  );
}

interface ViewProps {
  uid: string;
  ticketId: string;
  classId: string;
  roster: Uint8Array | null;
  slips: TicketSlip[];
  manual: boolean;
}

/**
 * One box at a time, by question in number order: "Question 1 · 7 left", the large crop, the number and the name, the
 * source labels of its readings and the options. Confirming adds a batch with the teacher's reading and the current
 * capture, and moves on to the next without waiting for the Firestore reading to come back. `→`/`j` and `←`/`k`
 * navigate.
 */
function ReviewView({ uid, ticketId, classId, roster: envelope, slips, manual }: ViewProps) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const { deviceId } = useSession();
  const roster = useRoster(classId, envelope);
  const names = roster.state === 'ok' ? roster.names : null;
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  // The box in view; if it is no longer there (reviewed here or on another device), the one that took its place.
  const [cursor, setCursor] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });

  const reviewSlips = useMemo(() => slips.map(toReviewSlip), [slips]);
  // The slips with something to review: only for those are the images requested.
  const withItems = useMemo(
    () => [...new Set([...reviewQueue(reviewSlips, new Map(), { includePending: manual }).values()].flat().map((i) => i.slipId))],
    [reviewSlips, manual],
  );
  const images = useSlipImages(uid, withItems);
  const items = useMemo(
    () => [...reviewQueue(reviewSlips, images, { includePending: manual }).values()].flat().filter((item) => !saved.has(reviewItemKey(item))),
    [reviewSlips, images, manual, saved],
  );

  const found = cursor.key === null ? -1 : items.findIndex((item) => reviewItemKey(item) === cursor.key);
  const index = found >= 0 ? found : Math.min(cursor.index, items.length - 1);
  const item = index >= 0 ? items[index] : null;

  function go(delta: number) {
    const next = Math.max(0, Math.min(items.length - 1, index + delta));
    if (items[next]) setCursor({ key: reviewItemKey(items[next]), index: next });
  }

  useReviewShortcuts((action) => {
    if (action.kind === 'next') go(1);
    else if (action.kind === 'prev') go(-1);
    else return false;
    return true;
  });

  async function save(target: ReviewItem, raw: string, mark: 'illegible' | null) {
    const key = reviewItemKey(target);
    const at = items.indexOf(target);
    const after = items[at + 1];
    setSaved((s) => new Set(s).add(key));
    setCursor({ key: after ? reviewItemKey(after) : null, index: at });
    setFailed(false);
    try {
      await saveTeacherReading(uid, ticketId, deviceId, target, raw, mark);
    } catch (error) {
      console.error('could not save the review', error);
      setSaved((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
      setFailed(true);
    }
  }

  const left = item ? items.filter((i) => i.question === item.question).length : 0;
  const readings = item ? (slips.find((s) => s.id === item.slipId)?.readings ?? []).filter((r) => r.box === item.question) : [];

  return (
    <div className="tz-review">
      {manual && <p className="tz-hint">{t('review.manual')}</p>}
      {failed && (
        <Banner tone="error" alert onDismiss={() => setFailed(false)}>
          {t('review.saveError')}
        </Banner>
      )}
      {item ? (
        <section className="tz-review__item" aria-labelledby={`${id}-group`}>
          <h2 className="tz-section-title" id={`${id}-group`}>
            {t(left === 1 ? 'review.group.one' : 'review.group.other', { n: item.question, count: left })}
          </h2>
          <article className="tz-card tz-review-card">
            <Crop bytes={item.crop} alt={t('review.crop', { n: item.question, seat: displayName(item.seat, null, lang) })} />
            <div className="tz-card__head">
              {/* The names in the clear do not go to the page's translation. */}
              <p className="tz-card__title" translate="no">
                {displayName(item.seat, names, lang)}
              </p>
              <SourceBadges readings={readings} summary={boxSources(readings)} />
            </div>
            <ReviewControls item={item} onSave={(raw, mark) => void save(item, raw, mark)} />
          </article>
          <div className="tz-review__nav">
            <Button variant="quiet" onClick={() => go(-1)} disabled={index === 0} aria-keyshortcuts="ArrowLeft k">
              {t('review.prev')}
            </Button>
            <span className="tz-muted">{t('review.position', { n: index + 1, total: items.length })}</span>
            <Button variant="quiet" onClick={() => go(1)} disabled={index === items.length - 1} aria-keyshortcuts="ArrowRight j">
              {t('review.next')}
            </Button>
          </div>
        </section>
      ) : (
        <p className="tz-muted">{t('review.empty')}</p>
      )}
    </div>
  );
}

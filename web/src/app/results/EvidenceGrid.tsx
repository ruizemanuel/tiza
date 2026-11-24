import { useId, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type { BoxState, Question } from '@tiza/shared';
import type { SlipImagesDoc, SuggestionDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { boxSources } from '../../reading/boxStates';
import { displayName } from '../classes/roster';
import { SourceBadges, SuggestionBadge } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import type { TicketSlip } from '../../reading/ticketSlips';
import { Crop } from '../review/Crop';
import { ReviewControls } from '../review/ReviewControls';
import { reviewItem, reviewItemKey, toReviewSlip } from '../review/reviewQueue';
import type { ReviewItem } from '../review/reviewQueue';
import { saveTeacherReading } from '../review/saveTeacherReading';
import { useSession } from '../session';

interface Props {
  uid: string;
  ticketId: string;
  question: Question;
  title: string;
  /** The slips that back the tapped number, by seat number; `suggestion`: the suggestion of its error, if it is one. */
  items: { slip: TicketSlip; suggestion: SuggestionDoc | null }[];
  images: Map<string, SlipImagesDoc>;
  names: Record<number, string> | null;
  onClose(): void;
}

/** What the box says: its value, blank, illegible or, unresolved, what the readings read. */
function BoxValue({ state }: { state: BoxState }): ReactNode {
  const t = useT();
  if (state.illegible) return t('review.illegible');
  if (state.blank) return t('review.blank');
  const value = state.value ?? (state.candidates.length > 0 ? state.candidates.join(' / ') : null);
  return value === null ? t('results.evidence.noValue') : <span translate="no">{value}</span>;
}

/**
 * The evidence of a number in the results (spec §6.6): the crop of each box that backs it, with the value read, the
 * label of the real sources of its readings (`boxSources`, never the recipe) and, if its error is a suggestion,
 * "Suggested" with the source of that suggestion. Tapping a crop opens the review options (`ReviewControls`) in that
 * place, one crop at a time (their shortcuts apply to the whole page); what is chosen is saved as a teacher's reading,
 * and the box moves to the row that fits it.
 */
export function EvidenceGrid({ uid, ticketId, question, title, items, images, names, onClose }: Props): JSX.Element {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const { deviceId } = useSession();
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function save(item: ReviewItem, raw: string, mark: 'illegible' | null) {
    setOpen(null);
    setFailed(false);
    // The box may leave this grid: focus goes back to the title.
    heading.current?.focus();
    try {
      await saveTeacherReading(uid, ticketId, deviceId, item, raw, mark);
    } catch (error) {
      console.error('could not save the correction', error);
      setFailed(true);
    }
  }

  const boxes = items.map(({ slip, suggestion }) => ({
    item: reviewItem(toReviewSlip(slip), question.n, images),
    readings: slip.readings.filter((r) => r.box === question.n),
    suggestion,
  }));

  return (
    <section className="tz-evidence" aria-labelledby={`${id}-title`}>
      <div className="tz-section__head">
        <h3 className="tz-evidence__title" id={`${id}-title`} ref={heading} tabIndex={-1}>
          {title}
        </h3>
        <Button variant="quiet" onClick={onClose}>
          {t('results.evidence.close')}
        </Button>
      </div>
      {failed && (
        <Banner tone="error" alert onDismiss={() => setFailed(false)}>
          {t('review.saveError')}
        </Banner>
      )}
      {boxes.length === 0 ? (
        <p className="tz-muted">{t('results.evidence.empty')}</p>
      ) : (
        <ul className="tz-evidence__grid">
          {boxes.map(({ item, readings, suggestion }) => {
            const key = reviewItemKey(item);
            const isOpen = open === key;
            // Outside the text (attributes), only the number: the names in the clear do not go to the page's
            // translation.
            const seat = displayName(item.seat, null, lang);
            return (
              <li key={key} className={`tz-evidence__item${isOpen ? ' tz-evidence__item--open' : ''}`}>
                <button
                  type="button"
                  className="tz-evidence__crop"
                  aria-expanded={isOpen}
                  aria-label={t('results.evidence.review', { n: question.n, seat })}
                  onClick={() => setOpen(isOpen ? null : key)}
                >
                  <Crop bytes={item.crop} alt={t('review.crop', { n: question.n, seat })} />
                </button>
                <p className="tz-evidence__name" translate="no">
                  {displayName(item.seat, names, lang)}
                </p>
                <p className="tz-evidence__value">
                  <BoxValue state={item.state} />
                </p>
                <div className="tz-evidence__tags">
                  <SourceBadges readings={readings} summary={boxSources(readings)} />
                  {item.state.status === 'reviewed' && <span className="tz-tag">{t('read.status.reviewed')}</span>}
                  {suggestion && (
                    <>
                      <span className="tz-tag tz-tag--pending">{t('results.suggested')}</span>
                      <SuggestionBadge suggestions={[suggestion]} />
                    </>
                  )}
                </div>
                {isOpen && (
                  <div className="tz-evidence__editor">
                    <ReviewControls item={item} onSave={(raw, mark) => void save(item, raw, mark)} />
                    <div>
                      <Button variant="quiet" onClick={() => setOpen(null)}>
                        {t('results.evidence.cancel')}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

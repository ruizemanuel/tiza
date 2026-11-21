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
  /** Las tiras que respaldan el número tocado, por número de lista; `suggestion`: la sugerencia de su error, si lo es. */
  items: { slip: TicketSlip; suggestion: SuggestionDoc | null }[];
  images: Map<string, SlipImagesDoc>;
  names: Record<number, string> | null;
  onClose(): void;
}

/** Lo que dice el casillero: su valor, en blanco, ilegible o, sin resolver, lo que leyeron las lecturas. */
function BoxValue({ state }: { state: BoxState }): ReactNode {
  const t = useT();
  if (state.illegible) return t('review.illegible');
  if (state.blank) return t('review.blank');
  const value = state.value ?? (state.candidates.length > 0 ? state.candidates.join(' / ') : null);
  return value === null ? t('results.evidence.noValue') : <span translate="no">{value}</span>;
}

/**
 * La evidencia de un número de los resultados (spec §6.6): el recorte de cada casillero que lo respalda, con el valor
 * leído, la etiqueta de las fuentes reales de sus lecturas (`boxSources`, nunca la receta) y, si su error es una
 * sugerencia, "Sugerido" con la fuente de esa sugerencia. Tocar un recorte abre las opciones de la revisión
 * (`ReviewControls`) en ese lugar, de a un recorte por vez (sus atajos valen en toda la página); lo elegido se guarda
 * como una lectura del docente, y el casillero pasa a la fila que le toque.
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
    // El casillero puede irse de esta grilla: el foco vuelve al título.
    heading.current?.focus();
    try {
      await saveTeacherReading(uid, ticketId, deviceId, item, raw, mark);
    } catch (error) {
      console.error('No se pudo guardar la corrección', error);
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
            // Fuera del texto (atributos), solo el número: los nombres en claro no van a la traducción de la página.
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

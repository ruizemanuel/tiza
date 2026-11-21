import { useEffect, useId, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { appendReadings, subscribeSlipImages } from '../../data/repo';
import type { SlipImagesDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { boxSources } from '../../reading/boxStates';
import { displayName, useRoster } from '../classes/roster';
import { SourceBadges } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import { useTicketSlips } from '../reading/useTicketSlips';
import type { TicketSlip } from '../reading/useTicketSlips';
import { ReviewControls } from '../review/ReviewControls';
import { reviewQueue, teacherReading } from '../review/reviewQueue';
import type { ReviewItem, ReviewSlip } from '../review/reviewQueue';
import { useReviewShortcuts } from '../review/shortcuts';
import { useSession } from '../session';

/**
 * La revisión de un toque de `/ticket/:ticketId/review` (spec §6.5). Con `?manual=1`, la carga a mano: entran también
 * los casilleros pendientes. TicketLayout ya muestra "no existe" y los errores de lectura del ticket.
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
  // La posición y lo recién guardado son de un ticket y de un modo: al cambiar, la revisión empieza de cero.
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

const itemKey = (item: ReviewItem) => `${item.slipId}/${item.captureId}/${item.question}`;

/**
 * Las imágenes de las tiras, de Firestore o de su caché, mientras tengan algo por revisar. Lo ya leído queda al cambiar
 * el conjunto (así el recorte que se ve no parpadea); reviewQueue solo toma las imágenes de la captura vigente.
 */
function useSlipImages(uid: string, slipIds: string[]): Map<string, SlipImagesDoc> {
  const key = [...slipIds].sort().join(' ');
  const [images, setImages] = useState<Map<string, SlipImagesDoc>>(() => new Map());
  useEffect(() => {
    const ids = key ? key.split(' ') : [];
    const stops = ids.map((id) =>
      subscribeSlipImages(uid, id, (doc) =>
        setImages((prev) => {
          const next = new Map(prev);
          if (doc) next.set(id, doc);
          else next.delete(id);
          return next;
        }),
      ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [uid, key]);
  return images;
}

/** Los bytes JPEG del recorte como URL `data:`: un recorte pesa pocos kB, y así no hay URL de objeto que revocar. */
function jpegDataUrl(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

function Crop({ bytes, alt }: { bytes: Uint8Array | null; alt: string }) {
  const t = useT();
  const src = useMemo(() => (bytes ? jpegDataUrl(bytes) : null), [bytes]);
  if (!src) return <p className="tz-review-card__nocrop tz-muted">{t('review.noCrop')}</p>;
  return <img className="tz-review-card__crop" src={src} alt={alt} />;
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
 * Un casillero a la vez, por pregunta en orden de número: "Pregunta 1 · quedan 7", el recorte grande, el número y el
 * nombre, las etiquetas de fuente de sus lecturas y las opciones. Confirmar agrega un lote con la lectura del docente y
 * la captura vigente, y pasa al siguiente sin esperar a que vuelva la lectura de Firestore. `→`/`j` y `←`/`k` navegan.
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
  // El casillero que se ve; si ya no está (se revisó acá o en otro equipo), el que quedó en su lugar.
  const [cursor, setCursor] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });

  const reviewSlips = useMemo(
    () => slips.map((s): ReviewSlip => ({ id: s.id, seat: s.doc.seat, captureId: s.doc.captureId, types: s.types, states: s.states })),
    [slips],
  );
  // Las tiras con algo por revisar: solo de esas se piden las imágenes.
  const withItems = useMemo(
    () => [...new Set([...reviewQueue(reviewSlips, new Map(), { includePending: manual }).values()].flat().map((i) => i.slipId))],
    [reviewSlips, manual],
  );
  const images = useSlipImages(uid, withItems);
  const items = useMemo(
    () => [...reviewQueue(reviewSlips, images, { includePending: manual }).values()].flat().filter((item) => !saved.has(itemKey(item))),
    [reviewSlips, images, manual, saved],
  );

  const found = cursor.key === null ? -1 : items.findIndex((item) => itemKey(item) === cursor.key);
  const index = found >= 0 ? found : Math.min(cursor.index, items.length - 1);
  const item = index >= 0 ? items[index] : null;

  function go(delta: number) {
    const next = Math.max(0, Math.min(items.length - 1, index + delta));
    if (items[next]) setCursor({ key: itemKey(items[next]), index: next });
  }

  useReviewShortcuts((action) => {
    if (action.kind === 'next') go(1);
    else if (action.kind === 'prev') go(-1);
    else return false;
    return true;
  });

  async function save(target: ReviewItem, raw: string, mark: 'illegible' | null) {
    const key = itemKey(target);
    const at = items.indexOf(target);
    const after = items[at + 1];
    setSaved((s) => new Set(s).add(key));
    setCursor({ key: after ? itemKey(after) : null, index: at });
    setFailed(false);
    try {
      await appendReadings(uid, {
        ticketId,
        seat: target.seat,
        captureId: target.captureId,
        deviceId,
        readings: [{ ...teacherReading(raw, mark, Date.now()), box: target.question }],
      });
    } catch (error) {
      console.error('No se pudo guardar la revisión', error);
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
              {/* Los nombres en claro no van a la traducción de la página. */}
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

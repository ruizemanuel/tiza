import { useEffect, useId } from 'react';
import { useParams } from 'react-router';
import { chooseRecipe, imagesToCloud } from '@tiza/shared';
import type { RecipeDecision } from '@tiza/shared';
import { preloadAppModelClient } from '../../ai/appClient';
import { useLang, useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import { displayStatus, readingOpen, slipSources, storedAttempts } from '../../reading/boxStates';
import type { DisplayStatus } from '../../reading/boxStates';
import { displayName, useRoster } from '../classes/roster';
import { SourceBadges } from '../components/SourceBadge';
import { Banner, Button, ButtonLink } from '../components/ui';
import { useReading } from '../reading/useEngine';
import type { ReadingSession } from '../reading/useEngine';
import { useTicketSlips } from '../reading/useTicketSlips';
import type { TicketSlip } from '../../reading/ticketSlips';
import { useSession } from '../session';

/**
 * La página de lectura de `/ticket/:ticketId/read`: cuántos casilleros hay en cada estado, el panel "Este equipo", los
 * avisos de la receta y la lista de tiras. Los estados salen de Firestore (displayStates con el `exhaustedBoxes`
 * guardado), así que todos los equipos, y las pestañas que no corren el motor, ven lo mismo. TicketLayout ya muestra
 * "no existe" y los errores de lectura del ticket.
 */
export function Read() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const data = useTicketSlips(uid, ticketId);

  // "Activar la lectura" tiene que llegar a initDeviceModel dentro del gesto: el cliente se carga antes.
  useEffect(preloadAppModelClient, []);

  if (data.status === 'loading') return <p className="tz-muted">{t('common.loading')}</p>;
  if (data.status === 'failed') return <p className="tz-error-text">{t('read.loadError')}</p>;
  if (data.status === 'missing') return null;
  return <ReadView ticketId={ticketId} classId={data.ticket.classId} roster={data.classDoc?.roster ?? null} slips={data.slips} />;
}

/** El orden de los conteos. Desempatados aparece solo si hay alguno: con el desempate apagado (así arranca), nunca. */
const COUNT_ORDER: readonly DisplayStatus[] = ['accepted', 'arbitrated', 'blank', 'pending', 'pending_retrying', 'to_review', 'reviewed'];

const TAG_TONE: Record<DisplayStatus, string> = {
  accepted: '',
  arbitrated: '',
  blank: '',
  reviewed: '',
  pending: ' tz-tag--pending',
  pending_retrying: ' tz-tag--pending',
  to_review: ' tz-tag--review',
};

/** El aviso de una receta que no lee ahora en este equipo ni en la nube. */
function waitNotice(decision: RecipeDecision): StringKey | null {
  if (decision.recipe === 'wait') return decision.why === 'offline' ? 'read.wait.offline' : 'read.wait.computer';
  if (decision.recipe === 'none') return 'read.none';
  return null;
}

interface ViewProps {
  ticketId: string;
  classId: string;
  roster: Uint8Array | null;
  slips: TicketSlip[];
}

function ReadView({ ticketId, classId, roster: envelope, slips }: ViewProps) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const reading = useReading();
  const roster = useRoster(classId, envelope);
  const names = roster.state === 'ok' ? roster.names : null;

  const statuses = slips.map((s) => s.states.map((state) => displayStatus(state, storedAttempts(s.doc).log)));
  const all = statuses.flat();
  const count = (status: DisplayStatus) => all.filter((s) => s === status).length;
  const waiting = all.some((s) => s === 'pending' || s === 'pending_retrying');

  const forced = reading.isForced(ticketId);
  const decision = chooseRecipe({ ...reading.routing, forceCloud: forced });
  const notice = waiting ? waitNotice(decision) : null;
  const otherTab = reading.engine === 'other_tab';
  const otherTabId = `${id}-other-tab`;
  // Con todas las tiras resueltas, la nube no leería nada: ni el botón ni el aviso de que se leen ahí (tarea 18, m1).
  const anyOpen = slips.some((s) => readingOpen({ slip: s.doc, readings: s.readings, types: s.types }));
  const canForce = anyOpen && reading.routing.preference === 'auto' && imagesToCloud(reading.routing);

  return (
    <div className="tz-read">
      <ul className="tz-read-counts" aria-label={t('read.counts')}>
        {COUNT_ORDER.filter((status) => status !== 'arbitrated' || count(status) > 0).map((status) => (
          <li key={status} className="tz-read-counts__item">
            <span className="tz-read-counts__n">{count(status)}</span>
            <span className="tz-read-counts__label">{t(`read.count.${status}`)}</span>
          </li>
        ))}
      </ul>

      {notice && (
        <Banner tone={notice === 'read.none' ? 'warning' : 'info'}>
          {t(notice)}
          {notice === 'read.none' && (
            <>
              {' '}
              <ButtonLink to={`/ticket/${ticketId}/review?manual=1`} variant="secondary">
                {t('read.manual')}
              </ButtonLink>
            </>
          )}
        </Banner>
      )}

      {canForce &&
        (forced ? (
          <p className="tz-status">{t('read.forced')}</p>
        ) : (
          <div className="tz-actions">
            <Button variant="secondary" onClick={() => reading.forceCloud(ticketId)} disabled={otherTab} aria-describedby={otherTab ? otherTabId : undefined}>
              {t('read.forceCloud')}
            </Button>
          </div>
        ))}

      <DevicePanel reading={reading} decision={decision} otherTabId={otherTabId} />

      <section className="tz-section" aria-labelledby={`${id}-slips`}>
        <h2 className="tz-section-title" id={`${id}-slips`}>
          {t('read.slips.title')}
        </h2>
        {slips.length === 0 ? (
          <p className="tz-muted">{t('read.slips.empty')}</p>
        ) : (
          <ol className="tz-cards tz-read-slips">
            {slips.map((slip, k) => (
              <li key={slip.id} className="tz-card tz-read-slip">
                <div className="tz-card__head">
                  {/* Los nombres en claro no van a la traducción de la página. */}
                  <h3 className="tz-card__title" translate="no">
                    {displayName(slip.doc.seat, names, lang)}
                  </h3>
                  <SourceBadges readings={slip.readings} summary={slipSources(slip.readings)} />
                </div>
                <ol className="tz-read-slip__boxes" aria-label={t('read.slip.boxes')}>
                  {statuses[k].map((status, i) => (
                    <li key={i} className="tz-read-slip__box">
                      <span className="tz-read-slip__n">{i + 1}</span>
                      <span className={`tz-tag${TAG_TONE[status]}`}>{t(`read.status.${status}`)}</span>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/**
 * "Este equipo": si lee en local y el botón para activarlo (tras el gesto, con el progreso de la descarga), la receta
 * que sigue, cuánto lleva el motor y, si el motor corre en otra pestaña, ese aviso, que también explica por qué los
 * botones no se pueden usar acá.
 */
function DevicePanel({ reading, decision, otherTabId }: { reading: ReadingSession; decision: RecipeDecision; otherTabId: string }) {
  const t = useT();
  const id = useId();
  const { capability, enabling, progress } = reading;
  const otherTab = reading.engine === 'other_tab';
  const checking = capability === 'unknown' || capability === 'checking';
  const state: StringKey = checking ? 'read.device.checking' : capability === 'ready' ? 'read.device.ready' : 'read.device.off';
  const next: StringKey | null = decision.recipe === 'local' ? 'read.next.local' : decision.recipe === 'cloud' ? 'read.next.cloud' : null;
  // "Leyendo 12 de 36": solo mientras el motor de esta pestaña lee (slipId es la tira recién leída; null, sin nada que hacer).
  const active = reading.engine === 'running' && progress?.slipId && (progress.recipe === 'local' || progress.recipe === 'cloud') ? progress : null;

  return (
    <section className="tz-section tz-read-device" aria-labelledby={`${id}-device`}>
      <h2 className="tz-section-title" id={`${id}-device`}>
        {t('read.device.title')}
      </h2>
      <p>{t(state)}</p>
      {enabling !== null ? (
        <div className="tz-read-device__enabling" role="status">
          <p>{t('read.device.enabling', { percent: Math.round(enabling * 100) })}</p>
          <progress max={1} value={enabling} aria-label={t('read.device.enable')} />
        </div>
      ) : (
        capability !== 'ready' && (
          <div className="tz-actions">
            <Button onClick={reading.enable} disabled={checking || otherTab} aria-describedby={otherTab ? otherTabId : undefined}>
              {t('read.device.enable')}
            </Button>
          </div>
        )
      )}
      {reading.enableFailed && enabling === null && <p className="tz-error-text">{t('read.device.enableFailed')}</p>}
      {otherTab && (
        <p className="tz-status" id={otherTabId}>
          {t('read.otherTab')}
        </p>
      )}
      {next && <p>{t(next)}</p>}
      {active && <p role="status">{t(active.recipe === 'local' ? 'read.progress.local' : 'read.progress.cloud', { done: active.done, total: active.total })}</p>}
    </section>
  );
}

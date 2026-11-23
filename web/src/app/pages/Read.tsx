import { useEffect, useId, useState } from 'react';
import { useParams } from 'react-router';
import { chooseRecipe, imagesToCloud } from '@tiza/shared';
import type { RecipeDecision } from '@tiza/shared';
import { preloadAppModelClient } from '../../ai/appClient';
import { rearmCloudReads } from '../../data/repo';
import type { CloudRearm } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import { displayStatus, readingOpen, slipSources, storedAttempts } from '../../reading/boxStates';
import type { DisplayStatus } from '../../reading/boxStates';
import { cloudRearmFor, cloudWorkLeft } from '../../reading/rearm';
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
 * guardado), así que todos los equipos, y las pestañas que no corren el motor, ven lo mismo. En la demo, si el motor de
 * esta pestaña tiene la nube en pausa por el tope diario del visitante o porque no puede contar sus llamadas (su
 * progreso lo dice), un aviso lo explica y "Leer ahora en la nube" queda apagado. TicketLayout ya muestra "no existe" y
 * los errores de lectura del ticket.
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
  return <ReadView uid={uid} ticketId={ticketId} classId={data.ticket.classId} roster={data.classDoc?.roster ?? null} slips={data.slips} />;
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

/**
 * El aviso de una receta que no lee ahora en este equipo ni en la nube. Sin los ajustes guardados (`settingsLoaded`
 * false), el enrutador supone "Solo mis dispositivos" y la preferencia real no se sabe: "ningún equipo puede leer" o
 * "espera a la compu" podrían no ser ciertos. Sin conexión, las tiras esperan la conexión; con conexión, los ajustes
 * (tarea 2b: Firestore caído o un oyente que falló).
 */
function waitNotice(decision: RecipeDecision, settingsLoaded: boolean, online: boolean): StringKey | null {
  if (decision.recipe !== 'wait' && decision.recipe !== 'none') return null;
  if (!settingsLoaded) return online ? 'read.wait.settings' : 'read.wait.offline';
  if (decision.recipe === 'wait') return decision.why === 'offline' ? 'read.wait.offline' : 'read.wait.computer';
  return 'read.none';
}

/**
 * Demo: el aviso de la nube en pausa en el motor de esta pestaña, o null sin pausa. El tope diario del visitante la
 * pausa hasta el día local siguiente; una cuenta que falla sin ser la red, unos minutos (D5). La variante `.local`
 * (este equipo sigue leyendo) va solo con la receta local: con Nano listo, un ticket marcado para la nube no se lee acá.
 */
function cloudPauseNotice(reading: ReadingSession, decision: RecipeDecision): StringKey | null {
  if (reading.engine !== 'running') return null;
  const local = decision.recipe === 'local';
  if (reading.progress?.demoLimit) return local ? 'read.demoLimit.local' : 'read.demoLimit';
  if (reading.progress?.demoUncountable) return local ? 'read.demoUncountable.local' : 'read.demoUncountable';
  return null;
}

interface ViewProps {
  uid: string;
  ticketId: string;
  classId: string;
  roster: Uint8Array | null;
  slips: TicketSlip[];
}

function ReadView({ uid, ticketId, classId, roster: envelope, slips }: ViewProps) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const reading = useReading();
  const { config, settingsLoaded } = useSession();
  // Las marcas que pidió esta página, hasta que las tiras las muestren (la escritura tarda un momento en volver).
  const [rearms, setRearms] = useState<ReadonlyMap<string, CloudRearm>>(new Map());
  const roster = useRoster(classId, envelope);
  const names = roster.state === 'ok' ? roster.names : null;

  const statuses = slips.map((s) => s.states.map((state) => displayStatus(state, storedAttempts(s.doc).log)));
  const all = statuses.flat();
  const count = (status: DisplayStatus) => all.filter((s) => s === status).length;
  const waiting = all.some((s) => s === 'pending' || s === 'pending_retrying');

  const forced = reading.isForced(ticketId);
  const decision = chooseRecipe({ ...reading.routing, forceCloud: forced });
  const online = reading.routing.online;
  const notice = waiting ? waitNotice(decision, settingsLoaded, online) : null;
  const otherTab = reading.engine === 'other_tab';
  const otherTabId = `${id}-other-tab`;
  // Demo: la nube en pausa en el motor de esta pestaña. Su aviso es también el motivo del botón apagado.
  const pauseNotice = cloudPauseNotice(reading, decision);
  const cloudPaused = pauseNotice !== null;
  const pauseNoticeId = `${id}-cloud-pause`;
  // Con todas las tiras resueltas, la nube no leería nada: ni el botón ni el aviso de que se leen ahí (tarea 18, m1).
  const anyOpen = slips.some((s) => readingOpen({ slip: s.doc, readings: s.readings, types: s.types }));
  const canForce = anyOpen && reading.routing.preference === 'auto' && imagesToCloud(reading.routing);
  // "Se leen ahora en la nube" solo si la receta de nube tiene algo que leer; si no, lo dice y el botón vuelve.
  const policy = { arbiterAutoAccept: config.arbiterAutoAccept };
  const cloudWork = forced && slips.some((s) => cloudWorkLeft({ slip: s.doc, readings: s.readings, types: s.types }, rearms.get(s.id), config.models, policy));
  // Sin conexión (`online`), la receta de nube espera: ni "se leen ahora en la nube" ni "no queda nada por probar";
  // queda el aviso de sin conexión.

  /**
   * "Leer ahora en la nube": un pedido nuevo. Marca el ticket para la nube y vuelve a armar una vez las lecturas de nube
   * agotadas de sus tiras abiertas (la marca de cada una, en Firestore: una recarga no la deshace). Una marca que no se
   * pudo escribir sale de la cuenta de la página: el motor no la va a ver.
   */
  function readInCloud() {
    const marks = new Map<string, CloudRearm>();
    for (const s of slips) {
      if (!readingOpen({ slip: s.doc, readings: s.readings, types: s.types })) continue;
      const mark = cloudRearmFor(s.doc);
      if (mark) marks.set(s.id, mark);
    }
    setRearms(marks);
    reading.forceCloud(ticketId);
    for (const [slipId, mark] of marks) {
      rearmCloudReads(uid, slipId, mark).catch((error: unknown) => {
        console.error('No se pudo pedir otra vez la lectura en la nube de una tira', error);
        setRearms((prev) => {
          const next = new Map(prev);
          next.delete(slipId);
          return next;
        });
      });
    }
  }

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

      {pauseNotice && anyOpen && (
        <Banner tone="info">
          <span id={pauseNoticeId}>{t(pauseNotice)}</span>
        </Banner>
      )}

      {canForce &&
        (cloudPaused ? (
          // La nube no lee nada mientras dura la pausa: ni "se leen ahora en la nube" ni un botón que no haría nada.
          <div className="tz-actions">
            <Button variant="secondary" disabled aria-describedby={pauseNoticeId}>
              {t('read.forceCloud')}
            </Button>
          </div>
        ) : cloudWork ? (
          online && <p className="tz-status">{t('read.forced')}</p>
        ) : (
          <>
            {forced && online && <p className="tz-status">{t('read.forcedNone')}</p>}
            <div className="tz-actions">
              <Button variant="secondary" onClick={readInCloud} disabled={otherTab} aria-describedby={otherTab ? otherTabId : undefined}>
                {t('read.forceCloud')}
              </Button>
            </div>
          </>
        ))}

      <DevicePanel reading={reading} decision={decision} otherTabId={otherTabId} cloudPaused={cloudPaused} />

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
 * botones no se pueden usar acá. Con la nube en pausa en la demo (el tope, o una cuenta que falla), no dice que lee en
 * la nube.
 */
function DevicePanel({
  reading,
  decision,
  otherTabId,
  cloudPaused,
}: {
  reading: ReadingSession;
  decision: RecipeDecision;
  otherTabId: string;
  cloudPaused: boolean;
}) {
  const t = useT();
  const id = useId();
  const { capability, enabling, progress } = reading;
  const otherTab = reading.engine === 'other_tab';
  const checking = capability === 'unknown' || capability === 'checking';
  const state: StringKey = checking ? 'read.device.checking' : capability === 'ready' ? 'read.device.ready' : 'read.device.off';
  const next: StringKey | null = decision.recipe === 'local' ? 'read.next.local' : decision.recipe === 'cloud' && !cloudPaused ? 'read.next.cloud' : null;
  // "Leyendo 12 de 36": solo mientras el motor de esta pestaña lee (slipId es la tira recién leída; null, sin nada que hacer).
  const active =
    reading.engine === 'running' && progress?.slipId && (progress.recipe === 'local' || (progress.recipe === 'cloud' && !cloudPaused)) ? progress : null;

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

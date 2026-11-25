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
 * The reading page of `/ticket/:ticketId/read`: how many boxes are in each state, the "This device" panel, the recipe
 * notices and the list of slips. The states come from Firestore (displayStates with the stored `exhaustedBoxes`), so
 * all devices, and the tabs that do not run the engine, see the same. In the demo, if this tab's engine has the cloud
 * paused because of the visitor's daily cap or because it cannot count its calls (its progress says so), a notice
 * explains it and "Read now in the cloud" stays off. TicketLayout already shows "This ticket does not exist" and the
 * ticket's read errors.
 */
export function Read() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const data = useTicketSlips(uid, ticketId);

  // "Turn on reading on this device" has to reach initDeviceModel within the gesture: the client is loaded beforehand.
  useEffect(preloadAppModelClient, []);

  if (data.status === 'loading') return <p className="tz-muted">{t('common.loading')}</p>;
  if (data.status === 'failed') return <p className="tz-error-text">{t('read.loadError')}</p>;
  if (data.status === 'missing') return null;
  return <ReadView uid={uid} ticketId={ticketId} classId={data.ticket.classId} roster={data.classDoc?.roster ?? null} slips={data.slips} />;
}

/**
 * The order of the counts. "Accepted by tiebreak" appears only if there is any: with the tiebreak off (how it
 * starts), never.
 */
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
 * The notice of a recipe that does not read now on this device or in the cloud. Without the saved settings
 * (`settingsLoaded` false), the router assumes "Only my devices" and the real preference is not known: "No device can
 * read" or "Your computer was active in the last 24 hours" might not be true. Offline, the slips wait for the
 * connection; online, for the settings (task 2b: Firestore down or a listener that failed).
 */
function waitNotice(decision: RecipeDecision, settingsLoaded: boolean, online: boolean): StringKey | null {
  if (decision.recipe !== 'wait' && decision.recipe !== 'none') return null;
  if (!settingsLoaded) return online ? 'read.wait.settings' : 'read.wait.offline';
  if (decision.recipe === 'wait') return decision.why === 'offline' ? 'read.wait.offline' : 'read.wait.computer';
  return 'read.none';
}

/**
 * Demo: the notice of the cloud paused in this tab's engine, or null without a pause. The visitor's daily cap pauses it
 * until the next local day; an account that fails without being the network, a few minutes (D5). The `.local` variant
 * (this device keeps reading) goes only with the local recipe: with Nano ready, a ticket marked for the cloud is not
 * read here.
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
  // The marks this page asked for, until the slips show them (the write takes a moment to come back).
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
  // Demo: the cloud paused in this tab's engine. Its notice is also the reason for the disabled button.
  const pauseNotice = cloudPauseNotice(reading, decision);
  const cloudPaused = pauseNotice !== null;
  const pauseNoticeId = `${id}-cloud-pause`;
  // With all slips resolved, the cloud would read nothing: neither the button nor the notice that they are read there
  // (task 18, m1).
  const anyOpen = slips.some((s) => readingOpen({ slip: s.doc, readings: s.readings, types: s.types }));
  const canForce = anyOpen && reading.routing.preference === 'auto' && imagesToCloud(reading.routing);
  // "This ticket's slips are read in the cloud now" only if the cloud recipe has something to read; if not, it says so
  // and the button comes back.
  const policy = { arbiterAutoAccept: config.arbiterAutoAccept };
  const cloudWork = forced && slips.some((s) => cloudWorkLeft({ slip: s.doc, readings: s.readings, types: s.types }, rearms.get(s.id), config.models, policy));

  /**
   * "Read now in the cloud": a new request. It marks the ticket for the cloud and re-arms, once, the exhausted cloud
   * readings of its open slips (each one's mark, in Firestore: a reload does not undo it). A mark that could not be
   * written is taken out of the page's tally: the engine will not see it.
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
        console.error('could not re-request the cloud reading of a slip', error);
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
          // The cloud reads nothing while the pause lasts: neither "This ticket's slips are read in the cloud now" nor
          // a button that would do nothing.
          <div className="tz-actions">
            <Button variant="secondary" disabled aria-describedby={pauseNoticeId}>
              {t('read.forceCloud')}
            </Button>
          </div>
        ) : cloudWork ? (
          // Offline (`online` false), the cloud recipe waits: neither "This ticket's slips are read in the cloud now"
          // here nor "No cloud reading is left to try" below; the offline notice stays.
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
                  {/* The names in the clear do not go to the page's translation. */}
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
 * "This device": whether it reads locally and the button to turn it on (after the gesture, with the download
 * progress), the recipe that follows, how far the engine has got and, if the engine runs in another tab, that notice,
 * which also explains why the buttons cannot be used here. With the cloud paused in the demo (the cap, or an account
 * that fails), it does not say that it reads in the cloud.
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
  // "Reading 12 of 36": only while this tab's engine reads (slipId is the slip just read; null, with nothing to do).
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

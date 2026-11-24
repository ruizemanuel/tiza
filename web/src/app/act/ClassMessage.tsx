import { useId, useState } from 'react';
import type { JSX } from 'react';
import { demoBudget, demoFailure, isDemoFailure, runWithAppClient } from '../../ai/appTask';
import type { DemoFailure } from '../../ai/appTask';
import { isDeviceTimeout } from '../../ai/modelClient';
import type { TaskFailure } from '../../ai/runTask';
import { runTextTask } from '../../ai/textTask';
import { useT } from '../../i18n/i18n';
import { forbiddenNames } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { useReading } from '../reading/useEngine';
import { SourceBadge } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import type { TicketResults } from '../results/useTicketData';
import { useSession } from '../session';
import { classMessageInput, settledGroups } from './actInputs';
import { ShareText } from './ShareText';

/**
 * The message for the whole class (spec §6.7): a text for all the families, without individual data, with
 * `class_message` on `prefer_on_device`. It goes to the local model if this browser has it available and to the cloud
 * if not; the label shows the source that answered. It carries the names on the list as forbidden text, as in the
 * cloud. It is not saved: it stays on the page to copy or share.
 */
export function ClassMessage({ data, roster }: { data: TicketResults; roster: RosterView }): JSX.Element {
  const t = useT();
  const id = useId();
  const { user, config } = useSession();
  const { capability, reportLocalFailure } = useReading();
  const [message, setMessage] = useState<{ text: string; source: 'ON_DEVICE' | 'IN_CLOUD'; model: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<TaskFailure | DemoFailure | null>(null);

  const hasGroups = settledGroups(data.diagnosis).length > 0;
  // Past the demo's daily cap, another attempt would not go out and would count one more call: it waits until the
  // notice is closed.
  const canWrite = roster.state !== 'loading' && !busy && hasGroups && failure !== 'demo_limit';

  async function write() {
    if (!canWrite) return;
    setBusy(true);
    setFailure(null);
    const input = classMessageInput(data.ticket, data.diagnosis, data.classDoc.seatCount);
    // With Gemini Nano ready on this device, the demo does not count the call: the device answers it (see countedClient).
    const budget = demoBudget(user, config, capability === 'ready');
    const r = await runWithAppClient('could not write the class message', budget, (client) =>
      runTextTask(client, 'class_message', input, config.textModels, forbiddenNames(roster), 'prefer_on_device'),
    );
    setBusy(false);
    // Gemini Nano did not answer in time: it counts as a local failure of the session, like the engine's.
    if (!r.ok && isDeviceTimeout(r.detail)) reportLocalFailure();
    if (!r.ok) setFailure(demoFailure(r) ?? r.failure);
    else setMessage({ text: r.json.text, source: r.source, model: r.model });
  }

  const note = !hasGroups ? t('act.nothingYet') : roster.state === 'loading' ? t('act.rosterLoading') : '';

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('act.message.title')}
      </h2>
      <p className="tz-muted">{t('act.message.lead')}</p>
      {message && (
        <div className="tz-card tz-act__output">
          <p className="tz-act__text" lang={data.ticket.language}>
            {message.text}
          </p>
          <p>
            <SourceBadge source={message.source} task="message" model={message.model} />
          </p>
          <ShareText text={message.text} describedBy={`${id}-title`} />
        </div>
      )}
      <div>
        <div className="tz-actions">
          <Button onClick={() => void write()} disabled={!canWrite} aria-describedby={`${id}-note`}>
            {busy ? t('act.message.working') : message ? t('act.rewrite') : t('act.message.write')}
          </Button>
        </div>
        <p className="tz-hint tz-status" id={`${id}-note`}>
          {note}
        </p>
      </div>
      {failure && (
        <Banner tone="error" alert onDismiss={() => setFailure(null)}>
          {t(isDemoFailure(failure) ? `failure.${failure}` : `act.failure.${failure}`)}
        </Banner>
      )}
    </section>
  );
}

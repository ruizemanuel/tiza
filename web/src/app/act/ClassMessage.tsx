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
 * El mensaje general del curso (spec §6.7): un texto para todas las familias, sin datos individuales, con
 * `class_message` por `prefer_on_device`. Va al modelo local si este navegador lo tiene disponible y a la nube si no;
 * la etiqueta muestra la fuente que respondió. Lleva los nombres de la lista como texto prohibido, como en la nube.
 * No se guarda: queda en la página para copiarlo o compartirlo.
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
  // Pasado el tope diario de la demo, otro intento no saldría y contaría una llamada más: espera hasta cerrar el aviso.
  const canWrite = roster.state !== 'loading' && !busy && hasGroups && failure !== 'demo_limit';

  async function write() {
    if (!canWrite) return;
    setBusy(true);
    setFailure(null);
    const input = classMessageInput(data.ticket, data.diagnosis, data.classDoc.seatCount);
    // Con Gemini Nano listo en este equipo, la demo no cuenta la llamada: la responde el dispositivo (ver countedClient).
    const budget = demoBudget(user, config, capability === 'ready');
    const r = await runWithAppClient('No se pudo escribir el mensaje del curso', budget, (client) =>
      runTextTask(client, 'class_message', input, config.textModels, forbiddenNames(roster), 'prefer_on_device'),
    );
    setBusy(false);
    // Gemini Nano no respondió a tiempo: cuenta como una falla local de la sesión, como las del motor.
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

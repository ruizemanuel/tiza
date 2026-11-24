import { useParams } from 'react-router';
import { useT } from '../../i18n/i18n';
import { ClassMessage } from '../act/ClassMessage';
import { ReteachPlan } from '../act/ReteachPlan';
import { StudentNotes } from '../act/StudentNotes';
import { useRoster } from '../classes/roster';
import { useTicketResults } from '../results/useTicketData';
import type { TicketResults } from '../results/useTicketData';
import { useSession } from '../session';

/**
 * "Act" at `/ticket/:ticketId/act` (spec §6.7): the reteach plan by group (cloud), the notes per student (on this
 * device, or cloud templates without names) and the message for the families (prefer the device). Each output carries
 * the label of its real source. While the class names are opened, nothing calls a model. TicketLayout already shows
 * "This ticket does not exist" and the ticket's errors.
 */
export function Act() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const data = useTicketResults(ticketId);
  if (data === null) return <p className="tz-muted">{t('common.loading')}</p>;
  if (data === 'failed') return <p className="tz-error-text">{t('results.loadError')}</p>;
  // What was written and opened belongs to one ticket: when it changes, the page starts from zero.
  return <ActView key={ticketId} ticketId={ticketId} data={data} />;
}

function ActView({ ticketId, data }: { ticketId: string; data: TicketResults }) {
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const roster = useRoster(data.classDoc.id, data.classDoc.roster);
  return (
    <div className="tz-act">
      <ReteachPlan uid={uid} ticketId={ticketId} data={data} roster={roster} />
      <StudentNotes uid={uid} ticketId={ticketId} data={data} roster={roster} />
      <ClassMessage data={data} roster={roster} />
    </div>
  );
}

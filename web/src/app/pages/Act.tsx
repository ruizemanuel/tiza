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
 * "Actuar" en `/ticket/:ticketId/act` (spec §6.7): el plan de refuerzo por grupo (nube), las notas por alumno (en este
 * equipo, o plantillas de la nube sin nombres) y el mensaje para las familias (preferir el dispositivo). Cada salida
 * lleva la etiqueta de su fuente real. Mientras se abren los nombres del curso, nada llama a un modelo. TicketLayout ya
 * muestra "no existe" y los errores del ticket.
 */
export function Act() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const data = useTicketResults(ticketId);
  if (data === null) return <p className="tz-muted">{t('common.loading')}</p>;
  if (data === 'failed') return <p className="tz-error-text">{t('results.loadError')}</p>;
  // Lo escrito y lo abierto son de un ticket: al cambiar, la página empieza de cero.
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

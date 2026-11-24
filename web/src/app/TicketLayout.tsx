import { useEffect, useState } from 'react';
import { NavLink, Outlet, useParams } from 'react-router';
import type { TicketDoc } from '../data/schema';
import { subscribeTicket } from '../data/repo';
import { useT } from '../i18n/i18n';
import { useSession } from './session';

const TICKET_PAGES = ['edit', 'print', 'capture', 'read', 'review', 'results', 'act'] as const;

type Loaded = { ticketId: string } & ({ state: 'ready'; ticket: TicketDoc } | { state: 'missing' } | { state: 'failed' });

/**
 * The frame of a ticket's pages (`/ticket/:ticketId/…`): the topic as the title, the grade, the status and one tab per
 * page. A draft shows only the edit tab. It goes inside RequireUser.
 */
export function TicketLayout() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!uid) return undefined;
    return subscribeTicket(
      uid,
      ticketId,
      (ticket) => setLoaded(ticket ? { ticketId, state: 'ready', ticket } : { ticketId, state: 'missing' }),
      () => setLoaded({ ticketId, state: 'failed' }),
    );
  }, [uid, ticketId]);

  // What was loaded is valid only for the route's ticket: when moving to another, its first read is awaited.
  const current = loaded?.ticketId === ticketId ? loaded : null;
  if (!current) return <p className="tz-muted">{t('common.loading')}</p>;
  if (current.state === 'missing') return <p className="tz-muted">{t('ticket.notFound')}</p>;
  if (current.state === 'failed') return <p className="tz-muted">{t('ticket.loadError')}</p>;

  const { ticket } = current;
  const pages = ticket.status === 'approved' ? TICKET_PAGES : (['edit'] as const);
  return (
    <div className="tz-ticket">
      <header className="tz-ticket__header">
        <h1 className="tz-page-title">{ticket.topic}</h1>
        <p className="tz-ticket__meta">
          <span>{t('ticket.grade', { grade: ticket.grade })}</span>
          <span className={`tz-tag${ticket.status === 'draft' ? ' tz-tag--draft' : ''}`}>{t(`ticket.status.${ticket.status}`)}</span>
        </p>
      </header>
      <nav className="tz-tabs" aria-label={t('ticket.tabs')}>
        {pages.map((page) => (
          <NavLink key={page} to={page} className="tz-tabs__tab">
            {t(`ticket.page.${page}`)}
          </NavLink>
        ))}
      </nav>
      <div className="tz-ticket__page">
        <Outlet />
      </div>
    </div>
  );
}

import { useT } from '../../i18n/i18n';
import { ButtonLink, PageHeader } from '../components/ui';

/** El inicio: los cursos y los tickets del docente, y los accesos para crear uno nuevo. */
export function Home() {
  const t = useT();
  return (
    <>
      <PageHeader title={t('home.title')} lead={t('home.intro')} />
      <div className="tz-actions">
        <ButtonLink to="/class/new">{t('page.classNew')}</ButtonLink>
        <ButtonLink to="/ticket/new" variant="secondary">
          {t('page.ticketNew')}
        </ButtonLink>
      </div>
    </>
  );
}

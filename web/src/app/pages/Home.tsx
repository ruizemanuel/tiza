import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { subscribeClasses } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { ClassDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { ButtonLink, PageHeader } from '../components/ui';
import { useSession } from '../session';

type Classes = { uid: string } & ({ state: 'ready'; list: Entry<ClassDoc>[] } | { state: 'failed' });

/** The home: the shortcuts to create a class or a ticket, and the teacher's classes (the tickets are in each class). */
export function Home() {
  const t = useT();
  const id = useId();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const [classes, setClasses] = useState<Classes | null>(null);

  useEffect(() => {
    if (!uid) return undefined;
    return subscribeClasses(
      uid,
      (list) => setClasses({ uid, state: 'ready', list }),
      () => setClasses({ uid, state: 'failed' }),
    );
  }, [uid]);

  // What was loaded is valid only for the user who loaded it.
  const current = classes?.uid === uid ? classes : null;
  return (
    <>
      <PageHeader title={t('home.title')} lead={t('home.intro')} />
      <div className="tz-actions">
        <ButtonLink to="/class/new">{t('page.classNew')}</ButtonLink>
        <ButtonLink to="/ticket/new" variant="secondary">
          {t('page.ticketNew')}
        </ButtonLink>
      </div>
      <section className="tz-section" aria-labelledby={`${id}-classes`}>
        <h2 className="tz-section-title" id={`${id}-classes`}>
          {t('home.classes.title')}
        </h2>
        {!current ? (
          <p className="tz-muted">{t('common.loading')}</p>
        ) : current.state === 'failed' ? (
          <p className="tz-muted">{t('home.classes.loadError')}</p>
        ) : current.list.length === 0 ? (
          <p className="tz-muted">{t('home.classes.empty')}</p>
        ) : (
          <ul className="tz-list">
            {current.list.map(({ id: classId, doc }) => (
              <li key={classId}>
                <Link to={`/class/${classId}`} className="tz-list__item">
                  <span className="tz-list__title">{doc.name}</span>
                  <span className="tz-list__meta">
                    {t('class.grade', { grade: doc.grade })} ·{' '}
                    {t(doc.seatCount === 1 ? 'class.students.one' : 'class.students.other', { count: doc.seatCount })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { sealRoster } from '../../crypto/envelope';
import { encodeRecoveryCode } from '../../crypto/recoveryCode';
import { subscribeClasses, subscribeTickets, updateClassRoster } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { ClassDoc, TicketDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { LANGUAGE_NAMES } from '../../i18n/strings';
import { NamesField } from '../classes/NamesField';
import { RecoverySheet } from '../classes/RecoverySheet';
import { displayName, namesText, parseNamesText, useClassKey, useRoster } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { Banner, Button, ButtonLink, PageHeader } from '../components/ui';
import { useSession } from '../session';
import { LinkDevice } from './LinkDevice';

type Loaded = { classId: string } & ({ state: 'ready'; doc: ClassDoc } | { state: 'missing' } | { state: 'failed' });

/** "Grado: 5 · 28 alumnos · Idioma: Español". */
function classSummary(t: ReturnType<typeof useT>, c: ClassDoc): string {
  const students = t(c.seatCount === 1 ? 'class.students.one' : 'class.students.other', { count: c.seatCount });
  return [t('class.grade', { grade: c.grade }), students, t('class.language', { language: LANGUAGE_NAMES[c.language] })].join(' · ');
}

/**
 * La página del curso: los tickets y "Nuevo ticket", los números de lista con sus nombres (abiertos en este equipo),
 * el vínculo de dispositivos y, con una clave que sirve, el código de recuperación. Sin la clave, los números y un aviso.
 */
export function ClassPage() {
  const t = useT();
  const { classId = '' } = useParams();
  const { user } = useSession();
  const uid = user?.uid ?? '';
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!uid) return undefined;
    return subscribeClasses(
      uid,
      (classes) => {
        const found = classes.find((c) => c.id === classId);
        setLoaded(found ? { classId, state: 'ready', doc: found.doc } : { classId, state: 'missing' });
      },
      () => setLoaded({ classId, state: 'failed' }),
    );
  }, [uid, classId]);

  // Lo leído vale solo para el curso de la ruta: al pasar a otro, se espera su primera lectura.
  const current = loaded?.classId === classId ? loaded : null;
  if (!current) return <p className="tz-muted">{t('common.loading')}</p>;
  if (current.state === 'missing') return <p className="tz-muted">{t('class.notFound')}</p>;
  if (current.state === 'failed') return <p className="tz-muted">{t('class.loadError')}</p>;
  return <ClassView key={classId} uid={uid} classId={classId} c={current.doc} />;
}

function ClassView({ uid, classId, c }: { uid: string; classId: string; c: ClassDoc }) {
  const t = useT();
  const roster = useRoster(classId, c.roster);
  return (
    <>
      <PageHeader title={c.name} lead={classSummary(t, c)} />
      {roster.state === 'no_key' && <Banner tone="info">{t('class.noKey')}</Banner>}
      {roster.state === 'bad_key' && <Banner tone="warning">{t('class.badKey')}</Banner>}
      <Tickets uid={uid} classId={classId} />
      <Students uid={uid} classId={classId} c={c} roster={roster} />
      <LinkDevice classId={classId} envelope={c.roster} state={roster.state} />
      <RecoveryCode classId={classId} c={c} roster={roster} />
    </>
  );
}

/**
 * El código de recuperación otra vez, con una clave que sirve (abre la lista, o el curso no tiene nombres): así el
 * docente que salió de la página de creación sin guardarlo lo puede ver e imprimir. Queda oculto hasta que se pide,
 * como el QR de vínculo, porque la pantalla puede estar proyectada. La hoja impresa lleva la fecha de creación del curso.
 */
function RecoveryCode({ classId, c, roster }: { classId: string; c: ClassDoc; roster: RosterView }) {
  const t = useT();
  const id = useId();
  const key = useClassKey(classId);
  const [shown, setShown] = useState(false);
  const [encoded, setEncoded] = useState<{ key: Uint8Array; code: string } | null>(null);

  useEffect(() => {
    if (!shown || !key) return undefined;
    let live = true;
    void encodeRecoveryCode(key).then((code) => {
      if (live) setEncoded({ key, code });
    });
    return () => {
      live = false;
    };
  }, [shown, key]);

  const working = !!key && (roster.state === 'ok' || roster.state === 'empty');
  if (!working) return null;
  const code = shown && encoded?.key === key ? encoded.code : null;
  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('recovery.codeLabel')}
      </h2>
      <p className="tz-muted">{t('recovery.section.hint')}</p>
      <div className="tz-actions">
        <Button variant="secondary" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
          {shown ? t('recovery.hide') : t('recovery.show')}
        </Button>
        {code && (
          <Button variant="secondary" onClick={() => window.print()}>
            {t('recovery.print')}
          </Button>
        )}
      </div>
      {code && (
        <>
          <p className="tz-code tz-recovery-again" translate="no">
            {code}
          </p>
          <RecoverySheet name={c.name} grade={c.grade} code={code} createdAt={c.createdAt} />
        </>
      )}
    </section>
  );
}

function Tickets({ uid, classId }: { uid: string; classId: string }) {
  const t = useT();
  const id = useId();
  const [tickets, setTickets] = useState<Entry<TicketDoc>[] | 'failed' | null>(null);

  useEffect(() => subscribeTickets(uid, classId, setTickets, () => setTickets('failed')), [uid, classId]);

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <div className="tz-section__head">
        <h2 className="tz-section-title" id={`${id}-title`}>
          {t('class.tickets.title')}
        </h2>
        <ButtonLink to={`/ticket/new?classId=${encodeURIComponent(classId)}`}>{t('page.ticketNew')}</ButtonLink>
      </div>
      {tickets === null ? (
        <p className="tz-muted">{t('common.loading')}</p>
      ) : tickets === 'failed' ? (
        <p className="tz-muted">{t('class.tickets.loadError')}</p>
      ) : tickets.length === 0 ? (
        <p className="tz-muted">{t('class.tickets.empty')}</p>
      ) : (
        <ul className="tz-list">
          {tickets.map(({ id: ticketId, doc }) => (
            <li key={ticketId}>
              <Link to={`/ticket/${ticketId}`} className="tz-list__item">
                <span className="tz-list__title">{doc.topic}</span>
                <span className={`tz-tag${doc.status === 'draft' ? ' tz-tag--draft' : ''}`}>{t(`ticket.status.${doc.status}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Los números de lista con sus nombres y, con una clave que sirve, la edición de los nombres: el texto nuevo se sella
 * otra vez con la clave del curso, también sin nombres: la lista sellada sigue sirviendo para comprobar claves.
 */
function Students({ uid, classId, c, roster }: { uid: string; classId: string; c: ClassDoc; roster: RosterView }) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const key = useClassKey(classId);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<'saved' | 'error' | 'problems' | null>(null);

  const canEdit = !!key && (roster.state === 'ok' || roster.state === 'empty');
  const seats = Array.from({ length: c.seatCount }, (_, i) => i + 1);

  async function save() {
    if (draft === null || !key || saving) return;
    const parsed = parseNamesText(draft, c.seatCount);
    if (parsed.problems.length > 0) {
      setStatus('problems');
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      await updateClassRoster(uid, classId, await sealRoster(key, classId, parsed.roster));
      setDraft(null);
      setStatus('saved');
    } catch (error) {
      console.error('No se pudo guardar la lista del curso', error);
      setStatus('error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <div className="tz-section__head">
        <h2 className="tz-section-title" id={`${id}-title`}>
          {t('class.students.title')}
        </h2>
        {canEdit && draft === null && (
          <Button
            variant="secondary"
            onClick={() => {
              setStatus(null);
              setDraft(namesText(roster.names));
            }}
          >
            {roster.state === 'empty' ? t('class.names.add') : t('class.names.edit')}
          </Button>
        )}
      </div>
      {draft !== null ? (
        <div className="tz-form">
          <NamesField value={draft} onChange={setDraft} seatCount={c.seatCount} label={t('class.names.label')} />
          <div className="tz-actions">
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? t('class.names.saving') : t('class.names.save')}
            </Button>
            <Button variant="quiet" onClick={() => setDraft(null)} disabled={saving}>
              {t('class.names.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {roster.state === 'empty' && <p className="tz-muted">{t('class.students.noNames')}</p>}
          <ol className="tz-seats" translate="no">
            {seats.map((seat) => (
              <li key={seat}>{displayName(seat, roster.names, lang)}</li>
            ))}
          </ol>
        </>
      )}
      <p className={status === 'saved' || status === null ? 'tz-status' : 'tz-status tz-error-text'} role="status">
        {status === 'saved'
          ? t('class.names.saved')
          : status === 'error'
            ? t('class.names.saveError')
            : status === 'problems'
              ? t('classNew.error.names')
              : ''}
      </p>
    </section>
  );
}

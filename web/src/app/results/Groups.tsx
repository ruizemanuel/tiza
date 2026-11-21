import { useId, useState } from 'react';
import type { FormEvent, JSX } from 'react';
import type { Diagnosis, GroupKey } from '@tiza/shared';
import { setGroupOverride } from '../../data/repo';
import type { TicketDoc } from '../../data/schema';
import { useLang, useT } from '../../i18n/i18n';
import { displayName } from '../classes/roster';
import { Banner, Button } from '../components/ui';

interface Props {
  uid: string;
  ticketId: string;
  ticket: TicketDoc;
  diagnosis: Diagnosis;
  names: Record<number, string> | null;
}

type T = ReturnType<typeof useT>;

/** El nombre de un grupo: el del error conceptual en los m:<id>. */
function groupLabel(key: GroupKey, ticket: TicketDoc, t: T): string {
  if (key.startsWith('m:')) return ticket.misconceptions.find((m) => `m:${m.id}` === key)?.name ?? key;
  return t(`results.group.${key as Exclude<GroupKey, `m:${string}`>}`);
}

/** Si el docente movió a ese alumno y el traslado vale (diagnose ignora los que no). */
function moved(seat: number, ticket: TicketDoc, diagnosis: Diagnosis): boolean {
  const overrides = ticket.groupOverrides ?? {}; // un documento sin traslados puede traer null
  return Object.hasOwn(overrides, String(seat)) && overrides[String(seat)] === diagnosis.groupOf[seat];
}

/**
 * "Para mañana" (spec §6.6): cada grupo del diagnóstico con su cantidad y sus alumnos (el nombre solo con la lista
 * abierta; si no, el número), y la opción de mover a un alumno que entregó (`setGroupOverride`) o devolverlo a su grupo
 * automático.
 */
export function Groups({ uid, ticketId, ticket, diagnosis, names }: Props): JSX.Element {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  return (
    <section className="tz-section tz-groups" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('results.groups.title')}
      </h2>
      <ul className="tz-cards tz-groups__list">
        {diagnosis.groups.map((group) => (
          <li key={group.key} className="tz-card tz-group">
            <h3 className="tz-card__title">
              {groupLabel(group.key, ticket, t)} ({group.seats.length})
            </h3>
            <ul className="tz-group__seats">
              {group.seats.map((seat) => (
                <li key={seat} className="tz-group__seat">
                  {/* Los nombres en claro no van a la traducción de la página. */}
                  <span translate="no">{displayName(seat, names, lang)}</span>
                  {moved(seat, ticket, diagnosis) && <span className="tz-tag tz-tag--pending">{t('results.groups.moved')}</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {diagnosis.submitted.length > 0 && <MoveStudent uid={uid} ticketId={ticketId} ticket={ticket} diagnosis={diagnosis} names={names} />}
    </section>
  );
}

const AUTO = 'auto';

function MoveStudent({ uid, ticketId, ticket, diagnosis, names }: Props) {
  const t = useT();
  const [lang] = useLang();
  const id = useId();
  const [seat, setSeat] = useState(diagnosis.submitted[0]);
  const [target, setTarget] = useState<GroupKey | typeof AUTO>('ready');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Los traslados que acepta diagnose: listos, un error del ticket o mirar de cerca.
  const targets: GroupKey[] = ['ready', ...ticket.misconceptions.map((m): GroupKey => `m:${m.id}`), 'close_look'];
  const chosen = diagnosis.submitted.includes(seat) ? seat : diagnosis.submitted[0];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDone(null);
    setFailed(false);
    const who = displayName(chosen, null, lang);
    try {
      await setGroupOverride(uid, ticketId, chosen, target === AUTO ? null : target);
      setDone(target === AUTO ? t('results.move.undone', { seat: who }) : t('results.move.done', { seat: who, group: groupLabel(target, ticket, t) }));
    } catch (error) {
      console.error('No se pudo mover al alumno de grupo', error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="tz-move" onSubmit={(e) => void submit(e)} aria-labelledby={`${id}-title`}>
      <h3 className="tz-label" id={`${id}-title`}>
        {t('results.move.title')}
      </h3>
      <div className="tz-move__row">
        <div className="tz-field">
          <label className="tz-label tz-label--small" htmlFor={`${id}-seat`}>
            {t('results.move.student')}
          </label>
          <select id={`${id}-seat`} className="tz-input tz-input--select" translate="no" value={chosen} onChange={(e) => setSeat(Number(e.target.value))}>
            {diagnosis.submitted.map((s) => (
              <option key={s} value={s}>
                {displayName(s, names, lang)}
              </option>
            ))}
          </select>
        </div>
        <div className="tz-field">
          <label className="tz-label tz-label--small" htmlFor={`${id}-group`}>
            {t('results.move.group')}
          </label>
          <select id={`${id}-group`} className="tz-input tz-input--select" value={target} onChange={(e) => setTarget(e.target.value as GroupKey | typeof AUTO)}>
            {targets.map((key) => (
              <option key={key} value={key}>
                {groupLabel(key, ticket, t)}
              </option>
            ))}
            <option value={AUTO}>{t('results.move.auto')}</option>
          </select>
        </div>
        <Button type="submit" disabled={busy}>
          {t('results.move.submit')}
        </Button>
      </div>
      <p className="tz-status" role="status">
        {done}
      </p>
      {failed && (
        <Banner tone="error" alert onDismiss={() => setFailed(false)}>
          {t('results.move.error')}
        </Banner>
      )}
    </form>
  );
}

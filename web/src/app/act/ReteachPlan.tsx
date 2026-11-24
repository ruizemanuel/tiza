import { useEffect, useId, useState } from 'react';
import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { TASKS } from '@tiza/shared';
import type { GroupKey, PlanReteachOutput } from '@tiza/shared';
import { demoBudget, demoFailure, isDemoFailure, runWithAppClient } from '../../ai/appTask';
import type { DemoFailure } from '../../ai/appTask';
import type { TaskFailure } from '../../ai/runTask';
import { runTextTask } from '../../ai/textTask';
import { savePlan, subscribePlan } from '../../data/repo';
import type { PlanDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import { forbiddenNames } from '../classes/roster';
import type { RosterView } from '../classes/roster';
import { SourceBadge } from '../components/SourceBadge';
import { Banner, Button } from '../components/ui';
import { groupLabel } from '../results/groupLabel';
import type { TicketResults } from '../results/useTicketData';
import { useSession } from '../session';
import { draftFromOutput } from '../tickets/draft';
import { saveDraftTicket } from '../tickets/newTicket';
import { planReteachInput, settledGroups } from './actInputs';
import { ShareText } from './ShareText';

interface Props {
  uid: string;
  ticketId: string;
  data: TicketResults;
  roster: RosterView;
}

/** A saved plan, already read: the groups in the shape of plan_reteach and the next ticket as it arrived. */
interface StoredPlan {
  groups: PlanReteachOutput['groups'];
  nextTicket: unknown;
}

/**
 * Reads `plans/{ticketId}`: the groups with the plan_reteach parser, and the next ticket apart, without looking at it,
 * so that a damaged draft does not hide the plan (it is looked at when opened). null if the groups lack the shape.
 */
function readPlan(value: unknown): StoredPlan | null {
  if (typeof value !== 'object' || value === null) return null;
  const { nextTicket = null, ...rest } = value as Record<string, unknown>;
  const parsed = TASKS.plan_reteach.parseOutput({ ...rest, nextTicket: null });
  return parsed ? { groups: parsed.groups, nextTicket } : null;
}

/** The keys the page knows how to name; a saved plan could bring another. */
function isGroupKey(key: string): key is GroupKey {
  return key === 'ready' || key === 'close_look' || key.startsWith('m:');
}

/**
 * The reteach plan (spec §6.7): for each group with a result, a 10-minute activity and two exercises, plus the draft of
 * the next ticket if asked. It goes to the cloud (`plan_reteach`, with the text models and the names on the list as
 * forbidden text) with the sizes and errors of the groups, never with students, and is saved in `plans/{ticketId}`.
 * "Open the next ticket in the editor" creates a draft of the class with the plan's source.
 */
export function ReteachPlan({ uid, ticketId, data, roster }: Props): JSX.Element {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const { user, config, online } = useSession();
  const [stored, setStored] = useState<PlanDoc | null | undefined>(undefined);
  const [includeNext, setIncludeNext] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<TaskFailure | DemoFailure | 'save' | null>(null);
  const [opening, setOpening] = useState<'busy' | 'broken' | 'save' | null>(null);

  useEffect(
    () =>
      subscribePlan(
        uid,
        ticketId,
        (plan) => setStored(plan),
        () => setStored(null),
      ),
    [uid, ticketId],
  );

  const { ticket, classDoc, diagnosis } = data;
  const hasGroups = settledGroups(diagnosis).length > 0;
  // Past the demo's daily cap, another attempt would not go out and would count one more call: it waits until the
  // notice is closed.
  const canWrite = online && roster.state !== 'loading' && !busy && hasGroups && failure !== 'demo_limit';
  const plan = stored ? readPlan(stored.plan) : null;
  const labelOf = (key: string) => (isGroupKey(key) ? groupLabel(key, ticket, t) : key);

  async function write() {
    if (!canWrite) return;
    setBusy(true);
    setFailure(null);
    setOpening(null);
    const input = planReteachInput(ticket, diagnosis, includeNext);
    try {
      const r = await runWithAppClient('could not write the reteach plan', demoBudget(user, config), (client) =>
        runTextTask(client, 'plan_reteach', input, config.textModels, forbiddenNames(roster)),
      );
      if (!r.ok) {
        setFailure(demoFailure(r) ?? r.failure);
        return;
      }
      // On the cloud route, runTask accepts only an IN_CLOUD answer.
      await savePlan(uid, { ticketId, plan: r.json, source: 'IN_CLOUD', model: r.model, createdAt: Date.now() });
    } catch (error) {
      console.error('could not save the reteach plan', error);
      setFailure('save');
    } finally {
      setBusy(false);
    }
  }

  async function openNext(nextTicket: unknown, doc: PlanDoc) {
    const out = typeof nextTicket === 'object' && nextTicket !== null ? TASKS.generate_ticket.parseOutput(nextTicket) : null;
    if (!out) {
      setOpening('broken');
      return;
    }
    setOpening('busy');
    try {
      const draft = draftFromOutput(out, { topic: ticket.topic, grade: ticket.grade, language: ticket.language, questionCount: ticket.questions.length === 4 ? 4 : 5 });
      const next = await saveDraftTicket(uid, draft, { id: classDoc.id, demo: classDoc.demo }, { source: doc.source, model: doc.model });
      navigate(`/ticket/${next}/edit`);
    } catch (error) {
      console.error('could not save the next ticket', error);
      setOpening('save');
    }
  }

  const shareText = plan
    ? plan.groups
        .map((g) => [labelOf(g.key), `${t('act.plan.activity')}: ${g.activity}`, ...g.exercises.map((e, i) => `${i + 1}. ${e}`)].join('\n'))
        .join('\n\n')
    : '';
  const note = !hasGroups ? t('act.nothingYet') : !online ? t('act.offline') : roster.state === 'loading' ? t('act.rosterLoading') : '';

  return (
    <section className="tz-section" aria-labelledby={`${id}-title`}>
      <h2 className="tz-section-title" id={`${id}-title`}>
        {t('act.plan.title')}
      </h2>
      <p className="tz-muted">{t('act.plan.lead')}</p>

      {stored && !plan && <p className="tz-error-text">{t('act.plan.unreadable')}</p>}
      {stored && plan && (
        <div className="tz-act__output">
          <p>
            <SourceBadge source={stored.source} task="plan" model={stored.model} />
          </p>
          <ul className="tz-cards">
            {plan.groups.map((g) => (
              <li key={g.key} className="tz-card tz-act__group">
                <h3 className="tz-card__title">{labelOf(g.key)}</h3>
                <div className="tz-act__text" lang={ticket.language}>
                  <p>
                    <strong>{t('act.plan.activity')}</strong>
                  </p>
                  <p>{g.activity}</p>
                  <p>
                    <strong>{t('act.plan.exercises')}</strong>
                  </p>
                  <ol className="tz-act__exercises">
                    {g.exercises.map((exercise, i) => (
                      <li key={i}>{exercise}</li>
                    ))}
                  </ol>
                </div>
              </li>
            ))}
          </ul>
          <ShareText text={shareText} describedBy={`${id}-title`} />
          {plan.nextTicket !== null && (
            <div className="tz-act__next">
              <h3 className="tz-card__title">{t('act.plan.nextTicket')}</h3>
              <p className="tz-hint">{t('act.plan.nextTicketHint')}</p>
              <div className="tz-actions">
                <Button variant="secondary" onClick={() => void openNext(plan.nextTicket, stored)} disabled={opening === 'busy'}>
                  {opening === 'busy' ? t('act.plan.opening') : t('act.plan.openNext')}
                </Button>
              </div>
              {(opening === 'broken' || opening === 'save') && (
                <Banner tone="error" alert onDismiss={() => setOpening(null)}>
                  {t(opening === 'broken' ? 'act.plan.nextBroken' : 'act.plan.openError')}
                </Banner>
              )}
            </div>
          )}
        </div>
      )}

      <div>
        <label className="tz-choice tz-choice--compact tz-act__option">
          <input type="checkbox" checked={includeNext} onChange={(e) => setIncludeNext(e.target.checked)} />
          <span className="tz-choice__title">{t('act.plan.includeNext')}</span>
        </label>
        <div className="tz-actions">
          <Button onClick={() => void write()} disabled={!canWrite} aria-describedby={`${id}-note`}>
            {busy ? t('act.plan.working') : stored ? t('act.rewrite') : t('act.plan.write')}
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

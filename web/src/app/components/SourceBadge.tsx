import { useId, useState } from 'react';
import type { JSX } from 'react';
import type { Reading } from '@tiza/shared';
import type { SuggestionDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import type { ReadingSource } from '../../reading/boxStates';

export type SourceTask = 'read' | 'generate' | 'classify' | 'plan' | 'note' | 'template' | 'message';

type Source = 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED';

/** The tasks that always use a cloud model: the reason for readings (no local model, or the cloud was chosen) does not apply to them. */
const CLOUD_ONLY: readonly SourceTask[] = ['generate', 'classify', 'plan', 'template'];

/**
 * Why that route was used, true for the task: those that always go to the cloud have their own; a student's note is
 * written only on one of the teacher's devices; the class message says whether Gemini Nano was available. For readings,
 * the reason of their source: a reading on the device may have been made by another of the teacher's devices (the
 * computer, seen from the phone), so its reason holds on any device that shows it. A cloud reading of something that a
 * device also read (`alsoOnDevice`) cannot say that there was no local model: it was added to the device's readings, as
 * the arbiter of a disputed box, as reading 2, because the teacher asked for the cloud, or because a device lost Nano.
 */
function reasonKey(source: Source, task: SourceTask, alsoOnDevice: boolean): StringKey {
  if (source === 'RECORDED') return 'source.why.RECORDED';
  if (source === 'IN_CLOUD' && task === 'read' && alsoOnDevice) return 'source.why.read.IN_CLOUD.withDevice';
  if (source === 'IN_CLOUD' && CLOUD_ONLY.includes(task)) return `source.why.${task as 'generate' | 'classify' | 'plan' | 'template'}`;
  if (source === 'ON_DEVICE' && task === 'note') return 'source.why.note';
  if (task === 'message') return `source.why.message.${source}`;
  return `source.why.${source}`;
}

/**
 * What was sent, by task. A recorded reading sent nothing; neither did the class message written on the device: it did
 * not leave this device, like a note. A reading on the device did not go to any cloud model.
 */
function sentKey(source: Source, task: SourceTask): StringKey {
  if (source === 'RECORDED') return 'source.sent.RECORDED';
  if (task === 'message' && source === 'ON_DEVICE') return 'source.sent.message.ON_DEVICE';
  if (task === 'read' && source === 'ON_DEVICE') return 'source.sent.read.ON_DEVICE';
  return `source.sent.${task}`;
}

/**
 * The label of the real source of an AI output: on a device, in the cloud or a recorded reading (only in the demo). "On
 * a device" does not say which: a saved output is seen on all of the teacher's devices. Tapping it unfolds why that
 * route was used, what was sent according to the task and, in the cloud, the model.
 * Everything is <span> so that it can go in a paragraph or a cell. The button is 44 px tall; the visible pill, less.
 * `alsoOnDevice`: the readings that this label summarizes were also read on a device (only for the cloud label of a reading).
 */
export function SourceBadge({
  source,
  task,
  model,
  alsoOnDevice = false,
}: {
  source: Source;
  task: SourceTask;
  model?: string;
  alsoOnDevice?: boolean;
}): JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const showModel = source === 'IN_CLOUD' && Boolean(model);
  const why = reasonKey(source, task, alsoOnDevice);

  return (
    <span className={`tz-source tz-source--${source.toLowerCase().replace('_', '-')}`}>
      <button
        type="button"
        className="tz-source__label"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className="tz-source__pill">
          <span className="tz-source__dot" aria-hidden="true" />
          {t(`source.${source}`)}
          <span className="tz-source__caret" aria-hidden="true" />
        </span>
      </button>
      {open && (
        <span id={detailsId} className="tz-source__details">
          <span className="tz-source__row">
            <span className="tz-source__term">{t('source.why')}</span>
            <span className="tz-source__text">{t(why)}</span>
          </span>
          <span className="tz-source__row">
            <span className="tz-source__term">{t('source.sent')}</span>
            <span className="tz-source__text">{t(sentKey(source, task))}</span>
          </span>
          {showModel && (
            <span className="tz-source__row">
              <span className="tz-source__term">{t('source.model')}</span>
              <span className="tz-source__text tz-source__model">{model}</span>
            </span>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * One label for each real source of some readings: `summary` is `boxSources` or `slipSources` of `readings`, never the
 * recipe in use (Global Constraints). The cloud one carries the cloud models of those readings. Without machine
 * readings, nothing. When a device also read them, the cloud one says so in its reason.
 */
export function SourceBadges({ readings, summary }: { readings: readonly Reading[]; summary: { sources: ReadingSource[]; models: string[] } }): JSX.Element | null {
  if (summary.sources.length === 0) return null;
  const cloudModels = summary.models.filter((m) => readings.some((r) => r.source === 'IN_CLOUD' && r.model === m)).join(', ');
  const alsoOnDevice = summary.sources.includes('ON_DEVICE');
  return (
    <span className="tz-sources">
      {summary.sources.map((source) => (
        <SourceBadge key={source} source={source} task="read" model={source === 'IN_CLOUD' && cloudModels ? cloudModels : undefined} alsoOnDevice={alsoOnDevice} />
      ))}
    </span>
  );
}

/**
 * The label of some classification suggestions: the source saved in each one (always the cloud) with their models,
 * without repeating. Without suggestions, nothing.
 */
export function SuggestionBadge({ suggestions }: { suggestions: readonly Pick<SuggestionDoc, 'source' | 'model'>[] }): JSX.Element | null {
  if (suggestions.length === 0) return null;
  const models = [...new Set(suggestions.map((s) => s.model))].join(', ');
  return <SourceBadge source={suggestions[0].source} task="classify" model={models} />;
}

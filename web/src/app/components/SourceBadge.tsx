import { useId, useState } from 'react';
import type { JSX } from 'react';
import type { Reading } from '@tiza/shared';
import type { SuggestionDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import type { ReadingSource } from '../../reading/boxStates';

export type SourceTask = 'read' | 'generate' | 'classify' | 'plan' | 'note' | 'template' | 'message';

type Source = 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED';

/** Las tareas que siempre usan un modelo en la nube: el motivo de las lecturas (no hay modelo local, o se eligió la nube) no vale para ellas. */
const CLOUD_ONLY: readonly SourceTask[] = ['generate', 'classify', 'plan', 'template'];

/**
 * Por qué se usó esa ruta, verdadero para la tarea: las que siempre van a la nube tienen el suyo; la nota de un alumno
 * se escribe solo en uno de los dispositivos del docente; el mensaje del curso dice si Gemini Nano estaba disponible.
 * Las lecturas, el motivo de su fuente: una lectura en el dispositivo puede haberla hecho otro equipo del docente (la
 * compu, vista desde el teléfono), así que su motivo vale en cualquier equipo que la muestre.
 */
function reasonKey(source: Source, task: SourceTask): StringKey {
  if (source === 'RECORDED') return 'source.why.RECORDED';
  if (source === 'IN_CLOUD' && CLOUD_ONLY.includes(task)) return `source.why.${task as 'generate' | 'classify' | 'plan' | 'template'}`;
  if (source === 'ON_DEVICE' && task === 'note') return 'source.why.note';
  if (task === 'message') return `source.why.message.${source}`;
  return `source.why.${source}`;
}

/**
 * Qué se envió, según la tarea. Una lectura grabada no envió nada; el mensaje del curso escrito en el dispositivo
 * tampoco: no salió de este equipo, como una nota. Una lectura en el dispositivo no fue a ningún modelo en la nube.
 */
function sentKey(source: Source, task: SourceTask): StringKey {
  if (source === 'RECORDED') return 'source.sent.RECORDED';
  if (task === 'message' && source === 'ON_DEVICE') return 'source.sent.message.ON_DEVICE';
  if (task === 'read' && source === 'ON_DEVICE') return 'source.sent.read.ON_DEVICE';
  return `source.sent.${task}`;
}

/**
 * La etiqueta de la fuente real de una salida de IA: en un dispositivo, en la nube o una lectura grabada (solo en
 * la demo). "En un dispositivo" no dice cuál: una salida guardada se ve en todos los equipos del docente. Al tocarla
 * se despliega por qué se usó esa ruta, qué se envió según la tarea y, en la nube, el modelo.
 * Todo es <span> para que pueda ir dentro de un párrafo o de una celda. El botón mide 44 px de alto; la píldora que
 * se ve, menos.
 */
export function SourceBadge({ source, task, model }: { source: Source; task: SourceTask; model?: string }): JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const showModel = source === 'IN_CLOUD' && Boolean(model);
  const why = reasonKey(source, task);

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
 * Una etiqueta por cada fuente real de unas lecturas: `summary` es `boxSources` o `slipSources` de `readings`, nunca
 * la receta en curso (Global Constraints). La de la nube lleva los modelos de nube de esas lecturas. Sin lecturas de
 * máquina, nada.
 */
export function SourceBadges({ readings, summary }: { readings: readonly Reading[]; summary: { sources: ReadingSource[]; models: string[] } }): JSX.Element | null {
  if (summary.sources.length === 0) return null;
  const cloudModels = summary.models.filter((m) => readings.some((r) => r.source === 'IN_CLOUD' && r.model === m)).join(', ');
  return (
    <span className="tz-sources">
      {summary.sources.map((source) => (
        <SourceBadge key={source} source={source} task="read" model={source === 'IN_CLOUD' && cloudModels ? cloudModels : undefined} />
      ))}
    </span>
  );
}

/**
 * La etiqueta de unas sugerencias de clasificación: la fuente guardada en cada una (siempre la nube) con sus modelos,
 * sin repetir. Sin sugerencias, nada.
 */
export function SuggestionBadge({ suggestions }: { suggestions: readonly Pick<SuggestionDoc, 'source' | 'model'>[] }): JSX.Element | null {
  if (suggestions.length === 0) return null;
  const models = [...new Set(suggestions.map((s) => s.model))].join(', ');
  return <SourceBadge source={suggestions[0].source} task="classify" model={models} />;
}

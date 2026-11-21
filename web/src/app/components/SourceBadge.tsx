import { useId, useState } from 'react';
import type { JSX } from 'react';
import type { Reading } from '@tiza/shared';
import type { SuggestionDoc } from '../../data/schema';
import { useT } from '../../i18n/i18n';
import type { ReadingSource } from '../../reading/boxStates';

export type SourceTask = 'read' | 'generate' | 'classify' | 'plan' | 'note' | 'template' | 'message';

/**
 * La etiqueta de la fuente real de una salida de IA: en este dispositivo, en la nube o una lectura grabada (solo en
 * la demo). Al tocarla se despliega por qué se usó esa ruta, qué se envió según la tarea y, en la nube, el modelo.
 * Todo es <span> para que pueda ir dentro de un párrafo o de una celda. El botón mide 44 px de alto; la píldora que
 * se ve, menos.
 */
export function SourceBadge({ source, task, model }: { source: 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED'; task: SourceTask; model?: string }): JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const showModel = source === 'IN_CLOUD' && Boolean(model);
  // Escribir un ticket y clasificar respuestas van siempre a la nube: el motivo de las lecturas (no hay modelo local, o
  // se eligió la nube) no vale para ellas.
  const why = source === 'IN_CLOUD' && (task === 'generate' || task === 'classify') ? (`source.why.${task}` as const) : (`source.why.${source}` as const);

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
            <span className="tz-source__text">{t(source === 'RECORDED' ? 'source.sent.RECORDED' : `source.sent.${task}`)}</span>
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

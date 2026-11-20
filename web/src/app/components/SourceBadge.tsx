import { useId, useState } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';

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
  // Escribir un ticket va siempre a la nube: el motivo de las lecturas (no hay modelo local, o se eligió la nube) no vale.
  const why = source === 'IN_CLOUD' && task === 'generate' ? 'source.why.generate' : (`source.why.${source}` as const);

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

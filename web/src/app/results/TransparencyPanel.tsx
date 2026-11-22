import { useId } from 'react';
import type { JSX } from 'react';
import { useT } from '../../i18n/i18n';
import type { StringKey } from '../../i18n/strings';
import type { TransparencyCounts } from './transparency';

function Counts({ rows, labelledBy }: { rows: [StringKey, number][]; labelledBy: string }) {
  const t = useT();
  return (
    <dl className="tz-transparency__counts" aria-labelledby={labelledBy}>
      {rows.map(([label, n]) => (
        <div key={label} className="tz-transparency__row">
          <dt>{t(label)}</dt>
          <dd>{n}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * El panel de transparencia, plegado al abrir la página (spec §9): cómo se resolvieron los casilleros y cuántas
 * llamadas de lectura fueron a cada ruta (las de las tareas de texto no cuentan), con las mismas etiquetas de fuente que el resto de la app. Las lecturas
 * grabadas aparecen solo en la demo o si las hay. Solo conteos: ningún porcentaje de acierto.
 */
export function TransparencyPanel({ counts, demo }: { counts: TransparencyCounts; demo: boolean }): JSX.Element {
  const t = useT();
  const id = useId();
  const { calls } = counts;
  return (
    <details className="tz-section tz-transparency">
      <summary className="tz-transparency__summary">{t('results.transparency.title')}</summary>
      <div className="tz-transparency__body">
        <h3 className="tz-label" id={`${id}-boxes`}>
          {t('results.transparency.boxes')}
        </h3>
        <Counts
          labelledBy={`${id}-boxes`}
          rows={[
            ['results.transparency.consensus', counts.consensus],
            ['results.transparency.arbitrated', counts.arbitrated],
            ['results.transparency.reviewed', counts.reviewed],
            ['results.transparency.toReview', counts.toReview],
            ['results.row.waiting', counts.pending],
          ]}
        />
        <h3 className="tz-label" id={`${id}-calls`}>
          {t('results.transparency.calls')}
        </h3>
        <Counts
          labelledBy={`${id}-calls`}
          rows={[
            ['source.ON_DEVICE', calls.ON_DEVICE],
            ['source.IN_CLOUD', calls.IN_CLOUD],
            ...(demo || calls.RECORDED > 0 ? [['source.RECORDED', calls.RECORDED] as [StringKey, number]] : []),
            ['results.transparency.failed', calls.failed],
          ]}
        />
      </div>
    </details>
  );
}

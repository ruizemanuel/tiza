import type { AttemptLog, BoxState } from '@tiza/shared';
import type { ReadingBatchDoc } from '../../data/schema';

/*
 * El panel de transparencia de un ticket (spec §9): cómo se resolvió cada casillero y cuántas llamadas de lectura fueron
 * a cada ruta. Solo cuenta: no afirma nada que no se haya medido. Una llamada que no salió (sin conexión, o frenada por
 * el tope de la demo) no queda en el registro de intentos, así que no cuenta como fallida.
 */

export interface TransparencyCounts {
  consensus: number; // accepted y blank: dos lecturas coincidieron
  arbitrated: number;
  reviewed: number; // los resolvió el docente
  pending: number;
  toReview: number; // disputed y needs_review
  calls: { ON_DEVICE: number; IN_CLOUD: number; RECORDED: number; failed: number };
}

const CALL_SOURCES = ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'] as const;
type CallSource = (typeof CALL_SOURCES)[number];

function isCallSource(source: string | undefined): source is CallSource {
  return (CALL_SOURCES as readonly (string | undefined)[]).includes(source);
}

/**
 * Los conteos del panel. `states`, los casilleros de las tiras vigentes. Cada lote de `batches` es una llamada que
 * respondió, contada por la fuente de sus lecturas (el motor guarda un lote por llamada, todas de la misma fuente);
 * los lotes del docente no son llamadas: sus casilleros cuentan en `reviewed`. `failed` suma las fallas de los
 * registros de intentos (`logs`), locales y de la nube.
 */
export function transparencyCounts(states: BoxState[], batches: ReadingBatchDoc[], logs: AttemptLog[]): TransparencyCounts {
  const count = (...statuses: BoxState['status'][]) => states.filter((s) => statuses.includes(s.status)).length;
  const calls = { ON_DEVICE: 0, IN_CLOUD: 0, RECORDED: 0, failed: 0 };
  for (const batch of batches) {
    const source = batch.readings[0]?.source;
    if (isCallSource(source)) calls[source]++;
  }
  for (const log of logs) for (const attempts of Object.values(log)) calls.failed += attempts.failures;
  return {
    consensus: count('accepted', 'blank'),
    arbitrated: count('arbitrated'),
    reviewed: count('reviewed'),
    pending: count('pending'),
    toReview: count('disputed', 'needs_review'),
    calls,
  };
}

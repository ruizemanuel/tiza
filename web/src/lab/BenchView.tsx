import { useCallback } from 'react';
import type { RecipeId } from '../ai/readSlip';
import { DEFAULT_PAUSE_S, MODEL_CHOICES, canonical, percent, type BenchRunRecord, type RunSettingsValue } from './benchRecord';

/** La imagen tal como va al modelo. La URL del blob vive lo que vive el elemento. */
export function BlobImage({ blob, alt, maxHeight }: { blob: Blob; alt: string; maxHeight?: number }) {
  const attach = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img) return;
      const url = URL.createObjectURL(blob);
      img.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [blob],
  );
  return <img ref={attach} alt={alt} title={alt} style={{ maxWidth: '100%', maxHeight, border: '1px solid #999' }} />;
}

/** Receta, desempate, modelos de nube, pausa y equipo. Al cambiar de receta, la pausa vuelve a la de esa receta. */
export function RunSettings({ value, onChange }: { value: RunSettingsValue; onChange: (next: RunSettingsValue) => void }) {
  return (
    <>
      <p>
        <label>
          Receta{' '}
          <select
            value={value.recipe}
            onChange={(e) => {
              const recipe = e.target.value as RecipeId;
              onChange({ ...value, recipe, pauseS: DEFAULT_PAUSE_S[recipe] });
            }}
          >
            <option value="local">local (Nano por casillero + Nano con la vista)</option>
            <option value="cloud">cloud (lector A con la vista + lector B con la vista invertida)</option>
          </select>
        </label>{' '}
        <label>
          <input type="checkbox" checked={value.arbiter} onChange={(e) => onChange({ ...value, arbiter: e.target.checked })} /> desempatar
        </label>
      </p>
      <p>
        Modelos de nube:{' '}
        {(['readerA', 'readerB', 'arbiter'] as const).map((role) => (
          <label key={role} style={{ marginRight: '1rem' }}>
            {role === 'readerA' ? 'lector A' : role === 'readerB' ? 'lector B' : 'árbitro'}{' '}
            <select
              value={value.models[role]}
              onChange={(e) => onChange({ ...value, models: { ...value.models, [role]: e.target.value } })}
            >
              {MODEL_CHOICES.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        ))}
      </p>
      <p>
        <label>
          Pausa entre tiras (s){' '}
          <input
            type="number"
            min={0}
            step={1}
            value={value.pauseS}
            onChange={(e) => onChange({ ...value, pauseS: Math.max(0, Number(e.target.value) || 0) })}
            style={{ width: '5rem' }}
          />
        </label>{' '}
        <label>
          Equipo <input type="text" value={value.device} onChange={(e) => onChange({ ...value, device: e.target.value })} placeholder="pc" />
        </label>
      </p>
    </>
  );
}

export function RunSummary({ record }: { record: BenchRunRecord }) {
  const s = record.summary;
  return (
    <section>
      <h2>Resumen</h2>
      <p>
        Receta <code>{record.recipe}</code> · desempate {record.arbiter ? 'sí' : 'no'} · modelos A{' '}
        <code>{record.models.readerA}</code>, B <code>{record.models.readerB}</code>, árbitro{' '}
        <code>{record.models.arbiter}</code> · equipo «{record.device}» · inicio {record.startedAt}
        {record.finishedAt && <> · fin {record.finishedAt}</>} · pausa {record.pauseS} s · {record.calls} llamadas ·
        fracciones equivalentes {record.equivalence.acceptEquivalentFractions ? 'aceptadas' : 'no aceptadas'}
      </p>
      {record.error && <p role="alert">La corrida se cortó: {record.error}</p>}
      <ul>
        <li>Casilleros: {s.n}</li>
        <li>Aceptados sin docente (accepted + blank + arbitrated): {s.autoAccepted} ({percent(s.autoAccepted, s.n)})</li>
        <li>Por estado: {Object.entries(s.byStatus).map(([k, v]) => `${k} ${v}`).join(' · ')}</li>
        <li>
          <strong>Errores silenciosos: {s.silentErrors.length}</strong>
          {s.silentErrors.map((e) => ` · ${e.sheet} ${e.boxId}: esperado «${e.expected}», aceptado ${e.got === null ? '(en blanco)' : `«${e.got}»`}`).join('')}
        </li>
        <li>Casilleros con las dos lecturas primarias iguales e incorrectas (sharedWrongValues): {s.sharedWrongValues}</li>
        <li>Fallas de lector: {record.failures.length}</li>
      </ul>
      <table>
        <thead><tr><th>Lector|modelo</th><th>Lecturas</th><th>Correctas</th><th>%</th><th>ms promedio</th></tr></thead>
        <tbody>
          {Object.entries(s.perReader).map(([id, r]) => (
            <tr key={id}><td><code>{id}</code></td><td>{r.n}</td><td>{r.correct}</td><td>{percent(r.correct, r.n)}</td><td>{Math.round(r.avgMs)}</td></tr>
          ))}
        </tbody>
      </table>
      {record.failures.length > 0 && (
        <>
          <h3>Fallas</h3>
          <table>
            <thead><tr><th>Hoja</th><th>Tira</th><th>Casillero</th><th>Lector</th><th>Modelo</th><th>Falla</th><th>ms</th><th>Detalle</th></tr></thead>
            <tbody>
              {record.failures.map((f, i) => (
                <tr key={i}>
                  <td>{f.sheet}</td><td>{f.slip}</td><td>{f.boxId ?? f.slipBoxIds.join(' ')}</td>
                  <td><code>{f.readerId}</code></td><td><code>{f.model}</code></td><td>{f.failure}</td><td>{Math.round(f.ms)}</td><td><code>{f.detail}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** Un renglón por casillero; `images` va de `<hoja>/<casillero>` al recorte que se leyó. */
export function RunRows({ record, images }: { record: BenchRunRecord; images: Map<string, Blob> }) {
  const silent = new Set(record.summary.silentErrors.map((e) => `${e.sheet}/${e.boxId}`));
  return (
    <section>
      <h2>Casilleros</h2>
      <table>
        <thead><tr><th>Casillero</th><th>Recorte</th><th>Tipo</th><th>Esperado</th><th>Lecturas</th><th>Estado</th></tr></thead>
        <tbody>
          {record.rows.map((row) => {
            const key = `${row.sheet}/${row.boxId}`;
            const image = images.get(key);
            const { state } = row;
            return (
              <tr key={key} style={{ verticalAlign: 'top', background: silent.has(key) ? '#ffcdd2' : undefined }}>
                <td>{row.sheet} {row.boxId}</td>
                <td>{image && <BlobImage blob={image} alt={key} maxHeight={50} />}</td>
                <td>{row.type}</td>
                <td>«{row.expected}» → {canonical(row.type, row.expected)}</td>
                <td>
                  {row.readings.length === 0 && 'sin lecturas'}
                  {row.readings.map((r, i) => (
                    <div key={i}>
                      <code>{r.readerId}</code> (<code>{r.model}</code>): <code>{JSON.stringify(r.raw)}</code> → {canonical(row.type, r.raw)} · {r.source} ·{' '}
                      {r.ms === undefined ? '–' : Math.round(r.ms)} ms
                    </div>
                  ))}
                </td>
                <td>
                  <strong>{state.status}</strong>
                  {state.value !== null && <> · «{state.value}»</>}
                  {state.blank && ' · en blanco'}
                  {state.reason !== null && <> · motivo <code>{state.reason}</code></>}
                  {state.candidates.length > 0 && <> · candidatos {state.candidates.map((c) => `«${c}»`).join(' ')}</>}
                  {silent.has(key) && <div><strong>error silencioso</strong></div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

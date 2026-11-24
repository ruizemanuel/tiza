import { useCallback } from 'react';
import type { RecipeId } from '../ai/readSlip';
import { DEFAULT_PAUSE_S, MODEL_CHOICES, canonical, percent, type BenchRunRecord, type RunSettingsValue } from './benchRecord';

/** The image as it goes to the model. The blob URL lives as long as the element does. */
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

/** Recipe, tiebreak, cloud models, pause and device. When the recipe changes, the pause goes back to that recipe's default. */
export function RunSettings({ value, onChange }: { value: RunSettingsValue; onChange: (next: RunSettingsValue) => void }) {
  return (
    <>
      <p>
        <label>
          Recipe{' '}
          <select
            value={value.recipe}
            onChange={(e) => {
              const recipe = e.target.value as RecipeId;
              onChange({ ...value, recipe, pauseS: DEFAULT_PAUSE_S[recipe] });
            }}
          >
            <option value="local">local (Nano per box + Nano with the view)</option>
            <option value="cloud">cloud (reader A with the view + reader B with the reversed view)</option>
          </select>
        </label>{' '}
        <label>
          <input type="checkbox" checked={value.arbiter} onChange={(e) => onChange({ ...value, arbiter: e.target.checked })} /> tiebreak
        </label>
      </p>
      <p>
        Cloud models:{' '}
        {(['readerA', 'readerB', 'arbiter'] as const).map((role) => (
          <label key={role} style={{ marginRight: '1rem' }}>
            {role === 'readerA' ? 'reader A' : role === 'readerB' ? 'reader B' : 'arbiter'}{' '}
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
          Pause between slips (s){' '}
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
          Device <input type="text" value={value.device} onChange={(e) => onChange({ ...value, device: e.target.value })} placeholder="pc" />
        </label>
      </p>
    </>
  );
}

export function RunSummary({ record }: { record: BenchRunRecord }) {
  const s = record.summary;
  return (
    <section>
      <h2>Summary</h2>
      <p>
        Recipe <code>{record.recipe}</code> · tiebreak {record.arbiter ? 'yes' : 'no'} · models A{' '}
        <code>{record.models.readerA}</code>, B <code>{record.models.readerB}</code>, arbiter{' '}
        <code>{record.models.arbiter}</code> · device "{record.device}" · started {record.startedAt}
        {record.finishedAt && <> · finished {record.finishedAt}</>} · pause {record.pauseS} s · {record.calls} calls ·
        equivalent fractions {record.equivalence.acceptEquivalentFractions ? 'accepted' : 'not accepted'}
      </p>
      {record.error && <p role="alert">The run stopped: {record.error}</p>}
      <ul>
        <li>Boxes: {s.n}</li>
        <li>Accepted without the teacher (accepted + blank + arbitrated): {s.autoAccepted} ({percent(s.autoAccepted, s.n)})</li>
        <li>By status: {Object.entries(s.byStatus).map(([k, v]) => `${k} ${v}`).join(' · ')}</li>
        <li>
          <strong>Silent errors: {s.silentErrors.length}</strong>
          {s.silentErrors.map((e) => ` · ${e.sheet} ${e.boxId}: expected "${e.expected}", accepted ${e.got === null ? '(blank)' : `"${e.got}"`}`).join('')}
        </li>
        <li>Boxes whose two primary readings are equal and wrong (sharedWrongValues): {s.sharedWrongValues}</li>
        <li>Reader failures: {record.failures.length}</li>
      </ul>
      <table>
        <thead><tr><th>Reader|model</th><th>Readings</th><th>Correct</th><th>%</th><th>Average ms</th></tr></thead>
        <tbody>
          {Object.entries(s.perReader).map(([id, r]) => (
            <tr key={id}><td><code>{id}</code></td><td>{r.n}</td><td>{r.correct}</td><td>{percent(r.correct, r.n)}</td><td>{Math.round(r.avgMs)}</td></tr>
          ))}
        </tbody>
      </table>
      {record.failures.length > 0 && (
        <>
          <h3>Failures</h3>
          <table>
            <thead><tr><th>Sheet</th><th>Slip</th><th>Box</th><th>Reader</th><th>Model</th><th>Failure</th><th>ms</th><th>Detail</th></tr></thead>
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

/** One row per box; `images` maps `<sheet>/<box>` to the crop that was read. */
export function RunRows({ record, images }: { record: BenchRunRecord; images: Map<string, Blob> }) {
  const silent = new Set(record.summary.silentErrors.map((e) => `${e.sheet}/${e.boxId}`));
  return (
    <section>
      <h2>Boxes</h2>
      <table>
        <thead><tr><th>Box</th><th>Crop</th><th>Type</th><th>Expected</th><th>Readings</th><th>Status</th></tr></thead>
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
                <td>"{row.expected}" → {canonical(row.type, row.expected)}</td>
                <td>
                  {row.readings.length === 0 && 'no readings'}
                  {row.readings.map((r, i) => (
                    <div key={i}>
                      <code>{r.readerId}</code> (<code>{r.model}</code>): <code>{JSON.stringify(r.raw)}</code> → {canonical(row.type, r.raw)} · {r.source} ·{' '}
                      {r.ms === undefined ? '–' : Math.round(r.ms)} ms
                    </div>
                  ))}
                </td>
                <td>
                  <strong>{state.status}</strong>
                  {state.value !== null && <> · "{state.value}"</>}
                  {state.blank && ' · blank'}
                  {state.reason !== null && <> · reason <code>{state.reason}</code></>}
                  {state.candidates.length > 0 && <> · candidates {state.candidates.map((c) => `"${c}"`).join(' ')}</>}
                  {silent.has(key) && <div><strong>silent error</strong></div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

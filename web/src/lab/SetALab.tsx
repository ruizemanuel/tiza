import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeAnswer,
  summarizeRun,
  type AnswerType,
  type EquivalenceOptions,
  type EvalRow,
  type EvalSummary,
} from '@tiza/shared';
import expectedJson from '../../../eval/sets/A/expected.json';
import type { ModelClient } from '../ai/modelClient';
import type { CloudModels, RecipeId } from '../ai/readSlip';
import { CLOUD_MODELS } from '../ai/runTask';
import { composeMontage } from '../imaging/montage';
import { fileToPixelBuffer, toJpegBlob } from '../imaging/pixelBuffer';
import { balancedGroups, runBench, type BenchFailure, type BenchProgress, type BenchSlip } from './runBench';

const LANGUAGE = 'es';
const SLIP_SIZE = 5;
/** Se mide la transcripción: una fracción equivalente a la esperada no cuenta como acierto. */
const EQUIVALENCE: EquivalenceOptions = { acceptEquivalentFractions: false };
const MODEL_CHOICES = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
const DEFAULT_PAUSE_S: Record<RecipeId, number> = { local: 0, cloud: 13 };
const ANSWER_TYPES: AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];
const CROP_NAME = /(sheet\d+)_(B\d+)\.png$/;
/** Índice de `eval/private/`. Solo lo sirve el servidor de desarrollo (web/vite.config.ts). */
const PRIVATE_INDEX = '/__private/';

// La hoja pública entra al build; la privada nunca: la sirve solo el servidor de desarrollo.
const PUBLIC_CROPS = import.meta.glob<string>('../../../eval/sets/A/crops/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

interface ExpectedBox { id: string; expected: string; type: AnswerType }
interface SheetSource { sheet: string; access: 'pública' | 'privada'; crops: Map<string, string> }
type Sheet = SheetSource & (
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; slips: BenchSlip[] }
);

interface RunRecord {
  set: 'A';
  recipe: RecipeId;
  arbiter: boolean;
  models: CloudModels;
  equivalence: EquivalenceOptions;
  device: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null; // el mensaje si la corrida se cortó por una excepción
  pauseS: number;
  calls: number;
  rows: EvalRow[];
  summary: EvalSummary;
  failures: BenchFailure[];
}

/** Los casilleros en alcance, en orden de identificador, y los problemas de `expected.json` si los hay. */
function readExpected(): { inScope: ExpectedBox[]; outOfScope: string[]; problems: string[] } {
  const inScope: ExpectedBox[] = [];
  const outOfScope: string[] = [];
  const problems: string[] = [];
  for (const b of expectedJson.boxes) {
    if (!b.inScope) outOfScope.push(b.id);
    else if (!ANSWER_TYPES.includes(b.type as AnswerType)) problems.push(`${b.id}: el tipo ${b.type} no es del lector`);
    else if (normalizeAnswer(b.type as AnswerType, b.expected).kind === 'invalid') problems.push(`${b.id}: «${b.expected}» no normaliza`);
    else inScope.push({ id: b.id, expected: b.expected, type: b.type as AnswerType });
  }
  inScope.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { inScope, outOfScope, problems };
}
const SET_A = readExpected();

function addCrop(sources: Map<string, SheetSource>, access: SheetSource['access'], path: string, url: string): void {
  const m = CROP_NAME.exec(path);
  if (!m) return;
  const [, sheet, boxId] = m;
  let source = sources.get(sheet);
  if (!source) {
    source = { sheet, access, crops: new Map() };
    sources.set(sheet, source);
  }
  source.crops.set(boxId, url);
}

/** Hojas disponibles: la pública siempre; la privada si el servidor de desarrollo da su índice en JSON. */
async function findSheets(): Promise<SheetSource[]> {
  const sources = new Map<string, SheetSource>();
  for (const [path, url] of Object.entries(PUBLIC_CROPS)) addCrop(sources, 'pública', path, url);
  try {
    const index: unknown = await (await fetch(PRIVATE_INDEX)).json();
    if (Array.isArray(index)) {
      for (const path of index) {
        if (typeof path === 'string' && path.startsWith('A/crops/')) addCrop(sources, 'privada', path, PRIVATE_INDEX + path);
      }
    }
  } catch {
    // No es JSON: sitio publicado, o no existe eval/private. Solo la hoja pública.
  }
  return [...sources.values()].sort((a, b) => (a.sheet < b.sheet ? -1 : 1));
}

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.blob();
}

/**
 * Tiras virtuales equilibradas de hasta SLIP_SIZE casilleros en alcance, en orden de identificador. Cada recorte pasa a
 * PixelBuffer; las vistas salen de composeMontage, y vistas y casilleros se codifican con toJpegBlob.
 */
async function buildSlips(source: SheetSource): Promise<BenchSlip[]> {
  const missing = SET_A.inScope.filter((b) => !source.crops.has(b.id)).map((b) => b.id);
  if (missing.length > 0) throw new Error(`faltan recortes: ${missing.join(', ')}`);
  const slips: BenchSlip[] = [];
  for (const boxes of balancedGroups(SET_A.inScope, SLIP_SIZE)) {
    const buffers = await Promise.all(boxes.map(async (b) => fileToPixelBuffer(await fetchBlob(source.crops.get(b.id)!))));
    const order = boxes.map((_, k) => k);
    const [images, boxesView, boxesViewReversed] = await Promise.all([
      Promise.all(buffers.map((buf) => toJpegBlob(buf))),
      toJpegBlob(composeMontage(buffers, order)),
      toJpegBlob(composeMontage(buffers, [...order].reverse())),
    ]);
    slips.push({
      sheet: source.sheet,
      index: slips.length + 1,
      boxes,
      toRead: {
        boxes: boxes.map((b, k) => ({ n: k + 1, type: b.type, image: images[k] })),
        boxesView,
        boxesViewReversed,
        language: LANGUAGE,
      },
    });
  }
  return slips;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** `A-<receta>[-arbiter]-<fecha local>-<equipo>.json`. */
function fileName(r: RunRecord): string {
  const d = new Date(r.startedAt);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const device = r.device.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'sin-equipo';
  return `A-${r.recipe}${r.arbiter ? '-arbiter' : ''}-${date}-${device}.json`;
}

function downloadJson(r: RunRecord): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName(r);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function canonical(type: AnswerType, raw: string): string {
  const n = normalizeAnswer(type, raw);
  return n.kind === 'value' ? n.canonical : n.kind === 'blank' ? '(en blanco)' : '(inválido)';
}

function percent(part: number, whole: number): string {
  return whole === 0 ? '–' : `${((100 * part) / whole).toFixed(1)}%`;
}

/** La imagen tal como va al modelo. La URL del blob vive lo que vive el elemento. */
function BlobImage({ blob, alt, maxHeight }: { blob: Blob; alt: string; maxHeight?: number }) {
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

function SheetSlips({ sheet }: { sheet: Sheet }) {
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{sheet.sheet} ({sheet.access}) · {sheet.crops.size} recortes</h3>
      {sheet.state === 'loading' && <p>Armando las tiras…</p>}
      {sheet.state === 'error' && <p role="alert">Error: {sheet.message}</p>}
      {sheet.state === 'ready' && sheet.slips.map((slip) => (
        <figure key={slip.index} style={{ margin: '0 0 1rem' }}>
          <figcaption>
            Tira {slip.index}: {slip.boxes.map((b) => `${b.id} (${b.type})`).join(' · ')}
          </figcaption>
          <div><BlobImage blob={slip.toRead.boxesView} alt={`${sheet.sheet} tira ${slip.index}, vista`} maxHeight={120} /></div>
          <div><BlobImage blob={slip.toRead.boxesViewReversed} alt={`${sheet.sheet} tira ${slip.index}, vista invertida`} maxHeight={120} /></div>
        </figure>
      ))}
    </section>
  );
}

function Summary({ record }: { record: RunRecord }) {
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
        <thead><tr><th>Lector</th><th>Lecturas</th><th>Correctas</th><th>%</th><th>ms promedio</th></tr></thead>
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
            <thead><tr><th>Hoja</th><th>Tira</th><th>Casillero</th><th>Lector</th><th>Falla</th><th>ms</th><th>Detalle</th></tr></thead>
            <tbody>
              {record.failures.map((f, i) => (
                <tr key={i}>
                  <td>{f.sheet}</td><td>{f.slip}</td><td>{f.boxId ?? f.slipBoxIds.join(' ')}</td>
                  <td><code>{f.readerId}</code></td><td>{f.failure}</td><td>{Math.round(f.ms)}</td><td><code>{f.detail}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function Rows({ record, images }: { record: RunRecord; images: Map<string, Blob> }) {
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
                      <code>{r.readerId}</code>: <code>{JSON.stringify(r.raw)}</code> → {canonical(row.type, r.raw)} · {r.source} ·{' '}
                      {r.ms === undefined ? '–' : Math.round(r.ms)} ms
                    </div>
                  ))}
                </td>
                <td>
                  <strong>{state.status}</strong>
                  {state.value !== null && <> · «{state.value}»</>}
                  {state.blank && ' · en blanco'}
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

type Prep =
  | { state: 'idle' }
  | { state: 'running'; fraction: number }
  | { state: 'done'; ms: number }
  | { state: 'error'; message: string };

/** Banco del conjunto A: arma tiras virtuales con los recortes, corre una receta y resume la corrida. */
export function SetALab() {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [recipe, setRecipe] = useState<RecipeId>('local');
  const [arbiter, setArbiter] = useState(false);
  const [models, setModels] = useState<CloudModels>({ ...CLOUD_MODELS });
  const [pauseS, setPauseS] = useState(DEFAULT_PAUSE_S.local);
  const [device, setDevice] = useState('');
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [record, setRecord] = useState<RunRecord | null>(null);
  // Un solo cliente para la página: "Preparar modelo local" y las corridas comparten su caché de modelos
  // locales y su cola de llamadas. Firebase se carga recién al usarlo.
  const clientRef = useRef<ModelClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const sources = await findSheets();
      if (cancelled) return;
      setSheets(sources.map((s) => ({ ...s, state: 'loading' })));
      for (const source of sources) {
        let sheet: Sheet;
        try {
          sheet = { ...source, state: 'ready', slips: await buildSlips(source) };
        } catch (e) {
          sheet = { ...source, state: 'error', message: describe(e) };
        }
        if (cancelled) return;
        setSheets((xs) => xs.map((x) => (x.sheet === sheet.sheet ? sheet : x)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function getClient(): Promise<ModelClient> {
    if (!clientRef.current) {
      const { createFirebaseModelClient } = await import('../ai/firebaseModelClient');
      clientRef.current ??= createFirebaseModelClient();
    }
    return clientRef.current;
  }

  const isSelected = (sheet: string) => selected[sheet] ?? true;
  const toRun = sheets.filter((s) => isSelected(s.sheet));
  // Se corre solo si todas las hojas elegidas tienen sus tiras armadas: nunca se saltea una en silencio.
  const canRun = toRun.length > 0 && toRun.every((s) => s.state === 'ready');
  const slipsToRun = toRun.flatMap((s) => (s.state === 'ready' ? s.slips : []));
  const images = new Map<string, Blob>();
  for (const s of sheets) {
    if (s.state !== 'ready') continue;
    for (const slip of s.slips) slip.boxes.forEach((b, k) => images.set(`${s.sheet}/${b.id}`, slip.toRead.boxes[k].image));
  }

  async function onPrepare() {
    setPrep({ state: 'running', fraction: 0 });
    try {
      const client = await getClient();
      const t0 = performance.now();
      await client.initDeviceModel((fraction) => setPrep({ state: 'running', fraction }));
      setPrep({ state: 'done', ms: performance.now() - t0 });
    } catch (e) {
      setPrep({ state: 'error', message: describe(e) });
    }
  }

  async function onRun() {
    const base = {
      set: 'A' as const,
      recipe,
      arbiter,
      models: { ...models },
      equivalence: EQUIVALENCE,
      device: device.trim(),
      startedAt: new Date().toISOString(),
    };
    // Lo último que terminó: si la corrida se corta, el JSON guarda las tiras completas y el error.
    let latest: BenchProgress = { rows: [], failures: [], calls: 0 };
    const publish = (finishedAt: string | null, error: string | null) =>
      setRecord({
        ...base,
        finishedAt,
        error,
        pauseS,
        calls: latest.calls,
        rows: latest.rows,
        summary: summarizeRun(latest.rows, EQUIVALENCE),
        failures: latest.failures,
      });

    setRunning(true);
    publish(null, null);
    try {
      const client = await getClient();
      latest = await runBench(client, slipsToRun, {
        recipe,
        arbiter,
        models: base.models,
        pauseS,
        onProgress: setProgress,
        onSlipDone: (partial) => {
          latest = partial;
          publish(null, null);
        },
      });
      publish(new Date().toISOString(), null);
    } catch (e) {
      publish(new Date().toISOString(), describe(e));
    } finally {
      setRunning(false);
      setProgress('');
    }
  }

  const busy = running || prep.state === 'running';

  return (
    <main>
      <h1>Conjunto A</h1>
      <p>
        {SET_A.inScope.length} casilleros en alcance por hoja, en tiras virtuales equilibradas de hasta {SLIP_SIZE}, en orden de
        identificador. Fuera de alcance: {SET_A.outOfScope.join(', ')}. Idioma <code>{LANGUAGE}</code>.
      </p>
      {SET_A.problems.length > 0 && <p role="alert">expected.json: {SET_A.problems.join(' · ')}</p>}

      <fieldset disabled={running}>
        <legend>Corrida</legend>
        <p>
          Hojas:{' '}
          {sheets.length === 0 && 'buscando…'}
          {sheets.map((s) => (
            <label key={s.sheet} style={{ marginRight: '1rem' }}>
              <input
                type="checkbox"
                checked={isSelected(s.sheet)}
                onChange={(e) => setSelected((x) => ({ ...x, [s.sheet]: e.target.checked }))}
              />{' '}
              {s.sheet} ({s.access}){s.state === 'ready' ? ` · ${s.slips.length} tiras` : s.state === 'loading' ? ' · armando…' : ' · error'}
            </label>
          ))}
        </p>
        <p>
          <label>
            Receta{' '}
            <select
              value={recipe}
              onChange={(e) => {
                const next = e.target.value as RecipeId;
                setRecipe(next);
                setPauseS(DEFAULT_PAUSE_S[next]);
              }}
            >
              <option value="local">local (Nano por casillero + Nano con la vista)</option>
              <option value="cloud">cloud (lector A con la vista + lector B con la vista invertida)</option>
            </select>
          </label>{' '}
          <label>
            <input type="checkbox" checked={arbiter} onChange={(e) => setArbiter(e.target.checked)} /> desempatar
          </label>
        </p>
        <p>
          Modelos de nube:{' '}
          {(['readerA', 'readerB', 'arbiter'] as const).map((role) => (
            <label key={role} style={{ marginRight: '1rem' }}>
              {role === 'readerA' ? 'lector A' : role === 'readerB' ? 'lector B' : 'árbitro'}{' '}
              <select value={models[role]} onChange={(e) => setModels((m) => ({ ...m, [role]: e.target.value }))}>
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
              value={pauseS}
              onChange={(e) => setPauseS(Math.max(0, Number(e.target.value) || 0))}
              style={{ width: '5rem' }}
            />
          </label>{' '}
          <label>
            Equipo <input type="text" value={device} onChange={(e) => setDevice(e.target.value)} placeholder="pc" />
          </label>
        </p>
      </fieldset>

      <p>
        <button type="button" onClick={() => void onPrepare()} disabled={busy}>Preparar modelo local</button>{' '}
        {prep.state === 'running' && `Preparando… ${Math.round(prep.fraction * 100)}%`}
        {prep.state === 'done' && `Modelo local listo (${Math.round(prep.ms)} ms).`}
        {prep.state === 'error' && <span role="alert">Error: {prep.message}</span>}
      </p>
      <p>
        <button
          type="button"
          onClick={() => void onRun()}
          disabled={busy || !canRun || SET_A.problems.length > 0}
        >
          Correr
        </button>{' '}
        <button type="button" onClick={() => record && downloadJson(record)} disabled={running || !record}>
          Descargar JSON
        </button>{' '}
        {progress}
      </p>

      {record && <Summary record={record} />}
      {record && <Rows record={record} images={images} />}

      <h2>Tiras virtuales</h2>
      {sheets.map((s) => <SheetSlips key={s.sheet} sheet={s} />)}
    </main>
  );
}

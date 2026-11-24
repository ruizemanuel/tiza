import { useRef, useState, type CSSProperties } from 'react';
import { LAYOUT_T1, summarizeRun } from '@tiza/shared';
import loteUrl from '../../../eval/results/DB-crops-web-lote-2026-11-21.json?url';
import parityUrl from '../../../eval/results/DB-crops-ios-parity-2026-11-22.json?url';
import setBProtocol from '../../../eval/sets/B/protocol.json';
import r2Expected from '../../../eval/sets/R2/expected.json';
import type { ModelClient } from '../ai/modelClient';
import { CLOUD_MODELS } from '../ai/runTask';
import type { BoxEdgeOffsets, CropIntrusion } from '../imaging/boxEdges';
import type { Refinement } from '../imaging/refine';
import { BlobImage, RunRows, RunSettings, RunSummary } from './BenchView';
import {
  DEFAULT_PAUSE_S,
  LAB_EQUIVALENCE,
  describe,
  downloadJson,
  downloadText,
  localDate,
  localStamp,
  runFileName,
  type RunSettingsValue,
} from './benchRecord';
import { loadProgress, progressKey, runSaved, type SavedRunRecord } from './benchSession';
import { processPhoto, type BatchItem } from './processPhoto';
import { expectedFromProtocol } from './setB';
import { setBMarkdown, setBReport, type SetBRunRecord } from './setBReport';
import {
  READER_IMAGES,
  RECTIFY_REASONS,
  REFINE_REASONS,
  R2_MAX_EDGE_OFFSET_MM,
  batchFile,
  expectedProblems,
  failureText,
  planRun,
  toBenchSlip,
  type BatchPhoto,
  type ExpectedFile,
  type Rectification,
  type RefinedRecord,
  type SlipImages,
  type VersionRecord,
} from './photoBatch';

// Los mismos valores que /lab/print: de 3 a maxBoxes casilleros.
const MIN_BOXES = 3;
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - MIN_BOXES + 1 }, (_, i) => MIN_BOXES + i);
/** Contra qué se lee: R2, o el conjunto B con su protocolo como archivo de lo esperado. */
type SetId = 'R2' | 'B';
const SET_B_EXPECTED = expectedFromProtocol(setBProtocol);
const EXPECTED: Record<SetId, { file: ExpectedFile; source: string }> = {
  R2: { file: r2Expected, source: 'eval/sets/R2/expected.json' },
  B: { file: SET_B_EXPECTED, source: 'eval/sets/B/protocol.json' },
};
const PROBLEMS: Record<SetId, string[]> = { R2: expectedProblems(r2Expected), B: expectedProblems(SET_B_EXPECTED) };
// El lote y la paridad con iOS del informe del conjunto B (los mismos archivos que las importaciones de arriba).
const LOTE_FILE = 'DB-crops-web-lote-2026-11-21.json';
const PARITY_FILE = 'DB-crops-ios-parity-2026-11-22.json';
const SAVE_FAILED_TEXT = 'No se pudo guardar el avance: bajá lo hecho';
const STOPPED_TEXT = 'Gemini Nano dejó de responder: recargá la pestaña y continuá la corrida guardada';
const EDGES = ['left', 'right', 'top', 'bottom'] as const;
const SIDE_NAMES: Record<keyof CropIntrusion, string> = { left: 'izq.', right: 'der.', top: 'sup.', bottom: 'inf.' };
const RED: CSSProperties = { color: '#c62828', fontWeight: 'bold' };

interface RunRecord extends SavedRunRecord {
  set: SetId;
  boxCount: number;
  images: typeof READER_IMAGES;
  rectification: Rectification; // la versión de los recortes y la vista que se leyeron
  cropFlags: Record<string, boolean[]>; // por foto, las marcas de revisión con que se resolvió cada casillero
  photos: string[];
  readWithQrHomography: string[]; // fotos cuyos recortes salieron de la homografía de los QR: todas con raw; con refined, las que no se refinaron
  skipped: { photo: string; reason: string }[];
}

type Prep =
  | { state: 'idle' }
  | { state: 'running'; fraction: number }
  | { state: 'done'; ms: number }
  | { state: 'error'; message: string };

// La hora y los cronómetros viven fuera del componente: solo los usan los manejadores de eventos.
function nowIso(): string {
  return new Date().toISOString();
}

async function timedMs(work: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await work();
  return performance.now() - t0;
}

function downloadBatch(records: BatchPhoto[], boxCount: number): void {
  const now = new Date();
  downloadJson(`lote-${localStamp(now)}.json`, batchFile(records, boxCount, now.toISOString()));
}

/** Por qué un registro no se puede continuar con lo que la página tiene elegido, o null si se puede. */
function resumeProblem(saved: unknown, set: SetId, version: Rectification, boxCount: number): string | null {
  const r = saved as Partial<RunRecord> | null;
  const isRun = typeof r === 'object' && r !== null && (r.recipe === 'local' || r.recipe === 'cloud') &&
    [r.rows, r.failures, r.photos, r.readWithQrHomography].every(Array.isArray) && typeof r.calls === 'number' &&
    typeof r.cropFlags === 'object' && r.cropFlags !== null;
  if (!isRun) return 'no es el JSON de una corrida del modo lote';
  if (r.set !== set) return `es del conjunto ${r.set} y la página lee contra ${set}`;
  if (r.rectification !== version) return `se leyó con ${r.rectification} y la página lee con ${version}`;
  if (r.boxCount !== boxCount) return `es de tiras de ${r.boxCount} casilleros y la página tiene ${boxCount}`;
  return null;
}

function union(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/** Con `digits` decimales; sin el «-0,00» de un valor que redondea a cero. */
function mm(v: number | null, digits = 2): string {
  if (v === null) return '–';
  const text = v.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}

/** En rojo lo que no cumple R2: más de R2_MAX_EDGE_OFFSET_MM, o sin medir. */
function edgeStyle(v: number | null): CSSProperties | undefined {
  return v === null || Math.abs(v) > R2_MAX_EDGE_OFFSET_MM ? RED : undefined;
}

/** En rojo un recorte con borde impreso adentro, o sin el control. */
function intrusionStyle(n: number | null): CSSProperties | undefined {
  return n === null || n > 0 ? RED : undefined;
}

function count<T>(xs: T[], value: T): number {
  return xs.filter((x) => x === value).length;
}

function sidesText(c: CropIntrusion): string {
  return EDGES.filter((side) => c[side]).map((side) => SIDE_NAMES[side]).join(' ');
}

function refinementText(r: Refinement): string {
  return r.refined
    ? `sí · ${r.vertices} vértices (${r.rejected} rechazados) en los casilleros ${r.boxesUsed.join(', ')} · RMS ${mm(r.residualMm, 3)} mm`
    : `no (pasada ${r.pass}): ${REFINE_REASONS[r.reason]} · ${r.vertices} vértices en los casilleros ${r.boxesUsed.join(', ') || '–'}`;
}

function SeatCheck({ r }: { r: BatchPhoto }) {
  if (r.seatMatchesName === null) return <>{r.nameSeat === null ? ' (el nombre no trae N.º)' : ''}</>;
  return r.seatMatchesName ? <> (= nombre)</> : <strong style={{ color: '#c62828' }}> (el nombre dice {r.nameSeat})</strong>;
}

/** Las tres celdas de una versión en la tabla: el peor borde, los bordes sin trazo y los recortes con borde adentro. */
function VersionCells({ v }: { v: VersionRecord | null }) {
  if (v === null) return <><td>–</td><td>–</td><td>–</td></>;
  return (
    <>
      <td style={edgeStyle(v.maxEdgeOffsetMm)}>
        {mm(v.maxEdgeOffsetMm)}
        {v.maxEdgeOffsetMm === null && v.maxMeasuredEdgeOffsetMm !== null && <> (medidos: {mm(v.maxMeasuredEdgeOffsetMm)})</>}
      </td>
      <td>{v.missingEdges ?? '–'}</td>
      <td style={intrusionStyle(v.cropsWithIntrusion)}>{v.cropsWithIntrusion ?? '–'}</td>
    </>
  );
}

/** La tabla del lote: por foto, el enderezado y lo medido en cada versión. */
export function BatchTable({ items }: { items: BatchItem[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th colSpan={5} />
          <th colSpan={3}>raw (QR)</th>
          <th colSpan={6}>refined (bordes impresos)</th>
        </tr>
        <tr>
          <th>Foto</th><th>Resultado</th><th>N.º</th><th>px/mm</th><th>Residuo QR (mm)</th>
          <th>Máx. borde (mm)</th><th>Sin trazo</th><th>Recortes con borde</th>
          <th>Refinada</th><th>Máx. borde (mm)</th><th>Sin trazo</th><th>Recortes con borde</th>
          <th>Por sus bordes</th><th>A revisión</th>
        </tr>
      </thead>
      <tbody>
        {items.map(({ record: r }) => (
          <tr key={r.photo}>
            <td>{r.photo}</td>
            <td>
              {r.ok ? 'enderezada' : r.reason !== null ? `${r.reason}: ${RECTIFY_REASONS[r.reason]}` : ''}
              {failureText(r) && <span style={{ color: '#c62828' }}>{r.ok ? '; ' : ''}{failureText(r)}</span>}
            </td>
            <td>{r.seat ?? '–'}<SeatCheck r={r} /></td>
            <td>{mm(r.scalePxPerMm)}</td>
            <td>{r.residualPx === null || r.scalePxPerMm === null ? '–' : mm(r.residualPx / r.scalePxPerMm, 3)}</td>
            <VersionCells v={r.raw} />
            <td style={r.refined && !r.refined.refinement.refined ? RED : undefined}>
              {r.refined === null
                ? '–'
                : r.refined.refinement.refined
                  ? `sí (${r.refined.refinement.vertices} v., ${r.refined.refinement.rejected} rech., RMS ${mm(r.refined.refinement.residualMm, 3)})`
                  : `no: ${r.refined.refinement.reason}`}
            </td>
            <VersionCells v={r.refined} />
            <td>{r.refined ? `${count(r.refined.boxFit, 'box')}/${r.refined.boxFit.length}` : '–'}</td>
            <td style={r.refined && count(r.refined.cropFlags, true) > 0 ? RED : undefined}>
              {r.refined ? count(r.refined.cropFlags, true) : '–'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EdgesTable({ boxes }: { boxes: BoxEdgeOffsets[] }) {
  return (
    <table>
      <thead><tr><th>Casillero</th><th>izq.</th><th>der.</th><th>sup.</th><th>inf.</th></tr></thead>
      <tbody>
        {boxes.map((b, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            {EDGES.map((edge) => <td key={edge} style={edgeStyle(b[edge])}>{mm(b[edge])}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Una versión de la foto: lo medido, los bordes por casillero, los recortes con sus lados con borde (y en la refinada,
 * de dónde salió cada uno y si va a revisión) y la vista.
 */
function VersionSection(
  { title, photo, v, refined, images }:
  { title: string; photo: string; v: VersionRecord; refined?: RefinedRecord; images: SlipImages | null },
) {
  const refinement = refined?.refinement;
  return (
    <div style={{ marginTop: '0.5rem' }}>
      <h4 style={{ margin: '0.5rem 0 0.25rem' }}>{title}</h4>
      {refinement && <p style={{ margin: 0 }}>Refinado: <span style={refinement.refined ? undefined : RED}>{refinementText(refinement)}</span></p>}
      <p style={{ margin: 0 }}>
        Bordes impresos: máx. <span style={edgeStyle(v.maxEdgeOffsetMm)}>{mm(v.maxEdgeOffsetMm)} mm</span> (tope{' '}
        {R2_MAX_EDGE_OFFSET_MM} mm)
        {v.missingEdges !== null && v.missingEdges > 0 && <> · {v.missingEdges} borde(s) sin trazo, peor medido {mm(v.maxMeasuredEdgeOffsetMm)} mm</>}
        {' '}· recortes con borde adentro: <span style={intrusionStyle(v.cropsWithIntrusion)}>{v.cropsWithIntrusion ?? 'sin control'}</span>
      </p>
      {v.boxEdges && <EdgesTable boxes={v.boxEdges.boxes} />}
      {images && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start', marginTop: '0.5rem' }}>
            {images.boxes.map((b, i) => {
              const sides = v.cropIntrusion ? sidesText(v.cropIntrusion[i]) : '';
              return (
                <figure key={i} style={{ margin: 0 }}>
                  <BlobImage blob={b} alt={`${photo} ${title} casillero ${i + 1}`} />
                  <figcaption>
                    {i + 1}
                    {refined && <> · {refined.boxFit[i] === 'box' ? 'por sus bordes' : 'por la tira'}</>}
                    {refined?.cropFlags[i] && <strong style={{ color: '#c62828' }}> · a revisión</strong>}
                    {sides && <strong style={{ color: '#c62828' }}> · borde {sides}</strong>}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          <p><BlobImage blob={images.view} alt={`${photo} ${title} vista`} maxHeight={120} /></p>
        </>
      )}
    </div>
  );
}

/** Una foto del lote: lo medido en cada versión, con sus recortes y su vista. */
export function BatchCard({ item }: { item: BatchItem }) {
  const { record: r, images } = item;
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{r.photo}</h3>
      {failureText(r) && <p role="alert">Error: {failureText(r)}</p>}
      {!r.ok && r.reason !== null && (
        <p role="alert">Motivo: <code>{r.reason}</code>, {RECTIFY_REASONS[r.reason]}. {r.qr.length} QR detectado(s).</p>
      )}
      {r.ok && (
        <p>
          Ticket <code>{r.ticketId}</code>, N.º {r.seat}<SeatCheck r={r} /> · foto {r.width} x {r.height} px · escala{' '}
          {mm(r.scalePxPerMm)} px/mm · residuo QR {mm(r.residualPx)} px
        </p>
      )}
      {r.raw && <VersionSection title="raw (homografía de los QR)" photo={r.photo} v={r.raw} images={images?.raw ?? null} />}
      {r.refined && (
        <VersionSection
          title="refined (homografía refinada con los bordes impresos)"
          photo={r.photo}
          v={r.refined}
          refined={r.refined}
          images={images?.refined ?? null}
        />
      )}
    </section>
  );
}

/**
 * Modo lote de /lab/slip: varias fotos, un JSON con lo que pide R2 por foto en las dos versiones (homografía de los QR
 * y refinada), y una corrida de lectura sobre la versión elegida contra lo esperado de R2 o del conjunto B, con los
 * mismos controles que /lab/set-a, que se guarda tira a tira y se puede continuar. Con las dos corridas del conjunto B,
 * su informe (setBReport).
 */
export function SlipBatch() {
  const [boxCount, setBoxCount] = useState<number>(LAYOUT_T1.maxBoxes);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [processing, setProcessing] = useState('');
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState<RunSettingsValue>(
    { recipe: 'local', arbiter: false, models: { ...CLOUD_MODELS }, pauseS: DEFAULT_PAUSE_S.local, device: '' });
  const [version, setVersion] = useState<Rectification>('refined');
  const [setId, setSetId] = useState<SetId>('R2');
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [resumeNotice, setResumeNotice] = useState('');
  const [reportRuns, setReportRuns] = useState<{ local: File | null; cloud: File | null }>({ local: null, cloud: null });
  const [reportNotice, setReportNotice] = useState('');
  // Un solo cliente para la página, como en /lab/set-a: "Preparar modelo local" y las corridas lo comparten.
  const clientRef = useRef<ModelClient | null>(null);

  const records = items.map((i) => i.record);
  const expected = EXPECTED[setId];
  const problems = PROBLEMS[setId];
  const plan = planRun(records, expected.file, boxCount, version);
  // Las imágenes de la versión elegida: planRun deja afuera las fotos sin esa versión.
  const imagesByPhoto = new Map(items.flatMap((i) => {
    const chosen = i.images && (version === 'raw' ? i.images.raw : i.images.refined);
    return chosen ? [[i.record.photo, chosen] as const] : [];
  }));
  const images = new Map<string, Blob>();
  for (const s of plan.slips) s.boxes.forEach((b, k) => images.set(`${s.photo}/${b.id}`, imagesByPhoto.get(s.photo)!.boxes[k]));

  async function onFiles(files: File[]) {
    // El nombre identifica la foto en el JSON y en la corrida: no se repite.
    const known = new Set(items.map((i) => i.record.photo));
    const fresh: File[] = [];
    const repeated: string[] = [];
    for (const f of files) {
      if (known.has(f.name)) repeated.push(f.name);
      else {
        known.add(f.name);
        fresh.push(f);
      }
    }
    setNotice(repeated.length > 0 ? `Ya estaban en el lote: ${repeated.join(', ')}.` : '');
    // Una foto por vez: cada una ocupa hasta 48 MiB en memoria mientras se procesa.
    for (const [i, file] of fresh.entries()) {
      setProcessing(`Procesando ${i + 1}/${fresh.length}: ${file.name}…`);
      const item = await processPhoto(file, file.name, boxCount);
      setItems((xs) => [...xs, item]);
    }
    setProcessing('');
  }

  async function getClient(): Promise<ModelClient> {
    if (!clientRef.current) {
      const { createFirebaseModelClient } = await import('../ai/firebaseModelClient');
      clientRef.current ??= createFirebaseModelClient();
    }
    return clientRef.current;
  }

  async function onPrepare() {
    setPrep({ state: 'running', fraction: 0 });
    try {
      const client = await getClient();
      const ms = await timedMs(() => client.initDeviceModel((fraction) => setPrep({ state: 'running', fraction })));
      setPrep({ state: 'done', ms });
    } catch (e) {
      setPrep({ state: 'error', message: describe(e) });
    }
  }

  /**
   * Corre la lectura de las tiras del plan con runSaved. Con `saved`, continúa esa corrida con su receta, desempate,
   * modelos, pausa y equipo: saltea sus hojas, y al terminar baja el registro unido. Después de cada tira, y al
   * terminar, el registro se guarda en localStorage (progressKey). Una corrida nueva baja antes el avance guardado que
   * va a pisar, si tiene filas; una cortada porque Gemini Nano dejó de responder se baja sola (downloadsAtEnd).
   */
  async function startRun(saved: RunRecord | null) {
    const { recipe, arbiter, models, pauseS, device } = saved ?? settings;
    const slips = plan.slips.map((s) => toBenchSlip(s, imagesByPhoto.get(s.photo)!));
    const photos = plan.slips.map((s) => s.photo);
    const readWithQrHomography = plan.slips.filter((s) => !s.refined).map((s) => s.photo);
    const cropFlags = Object.fromEntries(plan.slips.map((s) => [s.photo, s.cropFlags]));
    const start: RunRecord = saved
      ? {
        ...saved,
        // Las fotos ya leídas conservan las marcas con que se leyeron; las demás, las de este plan.
        cropFlags: { ...cropFlags, ...Object.fromEntries(saved.rows.map((r) => [r.sheet, saved.cropFlags[r.sheet]])) },
        photos: union(saved.photos, photos),
        readWithQrHomography: union(saved.readWithQrHomography, readWithQrHomography),
        skipped: plan.skipped,
      }
      : {
        set: setId,
        recipe,
        arbiter,
        models: { ...models },
        equivalence: LAB_EQUIVALENCE,
        device: device.trim(),
        startedAt: nowIso(),
        finishedAt: null,
        error: null,
        stopped: null,
        pauseS,
        calls: 0,
        rows: [],
        summary: summarizeRun([], LAB_EQUIVALENCE),
        failures: [],
        boxCount,
        images: READER_IMAGES,
        rectification: version,
        cropFlags,
        photos,
        readWithQrHomography,
        skipped: plan.skipped,
      };
    setRunning(true);
    setResumeNotice('');
    try {
      await runSaved({
        start,
        resumed: saved !== null,
        slips,
        getClient,
        onProgress: setProgress,
        onRecord: (current, stored) => {
          setRecord(current);
          setSaveFailed(!stored);
        },
      });
    } finally {
      setRunning(false);
      setProgress('');
    }
  }

  function resumeFrom(saved: unknown) {
    const problem = resumeProblem(saved, setId, version, boxCount);
    if (problem === null) void startRun(saved as RunRecord);
    else setResumeNotice(`No se puede continuar esa corrida: ${problem}.`);
  }

  function onResume() {
    const saved = loadProgress(setId, settings.recipe);
    if (saved === null) setResumeNotice(`No hay una corrida guardada de ${setId} con la receta ${settings.recipe} en este navegador: elegí su JSON.`);
    else resumeFrom(saved);
  }

  async function onResumeFile(file: File) {
    try {
      resumeFrom(JSON.parse(await file.text()));
    } catch (e) {
      setResumeNotice(`${file.name}: ${describe(e)}`);
    }
  }

  /** El informe del conjunto B con las dos corridas elegidas, el lote y la paridad con iOS: un JSON y su Markdown. */
  async function onReport() {
    const { local, cloud } = reportRuns;
    if (!local || !cloud) return;
    try {
      const [localRun, cloudRun, lote, parity] = await Promise.all([
        local.text().then((t) => JSON.parse(t) as SetBRunRecord),
        cloud.text().then((t) => JSON.parse(t) as SetBRunRecord),
        fetchJson(loteUrl),
        fetchJson(parityUrl),
      ]);
      const report = setBReport({ local: localRun, cloud: cloudRun, protocol: setBProtocol, lote, parity });
      const name = `B-report-${localDate(new Date())}`;
      downloadJson(`${name}.json`, report);
      downloadText(`${name}.md`, setBMarkdown(report), 'text/markdown');
      setReportNotice(`Bajados ${name}.json y ${name}.md.`);
    } catch (e) {
      setReportNotice(`No se pudo armar el informe: ${describe(e)}`);
    }
  }

  const busy = running || prep.state === 'running' || processing !== '';
  const cannotRun = busy || plan.slips.length === 0 || problems.length > 0;
  const unrefined = plan.slips.filter((s) => !s.refined).map((s) => s.photo);

  return (
    <>
      <p>
        Por foto: QR, enderezado, N.º (contra el del nombre <code>&lt;telefono&gt;-&lt;luz&gt;-&lt;numero&gt;.jpg</code>) y
        escala; y en las dos versiones, <code>raw</code> (homografía de los QR) y <code>refined</code> (refinada con los
        vértices de los casilleros impresos), dónde caen los bordes impresos (tope de R2: {R2_MAX_EDGE_OFFSET_MM} mm) y qué
        recortes tienen un borde impreso adentro. En <code>refined</code>, además, qué casilleros se recortaron por sus
        bordes medidos y cuáles van a revisión (<code>cropFlags</code>). Las fotos no se guardan: solo los recortes y la
        vista en JPEG.
      </p>
      <p>
        <label>
          Casilleros de la tira{' '}
          <select value={boxCount} onChange={(e) => setBoxCount(Number(e.target.value))} disabled={items.length > 0 || busy}>
            {COUNTS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>{' '}
        <label>
          Fotos{' '}
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void onFiles(files);
            }}
          />
        </label>{' '}
        <button
          type="button"
          onClick={() => downloadBatch(records, boxCount)}
          disabled={items.length === 0 || processing !== ''}
        >
          Descargar JSON del lote
        </button>{' '}
        <button
          type="button"
          onClick={() => {
            setItems([]);
            setRecord(null);
            setNotice('');
          }}
          disabled={items.length === 0 || busy}
        >
          Quitar todas
        </button>{' '}
        {processing}
      </p>
      {notice && <p role="alert">{notice}</p>}
      {items.length > 0 && <BatchTable items={items} />}

      <h2>Lectura contra lo esperado</h2>
      <p>
        <code>{expected.source}</code>: ticket <code>{expected.file.ticketId}</code>, {expected.file.boxes.length} casilleros.{' '}
        {plan.slips.length} tira(s) para leer con <code>{version}</code>.
        {version === 'refined' && unrefined.length > 0 && <> Sin refinar (se leen con la homografía de los QR): {unrefined.join(' · ')}.</>}
        {plan.skipped.length > 0 && <> Quedan afuera: {plan.skipped.map((s) => `${s.photo} (${s.reason})`).join(' · ')}.</>}
      </p>
      <p>
        Cada casillero se resuelve con las reglas del producto: un recorte marcado (<code>cropFlags</code> de{' '}
        <code>refined</code>; con <code>raw</code>, todos) va a revisión, un <code>word</code> con Nano o un par del mismo
        modelo no se aceptan solos, y una fracción impropia sin parte entera (como 81/2) va a revisión. Después de cada
        tira, el avance se guarda en este navegador
        (<code>localStorage</code>, <code>{progressKey('<conjunto>', '<receta>')}</code>). «Continuar la corrida guardada»
        lo lee (o lee el JSON elegido), saltea sus fotos con las mismas receta, modelos y pausa, y al terminar baja el
        registro unido. «Correr» empieza de cero: si hay un avance guardado con filas para ese conjunto y esa receta, lo
        baja antes de pisarlo. Una corrida que se corta porque Gemini Nano dejó de responder se baja sola.
      </p>
      {problems.length > 0 && <p role="alert">{expected.source}: {problems.join(' · ')}</p>}
      <fieldset disabled={running}>
        <legend>Corrida</legend>
        <p>
          <label>
            Lo esperado{' '}
            <select value={setId} onChange={(e) => setSetId(e.target.value as SetId)}>
              <option value="R2">R2 (eval/sets/R2/expected.json)</option>
              <option value="B">B (eval/sets/B/protocol.json)</option>
            </select>
          </label>{' '}
          <label>
            Recortes y vista que se leen{' '}
            <select value={version} onChange={(e) => setVersion(e.target.value as Rectification)}>
              <option value="refined">refined (homografía refinada con los bordes impresos)</option>
              <option value="raw">raw (homografía de los QR)</option>
            </select>
          </label>
        </p>
        <RunSettings value={settings} onChange={setSettings} />
      </fieldset>
      <p>
        <button type="button" onClick={() => void onPrepare()} disabled={busy}>Preparar modelo local</button>{' '}
        {prep.state === 'running' && `Preparando… ${Math.round(prep.fraction * 100)}%`}
        {prep.state === 'done' && `Modelo local listo (${Math.round(prep.ms)} ms).`}
        {prep.state === 'error' && <span role="alert">Error: {prep.message}</span>}
      </p>
      <p>
        <button type="button" onClick={() => void startRun(null)} disabled={cannotRun}>
          Correr
        </button>{' '}
        <button type="button" onClick={onResume} disabled={cannotRun}>
          Continuar la corrida guardada
        </button>{' '}
        <label>
          o la de un JSON{' '}
          <input
            type="file"
            accept=".json,application/json"
            disabled={cannotRun}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void onResumeFile(file);
            }}
          />
        </label>{' '}
        <button type="button" onClick={() => record && downloadJson(runFileName(record), record)} disabled={running || !record}>
          Descargar JSON de la corrida
        </button>{' '}
        {progress}
      </p>
      {resumeNotice && <p role="alert">{resumeNotice}</p>}
      {record?.stopped === 'device_timeouts' && <p role="alert">{STOPPED_TEXT}</p>}
      {saveFailed && record && (
        <p role="alert">
          {SAVE_FAILED_TEXT}{' '}
          <button type="button" onClick={() => downloadJson(runFileName(record), record)}>Bajar lo hecho</button>
        </p>
      )}
      {record && <p>Corrida de <code>{record.set}</code> con los recortes <code>{record.rectification}</code>.</p>}
      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Informe del conjunto B</h2>
      <p>
        Con las dos corridas del conjunto B, la local y la de nube: las tres composiciones (local con Nano y Nano, local
        con la lectura 2 en la nube, y nube), contadas por fila y por casillero, separadas en <code>medir</code> y{' '}
        <code>ajuste</code>. El lote y la paridad con iOS salen de <code>eval/results/</code> ({LOTE_FILE},{' '}
        {PARITY_FILE}). Baja <code>B-report-&lt;fecha&gt;.json</code> y <code>.md</code>.
      </p>
      <p>
        {(['local', 'cloud'] as const).map((recipe) => (
          <label key={recipe} style={{ marginRight: '1rem' }}>
            Corrida {recipe === 'local' ? 'local' : 'de nube'}{' '}
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setReportRuns((runs) => ({ ...runs, [recipe]: file }));
              }}
            />
          </label>
        ))}
        <button type="button" onClick={() => void onReport()} disabled={!reportRuns.local || !reportRuns.cloud}>
          Informe del conjunto B
        </button>{' '}
        {reportNotice}
      </p>

      <h2>Fotos</h2>
      {items.map((item) => <BatchCard key={item.record.photo} item={item} />)}
    </>
  );
}

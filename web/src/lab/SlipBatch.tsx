import { useRef, useState, type CSSProperties } from 'react';
import { LAYOUT_T1, summarizeRun, type EquivalenceOptions, type QrDetection } from '@tiza/shared';
import r2Expected from '../../../eval/sets/R2/expected.json';
import type { ModelClient } from '../ai/modelClient';
import { CLOUD_MODELS } from '../ai/runTask';
import { measureBoxEdges, type BoxEdgeOffsets } from '../imaging/boxEdges';
import { detectQrs } from '../imaging/detectQr';
import { composeMontage } from '../imaging/montage';
import { fileToPixelBuffer, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { rectifyFromDetections, type RectifyResult } from '../imaging/rectifySlip';
import { BlobImage, RunRows, RunSettings, RunSummary } from './BenchView';
import {
  DEFAULT_PAUSE_S,
  describe,
  downloadJson,
  localStamp,
  runFileName,
  type BenchRunRecord,
  type RunSettingsValue,
} from './benchRecord';
import { runBench, type BenchProgress } from './runBench';
import {
  READER_IMAGES,
  RECTIFY_REASONS,
  R2_MAX_EDGE_OFFSET_MM,
  batchFile,
  errorRecord,
  expectedProblems,
  failureText,
  photoRecord,
  planRun,
  toBenchSlip,
  withFailure,
  type BatchPhoto,
  type SlipImages,
} from './photoBatch';

// Los mismos valores que /lab/print: de 3 a maxBoxes casilleros.
const MIN_BOXES = 3;
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - MIN_BOXES + 1 }, (_, i) => MIN_BOXES + i);
/** Se mide la transcripción, como en el conjunto A: una fracción equivalente a la esperada no cuenta como acierto. */
const EQUIVALENCE: EquivalenceOptions = { acceptEquivalentFractions: false };
const PROBLEMS = expectedProblems(r2Expected);
const EDGES = ['left', 'right', 'top', 'bottom'] as const;

/** Una foto del lote: su registro y, si se enderezó, sus imágenes en JPEG. La foto entera no se guarda. */
interface BatchItem { record: BatchPhoto; images: SlipImages | null }

interface RunRecord extends BenchRunRecord {
  set: 'R2';
  boxCount: number;
  images: typeof READER_IMAGES;
  photos: string[];
  skipped: { photo: string; reason: string }[];
}

type Prep =
  | { state: 'idle' }
  | { state: 'running'; fraction: number }
  | { state: 'done'; ms: number }
  | { state: 'error'; message: string };

/**
 * Lee una foto: QR, enderezado, bordes impresos y las imágenes que van al modelo (ver READER_IMAGES). Nunca lanza: la
 * excepción de un paso queda en el registro con el paso. Antes de enderezar, el registro guarda lo que se sabía; después,
 * guarda ticket, N.º y escala, y una falla al medir los bordes no impide armar las imágenes.
 */
async function processPhoto(file: File, boxCount: number): Promise<BatchItem> {
  const name = file.name;
  let photo: PixelBuffer;
  try {
    photo = await fileToPixelBuffer(file);
  } catch (e) {
    return { record: errorRecord(name, 'decode', describe(e)), images: null };
  }
  const size = { width: photo.width, height: photo.height };
  let detections: QrDetection[];
  let detectMs: number;
  try {
    const t0 = performance.now();
    detections = await detectQrs(photo);
    detectMs = performance.now() - t0;
  } catch (e) {
    return { record: errorRecord(name, 'detect', describe(e), size), images: null };
  }
  let result: RectifyResult;
  try {
    result = rectifyFromDetections(photo, detections, boxCount);
  } catch (e) {
    return { record: errorRecord(name, 'rectify', describe(e), { ...size, detectMs, qr: detections }), images: null };
  }
  if (!result.ok) return { record: photoRecord({ photo: name, ...size, detectMs, detections, result, boxEdges: null }), images: null };

  let record: BatchPhoto;
  try {
    const boxEdges = measureBoxEdges(photo, result.slip.slipToImage, boxCount);
    record = photoRecord({ photo: name, ...size, detectMs, detections, result, boxEdges });
  } catch (e) {
    record = withFailure(photoRecord({ photo: name, ...size, detectMs, detections, result, boxEdges: null }), 'edges', describe(e));
  }
  try {
    const { boxes, boxesView } = result.slip;
    const reversedOrder = boxes.map((_, k) => boxes.length - 1 - k);
    const [crops, view, reversed] = await Promise.all([
      Promise.all(boxes.map((b) => toJpegBlob(b))),
      toJpegBlob(boxesView),
      toJpegBlob(composeMontage(boxes, reversedOrder)),
    ]);
    return { record, images: { boxes: crops, view, reversed } };
  } catch (e) {
    return { record: withFailure(record, 'images', describe(e)), images: null };
  }
}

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

/** Con `digits` decimales; sin el «-0,00» de un valor que redondea a cero. */
function mm(v: number | null, digits = 2): string {
  if (v === null) return '–';
  const text = v.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}

/** En rojo lo que no cumple R2: más de R2_MAX_EDGE_OFFSET_MM, o sin medir. */
function edgeStyle(v: number | null): CSSProperties | undefined {
  return v === null || Math.abs(v) > R2_MAX_EDGE_OFFSET_MM ? { color: '#c62828', fontWeight: 'bold' } : undefined;
}

function SeatCheck({ r }: { r: BatchPhoto }) {
  if (r.seatMatchesName === null) return <>{r.nameSeat === null ? ' (el nombre no trae N.º)' : ''}</>;
  return r.seatMatchesName ? <> (= nombre)</> : <strong style={{ color: '#c62828' }}> (el nombre dice {r.nameSeat})</strong>;
}

function BatchTable({ items }: { items: BatchItem[] }) {
  return (
    <table>
      <thead>
        <tr><th>Foto</th><th>Resultado</th><th>N.º</th><th>px/mm</th><th>Residuo (mm)</th><th>Máx. borde (mm)</th><th>Sin trazo</th></tr>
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
            <td style={r.ok ? edgeStyle(r.maxEdgeOffsetMm) : undefined}>
              {mm(r.maxEdgeOffsetMm)}
              {r.maxEdgeOffsetMm === null && r.maxMeasuredEdgeOffsetMm !== null && <> (medidos: {mm(r.maxMeasuredEdgeOffsetMm)})</>}
            </td>
            <td>{r.missingEdges ?? '–'}</td>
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

function BatchCard({ item }: { item: BatchItem }) {
  const { record: r, images } = item;
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{r.photo}</h3>
      {failureText(r) && <p role="alert">Error: {failureText(r)}</p>}
      {!r.ok && r.reason !== null && (
        <p role="alert">Motivo: <code>{r.reason}</code>, {RECTIFY_REASONS[r.reason]}. {r.qr.length} QR detectado(s).</p>
      )}
      {r.ok && (
        <>
          <p>
            Ticket <code>{r.ticketId}</code>, N.º {r.seat}<SeatCheck r={r} /> · foto {r.width} x {r.height} px · escala{' '}
            {mm(r.scalePxPerMm)} px/mm · residuo {mm(r.residualPx)} px · bordes impresos: máx.{' '}
            <span style={edgeStyle(r.maxEdgeOffsetMm)}>{mm(r.maxEdgeOffsetMm)} mm</span> (tope {R2_MAX_EDGE_OFFSET_MM} mm)
            {r.missingEdges !== null && r.missingEdges > 0 && <> · {r.missingEdges} borde(s) sin trazo, peor medido {mm(r.maxMeasuredEdgeOffsetMm)} mm</>}
          </p>
          {r.boxEdges && <EdgesTable boxes={r.boxEdges.boxes} />}
        </>
      )}
      {images && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start', marginTop: '0.5rem' }}>
            {images.boxes.map((b, i) => (
              <figure key={i} style={{ margin: 0 }}>
                <BlobImage blob={b} alt={`${r.photo} casillero ${i + 1}`} />
                <figcaption>{i + 1}</figcaption>
              </figure>
            ))}
          </div>
          <p><BlobImage blob={images.view} alt={`${r.photo} vista`} maxHeight={120} /></p>
        </>
      )}
    </section>
  );
}

/**
 * Modo lote de /lab/slip: varias fotos, un JSON con lo que pide R2 por foto, y una corrida de lectura sobre las tiras
 * enderezadas contra `eval/sets/R2/expected.json`, con los mismos controles que /lab/set-a.
 */
export function SlipBatch() {
  const [boxCount, setBoxCount] = useState<number>(LAYOUT_T1.maxBoxes);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [processing, setProcessing] = useState('');
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState<RunSettingsValue>(
    { recipe: 'local', arbiter: false, models: { ...CLOUD_MODELS }, pauseS: DEFAULT_PAUSE_S.local, device: '' });
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [record, setRecord] = useState<RunRecord | null>(null);
  // Un solo cliente para la página, como en /lab/set-a: "Preparar modelo local" y las corridas lo comparten.
  const clientRef = useRef<ModelClient | null>(null);

  const records = items.map((i) => i.record);
  const plan = planRun(records, r2Expected, boxCount);
  const imagesByPhoto = new Map(items.flatMap((i) => (i.images ? [[i.record.photo, i.images] as const] : [])));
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
      const item = await processPhoto(file, boxCount);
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

  async function onRun() {
    const { recipe, arbiter, models, pauseS, device } = settings;
    const slips = plan.slips.map((s) => toBenchSlip(s, imagesByPhoto.get(s.photo)!));
    const base = {
      set: 'R2' as const,
      recipe,
      arbiter,
      models: { ...models },
      equivalence: EQUIVALENCE,
      device: device.trim(),
      startedAt: nowIso(),
      boxCount,
      images: READER_IMAGES,
      photos: plan.slips.map((s) => s.photo),
      skipped: plan.skipped,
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
      latest = await runBench(client, slips, {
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
      publish(nowIso(), null);
    } catch (e) {
      publish(nowIso(), describe(e));
    } finally {
      setRunning(false);
      setProgress('');
    }
  }

  const busy = running || prep.state === 'running' || processing !== '';

  return (
    <>
      <p>
        Por foto: QR, enderezado, N.º (contra el del nombre <code>&lt;telefono&gt;-&lt;luz&gt;-&lt;numero&gt;.jpg</code>),
        escala y dónde caen los bordes impresos de los casilleros (tope de R2: {R2_MAX_EDGE_OFFSET_MM} mm). Las fotos no se
        guardan: solo los recortes y la vista en JPEG.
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

      <h2>Lectura contra expected.json</h2>
      <p>
        <code>eval/sets/R2/expected.json</code>: ticket <code>{r2Expected.ticketId}</code>, {r2Expected.boxes.length} casilleros.{' '}
        {plan.slips.length} tira(s) para leer.
        {plan.skipped.length > 0 && <> Quedan afuera: {plan.skipped.map((s) => `${s.photo} (${s.reason})`).join(' · ')}.</>}
      </p>
      {PROBLEMS.length > 0 && <p role="alert">expected.json: {PROBLEMS.join(' · ')}</p>}
      <fieldset disabled={running}>
        <legend>Corrida</legend>
        <RunSettings value={settings} onChange={setSettings} />
      </fieldset>
      <p>
        <button type="button" onClick={() => void onPrepare()} disabled={busy}>Preparar modelo local</button>{' '}
        {prep.state === 'running' && `Preparando… ${Math.round(prep.fraction * 100)}%`}
        {prep.state === 'done' && `Modelo local listo (${Math.round(prep.ms)} ms).`}
        {prep.state === 'error' && <span role="alert">Error: {prep.message}</span>}
      </p>
      <p>
        <button type="button" onClick={() => void onRun()} disabled={busy || plan.slips.length === 0 || PROBLEMS.length > 0}>
          Correr
        </button>{' '}
        <button type="button" onClick={() => record && downloadJson(runFileName(record), record)} disabled={running || !record}>
          Descargar JSON de la corrida
        </button>{' '}
        {progress}
      </p>
      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Fotos</h2>
      {items.map((item) => <BatchCard key={item.record.photo} item={item} />)}
    </>
  );
}

import { useRef, useState } from 'react';
import { summarizeRun } from '@tiza/shared';
import type { ModelClient } from '../ai/modelClient';
import { CLOUD_MODELS } from '../ai/runTask';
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
import { READER_IMAGES, batchFile, planRun, toBenchSlip, type BatchPhoto } from './photoBatch';
import { processPhoto, type BatchItem } from './processPhoto';
import {
  EMNIST_FILES,
  SET_C_BOX_COUNT,
  SET_C_SLIPS,
  SET_C_TICKET_ID,
  digitSource,
  expectedFromSetC,
  gunzip,
  parseIdx,
  planSetC,
  setCPhotoName,
  type DigitSource,
  type SetCSlip,
} from './setC';
import { MAX_TILT_DEG, SET_C_PX_PER_MM, renderSetCPhoto } from './setCPhoto';
import { setCMarkdown, setCReport, type SetCRunRecord } from './setCReport';
import { BatchCard, BatchTable } from './SlipBatch';

const DEFAULT_SEED = 20261123;
/** Donde el servidor de desarrollo sirve `eval/private/C/`. */
const EMNIST_URL = '/__private/C/';
const MISSING_TEXT =
  `Faltan los archivos de EMNIST en eval/private/C/: ${EMNIST_FILES.images} y ${EMNIST_FILES.labels}. Se bajan de ` +
  'https://biometrics.nist.gov/cs_links/EMNIST/gzip.zip (ver «Set C» en eval/README.md).';
const SAVE_FAILED_TEXT = 'No se pudo guardar el avance: bajá lo hecho';
const STOPPED_TEXT =
  'Gemini Nano dejó de responder: recargá la pestaña, generá las fotos con la misma semilla y continuá la corrida guardada';

/** Una foto generada con lo que dio el lote. La foto queda en memoria para verla; no se guarda en ningún lado. */
interface Item extends BatchItem { photo: Blob }

interface RunRecord extends SetCRunRecord, SavedRunRecord {
  set: 'C';
  images: typeof READER_IMAGES;
  photos: string[];
  readWithQrHomography: string[]; // fotos que no se refinaron: sus recortes salieron de la homografía de los QR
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

function downloadBatch(records: BatchPhoto[], seed: number): void {
  const now = new Date();
  downloadJson(`C-lote-${seed}-${localStamp(now)}.json`, batchFile(records, SET_C_BOX_COUNT, now.toISOString()));
}

/** Un archivo de EMNIST descomprimido, o null si el servidor no lo tiene. */
async function fetchGz(name: string): Promise<Uint8Array | null> {
  const res = await fetch(`${EMNIST_URL}${name}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return gunzip(new Uint8Array(await res.arrayBuffer()));
}

/** Las muestras de EMNIST de `eval/private/C/`, o null si falta alguno de los dos archivos. */
async function loadDigits(): Promise<DigitSource | null> {
  const [images, labels] = await Promise.all([fetchGz(EMNIST_FILES.images), fetchGz(EMNIST_FILES.labels)]);
  return images && labels ? digitSource(parseIdx(images), parseIdx(labels)) : null;
}

/** Por qué un registro no se puede continuar con las fotos de la página, o null si se puede. */
function resumeProblem(saved: unknown, seed: number): string | null {
  const r = saved as Partial<RunRecord> | null;
  const isRun = typeof r === 'object' && r !== null && (r.recipe === 'local' || r.recipe === 'cloud') &&
    [r.rows, r.failures, r.photos, r.readWithQrHomography].every(Array.isArray) && typeof r.calls === 'number' &&
    [r.cropFlags, r.boxFit].every((x) => typeof x === 'object' && x !== null);
  if (!isRun) return 'no es el JSON de una corrida de /lab/set-c';
  if (r.set !== 'C') return `es del conjunto ${r.set}`;
  if (r.seed !== seed) return `es de la semilla ${r.seed} y las fotos se generaron con ${seed}`;
  if (r.rectification !== 'refined' || r.boxCount !== SET_C_BOX_COUNT) {
    return `se leyó con ${r.rectification} y tiras de ${r.boxCount} casilleros; la página lee refined y ${SET_C_BOX_COUNT}`;
  }
  return null;
}

function union(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

/**
 * /lab/set-c: el conjunto C, sintético. Con una semilla, elige los números y las muestras de EMNIST (planSetC), genera
 * las 40 fotos en memoria (renderSetCPhoto), las pasa por el mismo lote que el modo lote de /lab/slip (processPhoto:
 * enderezar y refinar) y corre las recetas sobre los recortes refinados con runSaved, que guarda el avance tira a tira y
 * se puede continuar, como el conjunto B. Con las dos corridas, su informe (setCReport). Ninguna imagen se guarda.
 */
export function SetCLab() {
  const [seed, setSeed] = useState(DEFAULT_SEED);
  const [slips, setSlips] = useState<SetCSlip[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [generating, setGenerating] = useState('');
  const [notice, setNotice] = useState('');
  const [settings, setSettings] = useState<RunSettingsValue>(
    { recipe: 'local', arbiter: false, models: { ...CLOUD_MODELS }, pauseS: DEFAULT_PAUSE_S.local, device: '' });
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [resumeNotice, setResumeNotice] = useState('');
  const [reportRuns, setReportRuns] = useState<{ local: File | null; cloud: File | null }>({ local: null, cloud: null });
  const [reportNotice, setReportNotice] = useState('');
  // Un solo cliente para la página, como en /lab/slip: "Preparar modelo local" y las corridas lo comparten.
  const clientRef = useRef<ModelClient | null>(null);
  // EMNIST se carga una vez, al generar las primeras fotos.
  const digitsRef = useRef<DigitSource | null>(null);

  const records = items.map((i) => i.record);
  const plan = planRun(records, expectedFromSetC(slips), SET_C_BOX_COUNT, 'refined');
  // planRun deja afuera las fotos sin la versión refinada.
  const imagesByPhoto = new Map(items.flatMap((i) => (i.images?.refined ? [[i.record.photo, i.images.refined] as const] : [])));
  const fitByPhoto = new Map(items.map((i) => [i.record.photo, i.record.refined?.boxFit ?? []]));
  const images = new Map<string, Blob>();
  for (const s of plan.slips) s.boxes.forEach((b, k) => images.set(`${s.photo}/${b.id}`, imagesByPhoto.get(s.photo)!.boxes[k]));

  async function onGenerate() {
    setNotice('');
    try {
      if (!digitsRef.current) {
        setGenerating('Cargando EMNIST…');
        digitsRef.current = await loadDigits();
      }
      const digits = digitsRef.current;
      if (!digits) {
        setNotice(MISSING_TEXT);
        return;
      }
      const planned = planSetC(seed, digits.labels);
      setSlips(planned);
      // Una foto por vez: cada una ocupa unas decenas de MB en memoria mientras se genera y se procesa.
      for (const [i, slip] of planned.entries()) {
        const name = setCPhotoName(slip.seat);
        setGenerating(`Generando y procesando ${i + 1}/${planned.length}: ${name}…`);
        const photo = await renderSetCPhoto(slip, digits, seed);
        const item = await processPhoto(photo, name, SET_C_BOX_COUNT);
        setItems((xs) => [...xs, { ...item, photo }]);
      }
    } catch (e) {
      setNotice(`No se pudieron generar las fotos: ${describe(e)}`);
    } finally {
      setGenerating('');
    }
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
   * Corre la lectura de las tiras del lote con runSaved, como el modo lote de /lab/slip. Con `saved`, continúa esa
   * corrida (de la misma semilla) con su receta, desempate, modelos, pausa y equipo: saltea sus fotos, y al terminar baja
   * el registro unido. El avance se guarda en localStorage (progressKey) después de cada tira; una corrida nueva baja
   * antes el avance guardado que va a pisar, y una cortada porque Gemini Nano dejó de responder se baja sola.
   */
  async function startRun(saved: RunRecord | null) {
    const { recipe, arbiter, models, pauseS, device } = saved ?? settings;
    const benchSlips = plan.slips.map((s) => toBenchSlip(s, imagesByPhoto.get(s.photo)!));
    const photos = plan.slips.map((s) => s.photo);
    const readWithQrHomography = plan.slips.filter((s) => !s.refined).map((s) => s.photo);
    const cropFlags = Object.fromEntries(plan.slips.map((s) => [s.photo, s.cropFlags]));
    const boxFit = Object.fromEntries(plan.slips.map((s) => [s.photo, fitByPhoto.get(s.photo) ?? []]));
    // Las fotos ya leídas conservan las marcas y el ajuste con que se leyeron; las demás, los de este lote.
    const kept = <T,>(byPhoto: Record<string, T>) => Object.fromEntries(saved?.rows.map((r) => [r.sheet, byPhoto[r.sheet]]) ?? []);
    const start: RunRecord = saved
      ? {
        ...saved,
        cropFlags: { ...cropFlags, ...kept(saved.cropFlags) },
        boxFit: { ...boxFit, ...kept(saved.boxFit) },
        photos: union(saved.photos, photos),
        readWithQrHomography: union(saved.readWithQrHomography, readWithQrHomography),
        skipped: plan.skipped,
      }
      : {
        set: 'C',
        seed,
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
        boxCount: SET_C_BOX_COUNT,
        images: READER_IMAGES,
        rectification: 'refined',
        cropFlags,
        boxFit,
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
        slips: benchSlips,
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
    const problem = resumeProblem(saved, seed);
    if (problem === null) void startRun(saved as RunRecord);
    else setResumeNotice(`No se puede continuar esa corrida: ${problem}.`);
  }

  function onResume() {
    const saved = loadProgress('C', settings.recipe);
    if (saved === null) setResumeNotice(`No hay una corrida guardada de C con la receta ${settings.recipe} en este navegador: elegí su JSON.`);
    else resumeFrom(saved);
  }

  async function onResumeFile(file: File) {
    try {
      resumeFrom(JSON.parse(await file.text()));
    } catch (e) {
      setResumeNotice(`${file.name}: ${describe(e)}`);
    }
  }

  /** El informe con las dos corridas elegidas: un JSON y su Markdown. */
  async function onReport() {
    const { local, cloud } = reportRuns;
    if (!local || !cloud) return;
    try {
      const [localRun, cloudRun] = await Promise.all([local, cloud].map(async (f) => JSON.parse(await f.text()) as SetCRunRecord));
      const report = setCReport({ local: localRun, cloud: cloudRun });
      const name = `C-report-${localDate(new Date())}`;
      downloadJson(`${name}.json`, report);
      downloadText(`${name}.md`, setCMarkdown(report), 'text/markdown');
      setReportNotice(`Bajados ${name}.json y ${name}.md.`);
    } catch (e) {
      setReportNotice(`No se pudo armar el informe: ${describe(e)}`);
    }
  }

  const busy = running || prep.state === 'running' || generating !== '';
  const cannotRun = busy || plan.slips.length === 0;
  const unrefined = plan.slips.filter((s) => !s.refined).map((s) => s.photo);

  return (
    <main>
      <h1>Conjunto C (sintético)</h1>
      <p>
        {SET_C_SLIPS} tiras de {SET_C_BOX_COUNT} casilleros enteros, ticket <code>{SET_C_TICKET_ID}</code>, con cifras sueltas
        de EMNIST (de miles de escritores de NIST SD19) compuestas por código sobre la tira impresa: no es letra de chicos y
        no hay fracciones, decimales ni palabras. Con la semilla, la página elige los números (de 1 a 3 cifras, cerca del
        10 % de los casilleros en blanco) y una muestra de EMNIST para cada cifra; dibuja cada foto en memoria a{' '}
        {SET_C_PX_PER_MM} px/mm, con perspectiva de hasta {MAX_TILT_DEG}°, desenfoque, ruido, un degradé de luz y JPEG al
        85 %, y la pasa por el mismo lote que <code>/lab/slip</code>: QR, enderezado y refinado con los bordes impresos.
        Ninguna foto se guarda. EMNIST se lee de <code>eval/private/C/</code>, que solo sirve el servidor de desarrollo.
      </p>
      <p>
        <label>
          Semilla{' '}
          <input
            type="number"
            value={seed}
            onChange={(e) => setSeed(Math.trunc(Number(e.target.value)) || 0)}
            disabled={items.length > 0 || busy}
            style={{ width: '8rem' }}
          />
        </label>{' '}
        <button type="button" onClick={() => void onGenerate()} disabled={items.length > 0 || busy}>
          Generar las {SET_C_SLIPS} fotos
        </button>{' '}
        <button type="button" onClick={() => downloadBatch(records, seed)} disabled={items.length === 0 || generating !== ''}>
          Descargar JSON del lote
        </button>{' '}
        <button
          type="button"
          onClick={() => {
            setItems([]);
            setSlips([]);
            setRecord(null);
            setNotice('');
          }}
          disabled={items.length === 0 || busy}
        >
          Quitar todas
        </button>{' '}
        {generating}
      </p>
      {notice && <p role="alert">{notice}</p>}
      {items.length > 0 && <BatchTable items={items} />}

      <h2>Lectura</h2>
      <p>
        {plan.slips.length} tira(s) para leer con <code>refined</code>.
        {unrefined.length > 0 && <> Sin refinar (se leen con la homografía de los QR): {unrefined.join(' · ')}.</>}
        {plan.skipped.length > 0 && <> Quedan afuera: {plan.skipped.map((s) => `${s.photo} (${s.reason})`).join(' · ')}.</>}
      </p>
      <p>
        Cada casillero se resuelve con las reglas del producto: un recorte marcado (<code>cropFlags</code> de{' '}
        <code>refined</code>) va a revisión, y un par del mismo modelo no se acepta solo. Después de cada tira, el avance se
        guarda en este navegador (<code>localStorage</code>, <code>{progressKey('C', '<receta>')}</code>). «Continuar la
        corrida guardada» lo lee (o lee el JSON elegido) si es de la misma semilla, saltea sus fotos con las mismas receta,
        modelos y pausa, y al terminar baja el registro unido. «Correr» empieza de cero: si hay un avance guardado con
        filas para esa receta, lo baja antes de pisarlo. Una corrida que se corta porque Gemini Nano dejó de responder se
        baja sola.
      </p>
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
      {record && <p>Corrida del conjunto C con la semilla <code>{record.seed}</code>.</p>}
      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Informe del conjunto C</h2>
      <p>
        Con las dos corridas de la misma semilla, la local y la de nube: las tres composiciones (local con Nano y Nano,
        local con la lectura 2 en la nube, y nube), contadas por fila y por casillero, con desgloses por cifras y por ajuste
        del recorte. Baja <code>C-report-&lt;fecha&gt;.json</code> y <code>.md</code>; no necesita EMNIST.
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
          Informe del conjunto C
        </button>{' '}
        {reportNotice}
      </p>

      <h2>Fotos</h2>
      {items.map((item) => (
        <div key={item.record.photo}>
          <BatchCard item={item} />
          <p><BlobImage blob={item.photo} alt={`${item.record.photo} generada`} maxHeight={240} /></p>
        </div>
      ))}
    </main>
  );
}

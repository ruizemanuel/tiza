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
/** Where the development server serves `eval/private/C/`. */
const EMNIST_URL = '/__private/C/';
const MISSING_TEXT =
  `The EMNIST files are missing in eval/private/C/: ${EMNIST_FILES.images} and ${EMNIST_FILES.labels}. They are downloaded from ` +
  'https://biometrics.nist.gov/cs_links/EMNIST/gzip.zip (see "Set C" in eval/README.md).';
const SAVE_FAILED_TEXT = 'Could not save the progress: download what is done';
const STOPPED_TEXT =
  'Gemini Nano stopped responding: reload the tab, generate the photos with the same seed and continue the saved run';

/** A generated photo with what the batch gave. The photo stays in memory to view it; it is not saved anywhere. */
interface Item extends BatchItem { photo: Blob }

interface RunRecord extends SetCRunRecord, SavedRunRecord {
  set: 'C';
  images: typeof READER_IMAGES;
  photos: string[];
  readWithQrHomography: string[]; // photos that were not refined: their crops came from the QR homography
  skipped: { photo: string; reason: string }[];
}

type Prep =
  | { state: 'idle' }
  | { state: 'running'; fraction: number }
  | { state: 'done'; ms: number }
  | { state: 'error'; message: string };

// The clock and the timers live outside the component: only the event handlers use them.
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

/** An uncompressed EMNIST file, or null if the server does not have it. */
async function fetchGz(name: string): Promise<Uint8Array | null> {
  const res = await fetch(`${EMNIST_URL}${name}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return gunzip(new Uint8Array(await res.arrayBuffer()));
}

/** The EMNIST samples from `eval/private/C/`, or null if either of the two files is missing. */
async function loadDigits(): Promise<DigitSource | null> {
  const [images, labels] = await Promise.all([fetchGz(EMNIST_FILES.images), fetchGz(EMNIST_FILES.labels)]);
  return images && labels ? digitSource(parseIdx(images), parseIdx(labels)) : null;
}

/** Why a record cannot be continued with the photos of the page, or null if it can. */
function resumeProblem(saved: unknown, seed: number): string | null {
  const r = saved as Partial<RunRecord> | null;
  const isRun = typeof r === 'object' && r !== null && (r.recipe === 'local' || r.recipe === 'cloud') &&
    [r.rows, r.failures, r.photos, r.readWithQrHomography].every(Array.isArray) && typeof r.calls === 'number' &&
    [r.cropFlags, r.boxFit].every((x) => typeof x === 'object' && x !== null);
  if (!isRun) return 'it is not the JSON of a /lab/set-c run';
  if (r.set !== 'C') return `it is of set ${r.set}`;
  if (r.seed !== seed) return `it is of seed ${r.seed} and the photos were generated with ${seed}`;
  if (r.rectification !== 'refined' || r.boxCount !== SET_C_BOX_COUNT) {
    return `it was read with ${r.rectification} and slips of ${r.boxCount} boxes; the page reads refined and ${SET_C_BOX_COUNT}`;
  }
  return null;
}

function union(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

/**
 * /lab/set-c: set C, synthetic. With a seed, it chooses the numbers and the EMNIST samples (planSetC), generates the 40
 * photos in memory (renderSetCPhoto), passes them through the same batch as the batch mode of /lab/slip (processPhoto:
 * straighten and refine) and runs the recipes over the refined crops with runSaved, which saves the progress slip by
 * slip and can be continued, like set B. With the two runs, its report (setCReport). No image is saved.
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
  // A single client for the page, as in /lab/slip: "Prepare local model" and the runs share it.
  const clientRef = useRef<ModelClient | null>(null);
  // EMNIST is loaded once, when the first photos are generated.
  const digitsRef = useRef<DigitSource | null>(null);

  const records = items.map((i) => i.record);
  const plan = planRun(records, expectedFromSetC(slips), SET_C_BOX_COUNT, 'refined');
  // planRun leaves out the photos without the refined version.
  const imagesByPhoto = new Map(items.flatMap((i) => (i.images?.refined ? [[i.record.photo, i.images.refined] as const] : [])));
  const fitByPhoto = new Map(items.map((i) => [i.record.photo, i.record.refined?.boxFit ?? []]));
  const images = new Map<string, Blob>();
  for (const s of plan.slips) s.boxes.forEach((b, k) => images.set(`${s.photo}/${b.id}`, imagesByPhoto.get(s.photo)!.boxes[k]));

  async function onGenerate() {
    setNotice('');
    try {
      if (!digitsRef.current) {
        setGenerating('Loading EMNIST…');
        digitsRef.current = await loadDigits();
      }
      const digits = digitsRef.current;
      if (!digits) {
        setNotice(MISSING_TEXT);
        return;
      }
      const planned = planSetC(seed, digits.labels);
      setSlips(planned);
      // One photo at a time: each one takes some tens of MB in memory while it is generated and processed.
      for (const [i, slip] of planned.entries()) {
        const name = setCPhotoName(slip.seat);
        setGenerating(`Generating and processing ${i + 1}/${planned.length}: ${name}…`);
        const photo = await renderSetCPhoto(slip, digits, seed);
        const item = await processPhoto(photo, name, SET_C_BOX_COUNT);
        setItems((xs) => [...xs, { ...item, photo }]);
      }
    } catch (e) {
      setNotice(`Could not generate the photos: ${describe(e)}`);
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
   * Runs the reading of the batch slips with runSaved, like the batch mode of /lab/slip. With `saved`, it continues
   * that run (of the same seed) with its recipe, tiebreak, models, pause and device: it skips its photos, and at the
   * end downloads the merged record. The progress is saved in localStorage (progressKey) after each slip; a new run
   * first downloads the saved progress it is about to overwrite, and one cut short because Gemini Nano stopped
   * responding downloads itself.
   */
  async function startRun(saved: RunRecord | null) {
    const { recipe, arbiter, models, pauseS, device } = saved ?? settings;
    const benchSlips = plan.slips.map((s) => toBenchSlip(s, imagesByPhoto.get(s.photo)!));
    const photos = plan.slips.map((s) => s.photo);
    const readWithQrHomography = plan.slips.filter((s) => !s.refined).map((s) => s.photo);
    const cropFlags = Object.fromEntries(plan.slips.map((s) => [s.photo, s.cropFlags]));
    const boxFit = Object.fromEntries(plan.slips.map((s) => [s.photo, fitByPhoto.get(s.photo) ?? []]));
    // The photos already read keep the flags and the fit they were read with; the others, those of this batch.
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
    else setResumeNotice(`Cannot continue that run: ${problem}.`);
  }

  function onResume() {
    const saved = loadProgress('C', settings.recipe);
    if (saved === null) setResumeNotice(`There is no saved run of C with recipe ${settings.recipe} in this browser: choose its JSON.`);
    else resumeFrom(saved);
  }

  async function onResumeFile(file: File) {
    try {
      resumeFrom(JSON.parse(await file.text()));
    } catch (e) {
      setResumeNotice(`${file.name}: ${describe(e)}`);
    }
  }

  /** The report with the two chosen runs: a JSON and its Markdown. */
  async function onReport() {
    const { local, cloud } = reportRuns;
    if (!local || !cloud) return;
    try {
      const [localRun, cloudRun] = await Promise.all([local, cloud].map(async (f) => JSON.parse(await f.text()) as SetCRunRecord));
      const report = setCReport({ local: localRun, cloud: cloudRun });
      const name = `C-report-${localDate(new Date())}`;
      downloadJson(`${name}.json`, report);
      downloadText(`${name}.md`, setCMarkdown(report), 'text/markdown');
      setReportNotice(`Downloaded ${name}.json and ${name}.md.`);
    } catch (e) {
      setReportNotice(`Could not build the report: ${describe(e)}`);
    }
  }

  const busy = running || prep.state === 'running' || generating !== '';
  const cannotRun = busy || plan.slips.length === 0;
  const unrefined = plan.slips.filter((s) => !s.refined).map((s) => s.photo);

  return (
    <main>
      <h1>Set C (synthetic)</h1>
      <p>
        {SET_C_SLIPS} slips of {SET_C_BOX_COUNT} integer boxes, ticket <code>{SET_C_TICKET_ID}</code>, with single digits
        from EMNIST (from thousands of NIST SD19 writers) composed by code on the printed slip: it is not children's
        handwriting and there are no fractions, decimals or words. With the seed, the page chooses the numbers (of 1 to 3
        digits, about 10 % of the boxes blank) and an EMNIST sample for each digit; it draws each photo in memory at{' '}
        {SET_C_PX_PER_MM} px/mm, with perspective of up to {MAX_TILT_DEG}°, blur, noise, a light gradient and JPEG at
        85 %, and passes it through the same batch as <code>/lab/slip</code>: QR, straightening and refining with the
        printed edges. No photo is saved. EMNIST is read from <code>eval/private/C/</code>, which only the development
        server serves.
      </p>
      <p>
        <label>
          Seed{' '}
          <input
            type="number"
            value={seed}
            onChange={(e) => setSeed(Math.trunc(Number(e.target.value)) || 0)}
            disabled={items.length > 0 || busy}
            style={{ width: '8rem' }}
          />
        </label>{' '}
        <button type="button" onClick={() => void onGenerate()} disabled={items.length > 0 || busy}>
          Generate the {SET_C_SLIPS} photos
        </button>{' '}
        <button type="button" onClick={() => downloadBatch(records, seed)} disabled={items.length === 0 || generating !== ''}>
          Download batch JSON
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
          Remove all
        </button>{' '}
        {generating}
      </p>
      {notice && <p role="alert">{notice}</p>}
      {items.length > 0 && <BatchTable items={items} />}

      <h2>Reading</h2>
      <p>
        {plan.slips.length} slip(s) to read with <code>refined</code>.
        {unrefined.length > 0 && <> Not refined (read with the QR homography): {unrefined.join(' · ')}.</>}
        {plan.skipped.length > 0 && <> Left out: {plan.skipped.map((s) => `${s.photo} (${s.reason})`).join(' · ')}.</>}
      </p>
      <p>
        Each box is resolved with the product rules: a flagged crop (<code>cropFlags</code> of{' '}
        <code>refined</code>) goes to review, and a pair from the same model is not accepted on its own. After each slip,
        the progress is saved in this browser (<code>localStorage</code>, <code>{progressKey('C', '<recipe>')}</code>).
        "Continue the saved run" reads it (or reads the chosen JSON) if it is of the same seed, skips its photos with the
        same recipe, models and pause, and at the end downloads the merged record. "Run" starts from scratch: if there is
        saved progress with rows for that recipe, it downloads it before overwriting it. A run that is cut short because
        Gemini Nano stopped responding downloads itself.
      </p>
      <fieldset disabled={running}>
        <legend>Run</legend>
        <RunSettings value={settings} onChange={setSettings} />
      </fieldset>
      <p>
        <button type="button" onClick={() => void onPrepare()} disabled={busy}>Prepare local model</button>{' '}
        {prep.state === 'running' && `Preparing… ${Math.round(prep.fraction * 100)}%`}
        {prep.state === 'done' && `Local model ready (${Math.round(prep.ms)} ms).`}
        {prep.state === 'error' && <span role="alert">Error: {prep.message}</span>}
      </p>
      <p>
        <button type="button" onClick={() => void startRun(null)} disabled={cannotRun}>
          Run
        </button>{' '}
        <button type="button" onClick={onResume} disabled={cannotRun}>
          Continue the saved run
        </button>{' '}
        <label>
          or the one from a JSON{' '}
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
          Download run JSON
        </button>{' '}
        {progress}
      </p>
      {resumeNotice && <p role="alert">{resumeNotice}</p>}
      {record?.stopped === 'device_timeouts' && <p role="alert">{STOPPED_TEXT}</p>}
      {saveFailed && record && (
        <p role="alert">
          {SAVE_FAILED_TEXT}{' '}
          <button type="button" onClick={() => downloadJson(runFileName(record), record)}>Download what is done</button>
        </p>
      )}
      {record && <p>Run of set C with seed <code>{record.seed}</code>.</p>}
      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Set C report</h2>
      <p>
        With the two runs of the same seed, the local one and the cloud one: the three compositions (local with Nano and
        Nano, local with reading 2 in the cloud, and cloud), counted per row and per box, with breakdowns by digits and by
        crop fit. Downloads <code>C-report-&lt;date&gt;.json</code> and <code>.md</code>; it does not need EMNIST.
      </p>
      <p>
        {(['local', 'cloud'] as const).map((recipe) => (
          <label key={recipe} style={{ marginRight: '1rem' }}>
            {recipe === 'local' ? 'Local' : 'Cloud'} run{' '}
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
          Set C report
        </button>{' '}
        {reportNotice}
      </p>

      <h2>Photos</h2>
      {items.map((item) => (
        <div key={item.record.photo}>
          <BatchCard item={item} />
          <p><BlobImage blob={item.photo} alt={`${item.record.photo} generated`} maxHeight={240} /></p>
        </div>
      ))}
    </main>
  );
}

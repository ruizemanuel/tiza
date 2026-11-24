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

// The same values as /lab/print: from 3 to maxBoxes boxes.
const MIN_BOXES = 3;
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - MIN_BOXES + 1 }, (_, i) => MIN_BOXES + i);
/** What it is read against: R2, or set B with its protocol as the file of what is expected. */
type SetId = 'R2' | 'B';
const SET_B_EXPECTED = expectedFromProtocol(setBProtocol);
const EXPECTED: Record<SetId, { file: ExpectedFile; source: string }> = {
  R2: { file: r2Expected, source: 'eval/sets/R2/expected.json' },
  B: { file: SET_B_EXPECTED, source: 'eval/sets/B/protocol.json' },
};
const PROBLEMS: Record<SetId, string[]> = { R2: expectedProblems(r2Expected), B: expectedProblems(SET_B_EXPECTED) };
// The batch and the iOS parity of the set B report (the same files as the imports above).
const LOTE_FILE = 'DB-crops-web-lote-2026-11-21.json';
const PARITY_FILE = 'DB-crops-ios-parity-2026-11-22.json';
const SAVE_FAILED_TEXT = 'Could not save the progress: download what is done';
const STOPPED_TEXT = 'Gemini Nano stopped responding: reload the tab and continue the saved run';
const EDGES = ['left', 'right', 'top', 'bottom'] as const;
const SIDE_NAMES: Record<keyof CropIntrusion, string> = { left: 'left', right: 'right', top: 'top', bottom: 'bottom' };
const RED: CSSProperties = { color: '#c62828', fontWeight: 'bold' };

interface RunRecord extends SavedRunRecord {
  set: SetId;
  boxCount: number;
  images: typeof READER_IMAGES;
  rectification: Rectification; // the version of the crops and the view that were read
  cropFlags: Record<string, boolean[]>; // per photo, the review flags with which each box was resolved
  photos: string[];
  readWithQrHomography: string[]; // photos whose crops came from the QR homography: all of them with raw; with refined, those that were not refined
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

function downloadBatch(records: BatchPhoto[], boxCount: number): void {
  const now = new Date();
  downloadJson(`lote-${localStamp(now)}.json`, batchFile(records, boxCount, now.toISOString()));
}

/** Why a record cannot be continued with what the page has chosen, or null if it can. */
function resumeProblem(saved: unknown, set: SetId, version: Rectification, boxCount: number): string | null {
  const r = saved as Partial<RunRecord> | null;
  const isRun = typeof r === 'object' && r !== null && (r.recipe === 'local' || r.recipe === 'cloud') &&
    [r.rows, r.failures, r.photos, r.readWithQrHomography].every(Array.isArray) && typeof r.calls === 'number' &&
    typeof r.cropFlags === 'object' && r.cropFlags !== null;
  if (!isRun) return 'it is not the JSON of a batch mode run';
  if (r.set !== set) return `it is of set ${r.set} and the page reads against ${set}`;
  if (r.rectification !== version) return `it was read with ${r.rectification} and the page reads with ${version}`;
  if (r.boxCount !== boxCount) return `it is of slips of ${r.boxCount} boxes and the page has ${boxCount}`;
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

/** With `digits` decimals; without the "-0.00" of a value that rounds to zero. */
function mm(v: number | null, digits = 2): string {
  if (v === null) return '–';
  const text = v.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}

/** In red what does not meet R2: more than R2_MAX_EDGE_OFFSET_MM, or not measured. */
function edgeStyle(v: number | null): CSSProperties | undefined {
  return v === null || Math.abs(v) > R2_MAX_EDGE_OFFSET_MM ? RED : undefined;
}

/** In red a crop with a printed border inside, or without the check. */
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
    ? `yes · ${r.vertices} vertices (${r.rejected} rejected) in boxes ${r.boxesUsed.join(', ')} · RMS ${mm(r.residualMm, 3)} mm`
    : `no (pass ${r.pass}): ${REFINE_REASONS[r.reason]} · ${r.vertices} vertices in boxes ${r.boxesUsed.join(', ') || '–'}`;
}

function SeatCheck({ r }: { r: BatchPhoto }) {
  if (r.seatMatchesName === null) return <>{r.nameSeat === null ? ' (the name has no seat)' : ''}</>;
  return r.seatMatchesName ? <> (= name)</> : <strong style={{ color: '#c62828' }}> (the name says {r.nameSeat})</strong>;
}

/** The three cells of a version in the table: the worst edge, the edges without a stroke and the crops with a border inside. */
function VersionCells({ v }: { v: VersionRecord | null }) {
  if (v === null) return <><td>–</td><td>–</td><td>–</td></>;
  return (
    <>
      <td style={edgeStyle(v.maxEdgeOffsetMm)}>
        {mm(v.maxEdgeOffsetMm)}
        {v.maxEdgeOffsetMm === null && v.maxMeasuredEdgeOffsetMm !== null && <> (measured: {mm(v.maxMeasuredEdgeOffsetMm)})</>}
      </td>
      <td>{v.missingEdges ?? '–'}</td>
      <td style={intrusionStyle(v.cropsWithIntrusion)}>{v.cropsWithIntrusion ?? '–'}</td>
    </>
  );
}

/** The batch table: per photo, the straightening and what was measured in each version. */
export function BatchTable({ items }: { items: BatchItem[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th colSpan={5} />
          <th colSpan={3}>raw (QR)</th>
          <th colSpan={6}>refined (printed edges)</th>
        </tr>
        <tr>
          <th>Photo</th><th>Result</th><th>No.</th><th>px/mm</th><th>QR residual (mm)</th>
          <th>Max edge (mm)</th><th>No stroke</th><th>Crops with border</th>
          <th>Refined</th><th>Max edge (mm)</th><th>No stroke</th><th>Crops with border</th>
          <th>By its edges</th><th>To review</th>
        </tr>
      </thead>
      <tbody>
        {items.map(({ record: r }) => (
          <tr key={r.photo}>
            <td>{r.photo}</td>
            <td>
              {r.ok ? 'straightened' : r.reason !== null ? `${r.reason}: ${RECTIFY_REASONS[r.reason]}` : ''}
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
                  ? `yes (${r.refined.refinement.vertices} v., ${r.refined.refinement.rejected} rej., RMS ${mm(r.refined.refinement.residualMm, 3)})`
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
      <thead><tr><th>Box</th><th>left</th><th>right</th><th>top</th><th>bottom</th></tr></thead>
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
 * A version of the photo: what was measured, the edges per box, the crops with their sides with a border (and in the
 * refined one, where each came from and whether it goes to review) and the view.
 */
function VersionSection(
  { title, photo, v, refined, images }:
  { title: string; photo: string; v: VersionRecord; refined?: RefinedRecord; images: SlipImages | null },
) {
  const refinement = refined?.refinement;
  return (
    <div style={{ marginTop: '0.5rem' }}>
      <h4 style={{ margin: '0.5rem 0 0.25rem' }}>{title}</h4>
      {refinement && <p style={{ margin: 0 }}>Refined: <span style={refinement.refined ? undefined : RED}>{refinementText(refinement)}</span></p>}
      <p style={{ margin: 0 }}>
        Printed edges: max <span style={edgeStyle(v.maxEdgeOffsetMm)}>{mm(v.maxEdgeOffsetMm)} mm</span> (limit{' '}
        {R2_MAX_EDGE_OFFSET_MM} mm)
        {v.missingEdges !== null && v.missingEdges > 0 && <> · {v.missingEdges} edge(s) without a stroke, worst measured {mm(v.maxMeasuredEdgeOffsetMm)} mm</>}
        {' '}· crops with a border inside: <span style={intrusionStyle(v.cropsWithIntrusion)}>{v.cropsWithIntrusion ?? 'no check'}</span>
      </p>
      {v.boxEdges && <EdgesTable boxes={v.boxEdges.boxes} />}
      {images && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start', marginTop: '0.5rem' }}>
            {images.boxes.map((b, i) => {
              const sides = v.cropIntrusion ? sidesText(v.cropIntrusion[i]) : '';
              return (
                <figure key={i} style={{ margin: 0 }}>
                  <BlobImage blob={b} alt={`${photo} ${title} box ${i + 1}`} />
                  <figcaption>
                    {i + 1}
                    {refined && <> · {refined.boxFit[i] === 'box' ? 'by its edges' : 'by the slip'}</>}
                    {refined?.cropFlags[i] && <strong style={{ color: '#c62828' }}> · to review</strong>}
                    {sides && <strong style={{ color: '#c62828' }}> · border {sides}</strong>}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          <p><BlobImage blob={images.view} alt={`${photo} ${title} view`} maxHeight={120} /></p>
        </>
      )}
    </div>
  );
}

/** A photo of the batch: what was measured in each version, with its crops and its view. */
export function BatchCard({ item }: { item: BatchItem }) {
  const { record: r, images } = item;
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{r.photo}</h3>
      {failureText(r) && <p role="alert">Error: {failureText(r)}</p>}
      {!r.ok && r.reason !== null && (
        <p role="alert">Reason: <code>{r.reason}</code>, {RECTIFY_REASONS[r.reason]}. {r.qr.length} QR detected.</p>
      )}
      {r.ok && (
        <p>
          Ticket <code>{r.ticketId}</code>, No. {r.seat}<SeatCheck r={r} /> · photo {r.width} x {r.height} px · scale{' '}
          {mm(r.scalePxPerMm)} px/mm · QR residual {mm(r.residualPx)} px
        </p>
      )}
      {r.raw && <VersionSection title="raw (QR homography)" photo={r.photo} v={r.raw} images={images?.raw ?? null} />}
      {r.refined && (
        <VersionSection
          title="refined (homography refined with the printed edges)"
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
 * Batch mode of /lab/slip: several photos, a JSON with what R2 asks per photo in the two versions (QR homography and
 * refined), and a reading run over the chosen version against what R2 or set B expects, with the same controls as
 * /lab/set-a, which is saved slip by slip and can be continued. With the two runs of set B, its report (setBReport).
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
  // A single client for the page, as in /lab/set-a: "Prepare local model" and the runs share it.
  const clientRef = useRef<ModelClient | null>(null);

  const records = items.map((i) => i.record);
  const expected = EXPECTED[setId];
  const problems = PROBLEMS[setId];
  const plan = planRun(records, expected.file, boxCount, version);
  // The images of the chosen version: planRun leaves out the photos without that version.
  const imagesByPhoto = new Map(items.flatMap((i) => {
    const chosen = i.images && (version === 'raw' ? i.images.raw : i.images.refined);
    return chosen ? [[i.record.photo, chosen] as const] : [];
  }));
  const images = new Map<string, Blob>();
  for (const s of plan.slips) s.boxes.forEach((b, k) => images.set(`${s.photo}/${b.id}`, imagesByPhoto.get(s.photo)!.boxes[k]));

  async function onFiles(files: File[]) {
    // The name identifies the photo in the JSON and in the run: it is not repeated.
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
    setNotice(repeated.length > 0 ? `Already in the batch: ${repeated.join(', ')}.` : '');
    // One photo at a time: each one takes up to 48 MiB in memory while it is processed.
    for (const [i, file] of fresh.entries()) {
      setProcessing(`Processing ${i + 1}/${fresh.length}: ${file.name}…`);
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
   * Runs the reading of the plan's slips with runSaved. With `saved`, it continues that run with its recipe, tiebreak,
   * models, pause and device: it skips its sheets, and at the end downloads the merged record. After each slip, and at
   * the end, the record is saved in localStorage (progressKey). A new run first downloads the saved progress it is
   * about to overwrite, if it has rows; one cut short because Gemini Nano stopped responding downloads itself
   * (downloadsAtEnd).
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
        // The photos already read keep the flags they were read with; the others, those of this plan.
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
    else setResumeNotice(`Cannot continue that run: ${problem}.`);
  }

  function onResume() {
    const saved = loadProgress(setId, settings.recipe);
    if (saved === null) setResumeNotice(`There is no saved run of ${setId} with recipe ${settings.recipe} in this browser: choose its JSON.`);
    else resumeFrom(saved);
  }

  async function onResumeFile(file: File) {
    try {
      resumeFrom(JSON.parse(await file.text()));
    } catch (e) {
      setResumeNotice(`${file.name}: ${describe(e)}`);
    }
  }

  /** The set B report with the two chosen runs, the batch and the iOS parity: a JSON and its Markdown. */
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
      setReportNotice(`Downloaded ${name}.json and ${name}.md.`);
    } catch (e) {
      setReportNotice(`Could not build the report: ${describe(e)}`);
    }
  }

  const busy = running || prep.state === 'running' || processing !== '';
  const cannotRun = busy || plan.slips.length === 0 || problems.length > 0;
  const unrefined = plan.slips.filter((s) => !s.refined).map((s) => s.photo);

  return (
    <>
      <p>
        Per photo: QR, straightening, seat (against the one in the name <code>&lt;phone&gt;-&lt;light&gt;-&lt;seat&gt;.jpg</code>)
        and scale; and in the two versions, <code>raw</code> (QR homography) and <code>refined</code> (refined with the
        vertices of the printed boxes), where the printed edges fall (R2 limit: {R2_MAX_EDGE_OFFSET_MM} mm) and which
        crops have a printed edge inside. In <code>refined</code>, also, which boxes were cropped by their measured
        edges and which go to review (<code>cropFlags</code>). The photos are not saved: only the crops and the view as
        JPEG.
      </p>
      <p>
        <label>
          Slip boxes{' '}
          <select value={boxCount} onChange={(e) => setBoxCount(Number(e.target.value))} disabled={items.length > 0 || busy}>
            {COUNTS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>{' '}
        <label>
          Photos{' '}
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
          Download batch JSON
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
          Remove all
        </button>{' '}
        {processing}
      </p>
      {notice && <p role="alert">{notice}</p>}
      {items.length > 0 && <BatchTable items={items} />}

      <h2>Reading against what is expected</h2>
      <p>
        <code>{expected.source}</code>: ticket <code>{expected.file.ticketId}</code>, {expected.file.boxes.length} boxes.{' '}
        {plan.slips.length} slip(s) to read with <code>{version}</code>.
        {version === 'refined' && unrefined.length > 0 && <> Not refined (read with the QR homography): {unrefined.join(' · ')}.</>}
        {plan.skipped.length > 0 && <> Left out: {plan.skipped.map((s) => `${s.photo} (${s.reason})`).join(' · ')}.</>}
      </p>
      <p>
        Each box is resolved with the product rules: a flagged crop (<code>cropFlags</code> of{' '}
        <code>refined</code>; with <code>raw</code>, all of them) goes to review, a <code>word</code> with Nano or a pair
        from the same model are not accepted on their own, and an improper fraction without a whole part (like 81/2) goes
        to review. After each slip, the progress is saved in this browser
        (<code>localStorage</code>, <code>{progressKey('<set>', '<recipe>')}</code>). "Continue the saved run"
        reads it (or reads the chosen JSON), skips its photos with the same recipe, models and pause, and at the end
        downloads the merged record. "Run" starts from scratch: if there is saved progress with rows for that set and
        that recipe, it downloads it before overwriting it. A run that is cut short because Gemini Nano stopped
        responding downloads itself.
      </p>
      {problems.length > 0 && <p role="alert">{expected.source}: {problems.join(' · ')}</p>}
      <fieldset disabled={running}>
        <legend>Run</legend>
        <p>
          <label>
            Expected{' '}
            <select value={setId} onChange={(e) => setSetId(e.target.value as SetId)}>
              <option value="R2">R2 (eval/sets/R2/expected.json)</option>
              <option value="B">B (eval/sets/B/protocol.json)</option>
            </select>
          </label>{' '}
          <label>
            Crops and view that are read{' '}
            <select value={version} onChange={(e) => setVersion(e.target.value as Rectification)}>
              <option value="refined">refined (homography refined with the printed edges)</option>
              <option value="raw">raw (QR homography)</option>
            </select>
          </label>
        </p>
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
      {record && <p>Run of <code>{record.set}</code> with the <code>{record.rectification}</code> crops.</p>}
      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Set B report</h2>
      <p>
        With the two runs of set B, the local one and the cloud one: the three compositions (local with Nano and Nano,
        local with reading 2 in the cloud, and cloud), counted per row and per box, split into <code>medir</code> and{' '}
        <code>ajuste</code>. The batch and the iOS parity come from <code>eval/results/</code> ({LOTE_FILE},{' '}
        {PARITY_FILE}). Downloads <code>B-report-&lt;date&gt;.json</code> and <code>.md</code>.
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
          Set B report
        </button>{' '}
        {reportNotice}
      </p>

      <h2>Photos</h2>
      {items.map((item) => <BatchCard key={item.record.photo} item={item} />)}
    </>
  );
}

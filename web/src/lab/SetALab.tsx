import { useEffect, useRef, useState } from 'react';
import { normalizeAnswer, summarizeRun, type AnswerType, type EquivalenceOptions } from '@tiza/shared';
import expectedJson from '../../../eval/sets/A/expected.json';
import type { ModelClient } from '../ai/modelClient';
import { CLOUD_MODELS } from '../ai/runTask';
import { composeMontage } from '../imaging/montage';
import { fileToPixelBuffer, toJpegBlob } from '../imaging/pixelBuffer';
import { BlobImage, RunRows, RunSettings, RunSummary } from './BenchView';
import { DEFAULT_PAUSE_S, describe, downloadJson, runFileName, type BenchRunRecord, type RunSettingsValue } from './benchRecord';
import { balancedGroups, runBench, type BenchProgress, type BenchSlip } from './runBench';

const LANGUAGE = 'es';
const SLIP_SIZE = 5;
/** The transcription is what is measured: a fraction equivalent to the expected one does not count as a hit. */
const EQUIVALENCE: EquivalenceOptions = { acceptEquivalentFractions: false };
const ANSWER_TYPES: AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];
const CROP_NAME = /(sheet\d+)_(B\d+)\.png$/;
/** Index of `eval/private/`. Only the development server serves it (web/vite.config.ts). */
const PRIVATE_INDEX = '/__private/';

// The public sheet goes into the build; the private one never does: only the development server serves it.
const PUBLIC_CROPS = import.meta.glob<string>('../../../eval/sets/A/crops/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

interface ExpectedBox { id: string; expected: string; type: AnswerType }
interface SheetSource { sheet: string; access: 'public' | 'private'; crops: Map<string, string> }
type Sheet = SheetSource & (
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; slips: BenchSlip[] }
);

interface RunRecord extends BenchRunRecord {
  set: 'A';
}

/** The boxes in scope, in identifier order, and the problems of `expected.json` if there are any. */
function readExpected(): { inScope: ExpectedBox[]; outOfScope: string[]; problems: string[] } {
  const inScope: ExpectedBox[] = [];
  const outOfScope: string[] = [];
  const problems: string[] = [];
  for (const b of expectedJson.boxes) {
    if (!b.inScope) outOfScope.push(b.id);
    else if (!ANSWER_TYPES.includes(b.type as AnswerType)) problems.push(`${b.id}: the type ${b.type} is not one the reader handles`);
    else if (normalizeAnswer(b.type as AnswerType, b.expected).kind === 'invalid') problems.push(`${b.id}: "${b.expected}" does not normalize`);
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

/** Available sheets: the public one always; the private one if the development server gives its index as JSON. */
async function findSheets(): Promise<SheetSource[]> {
  const sources = new Map<string, SheetSource>();
  for (const [path, url] of Object.entries(PUBLIC_CROPS)) addCrop(sources, 'public', path, url);
  try {
    const index: unknown = await (await fetch(PRIVATE_INDEX)).json();
    if (Array.isArray(index)) {
      for (const path of index) {
        if (typeof path === 'string' && path.startsWith('A/crops/')) addCrop(sources, 'private', path, PRIVATE_INDEX + path);
      }
    }
  } catch {
    // Not JSON: published site, or eval/private does not exist. Only the public sheet.
  }
  return [...sources.values()].sort((a, b) => (a.sheet < b.sheet ? -1 : 1));
}

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.blob();
}

/**
 * Balanced virtual slips of up to SLIP_SIZE boxes in scope, in identifier order. Each crop becomes a PixelBuffer; the
 * views come from composeMontage, and views and boxes are encoded with toJpegBlob.
 */
async function buildSlips(source: SheetSource): Promise<BenchSlip[]> {
  const missing = SET_A.inScope.filter((b) => !source.crops.has(b.id)).map((b) => b.id);
  if (missing.length > 0) throw new Error(`missing crops: ${missing.join(', ')}`);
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
      // Crops made by hand from the sheet, without a measured printed border: none goes to review because of that.
      cropFlags: boxes.map(() => false),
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

function SheetSlips({ sheet }: { sheet: Sheet }) {
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{sheet.sheet} ({sheet.access}) · {sheet.crops.size} crops</h3>
      {sheet.state === 'loading' && <p>Building the slips…</p>}
      {sheet.state === 'error' && <p role="alert">Error: {sheet.message}</p>}
      {sheet.state === 'ready' && sheet.slips.map((slip) => (
        <figure key={slip.index} style={{ margin: '0 0 1rem' }}>
          <figcaption>
            Slip {slip.index}: {slip.boxes.map((b) => `${b.id} (${b.type})`).join(' · ')}
          </figcaption>
          <div><BlobImage blob={slip.toRead.boxesView} alt={`${sheet.sheet} slip ${slip.index}, view`} maxHeight={120} /></div>
          <div><BlobImage blob={slip.toRead.boxesViewReversed} alt={`${sheet.sheet} slip ${slip.index}, reversed view`} maxHeight={120} /></div>
        </figure>
      ))}
    </section>
  );
}

type Prep =
  | { state: 'idle' }
  | { state: 'running'; fraction: number }
  | { state: 'done'; ms: number }
  | { state: 'error'; message: string };

/** Set A bench: builds virtual slips with the crops, runs a recipe and summarizes the run. */
export function SetALab() {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [settings, setSettings] = useState<RunSettingsValue>(
    { recipe: 'local', arbiter: false, models: { ...CLOUD_MODELS }, pauseS: DEFAULT_PAUSE_S.local, device: '' });
  const [prep, setPrep] = useState<Prep>({ state: 'idle' });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [record, setRecord] = useState<RunRecord | null>(null);
  // A single client for the page: "Prepare local model" and the runs share its cache of local models
  // and its call queue. Firebase is loaded only when it is used.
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
  // It runs only if all the chosen sheets have their slips built: none is ever skipped silently.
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
    const { recipe, arbiter, models, pauseS, device } = settings;
    const base = {
      set: 'A' as const,
      recipe,
      arbiter,
      models: { ...models },
      equivalence: EQUIVALENCE,
      device: device.trim(),
      startedAt: new Date().toISOString(),
    };
    // The latest that finished: if the run is cut short, the JSON keeps the completed slips and the error.
    let latest: BenchProgress = { rows: [], failures: [], calls: 0, stopped: null };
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
      <h1>Set A</h1>
      <p>
        {SET_A.inScope.length} boxes in scope per sheet, in balanced virtual slips of up to {SLIP_SIZE}, in identifier order.
        Out of scope: {SET_A.outOfScope.join(', ')}. Language <code>{LANGUAGE}</code>.
      </p>
      {SET_A.problems.length > 0 && <p role="alert">expected.json: {SET_A.problems.join(' · ')}</p>}

      <fieldset disabled={running}>
        <legend>Run</legend>
        <p>
          Sheets:{' '}
          {sheets.length === 0 && 'searching…'}
          {sheets.map((s) => (
            <label key={s.sheet} style={{ marginRight: '1rem' }}>
              <input
                type="checkbox"
                checked={isSelected(s.sheet)}
                onChange={(e) => setSelected((x) => ({ ...x, [s.sheet]: e.target.checked }))}
              />{' '}
              {s.sheet} ({s.access}){s.state === 'ready' ? ` · ${s.slips.length} slips` : s.state === 'loading' ? ' · building…' : ' · error'}
            </label>
          ))}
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
        <button
          type="button"
          onClick={() => void onRun()}
          disabled={busy || !canRun || SET_A.problems.length > 0}
        >
          Run
        </button>{' '}
        <button type="button" onClick={() => record && downloadJson(runFileName(record), record)} disabled={running || !record}>
          Download JSON
        </button>{' '}
        {progress}
      </p>

      {record && <RunSummary record={record} />}
      {record && <RunRows record={record} images={images} />}

      <h2>Virtual slips</h2>
      {sheets.map((s) => <SheetSlips key={s.sheet} sheet={s} />)}
    </main>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { LAYOUT_T1, MAX_RESIDUAL_MM, type QrDetection } from '@tiza/shared';
import { detectQrs } from '../imaging/detectQr';
import { fileToPixelBuffer, toImageData, toJpegBlob, type PixelBuffer } from '../imaging/pixelBuffer';
import { rectifyFromDetections, type RectifiedSlip } from '../imaging/rectifySlip';
import { SlipBatch } from './SlipBatch';
import { RECTIFY_REASONS } from './photoBatch';

// The same values as /lab/print: from 3 to maxBoxes boxes.
const MIN_BOXES = 3;
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - MIN_BOXES + 1 }, (_, i) => MIN_BOXES + i);
const PHOTO_DISPLAY_WIDTH = 900;
const CORNER_NAMES = ['TL', 'TR', 'BR', 'BL'];

type Item =
  | { id: number; name: string; state: 'loading' }
  | { id: number; name: string; state: 'error'; message: string }
  | { id: number; name: string; state: 'done'; photo: PixelBuffer; detections: QrDetection[]; detectMs: number };

/** Draws a buffer on a canvas at its size; the CSS shrinks it if it does not fit. */
function BufferCanvas({ buf, label }: { buf: PixelBuffer; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = buf.width;
    canvas.height = buf.height;
    canvas.getContext('2d')?.putImageData(toImageData(buf), 0, 0);
  }, [buf]);
  return <canvas ref={ref} aria-label={label} title={label} style={{ maxWidth: '100%', border: '1px solid #999' }} />;
}

/** The photo, reduced to view it, with the outline of each QR and its corners in the order of the symbol. */
function PhotoWithCorners({ photo, detections }: { photo: PixelBuffer; detections: QrDetection[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const scale = Math.min(1, PHOTO_DISPLAY_WIDTH / photo.width);
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    const full = new OffscreenCanvas(photo.width, photo.height);
    full.getContext('2d')?.putImageData(toImageData(photo), 0, 0);
    ctx.drawImage(full, 0, 0, canvas.width, canvas.height);

    ctx.lineWidth = 2;
    ctx.font = 'bold 14px sans-serif';
    for (const d of detections) {
      const pts = d.corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      ctx.strokeStyle = '#00c853';
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      pts.forEach((p, i) => {
        ctx.fillStyle = i === 0 ? '#d50000' : '#2962ff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillText(CORNER_NAMES[i] ?? String(i), p.x + 6, p.y - 6);
      });
      ctx.fillStyle = '#d50000';
      ctx.fillText(d.text, pts[0].x + 6, pts[0].y + 18);
    }
  }, [photo, detections]);
  return <canvas ref={ref} aria-label="Photo with the detected corners" style={{ maxWidth: '100%' }} />;
}

async function downloadView(slip: RectifiedSlip): Promise<void> {
  const url = URL.createObjectURL(await toJpegBlob(slip.boxesView));
  const a = document.createElement('a');
  a.href = url;
  a.download = `view-${slip.ticketId}-${slip.seat}.jpg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SlipResult({ photo, detections, boxCount }: { photo: PixelBuffer; detections: QrDetection[]; boxCount: number }) {
  const result = useMemo(() => rectifyFromDetections(photo, detections, boxCount), [photo, detections, boxCount]);
  if (!result.ok) {
    return <p role="alert">Reason: <code>{result.reason}</code>, {RECTIFY_REASONS[result.reason]}.</p>;
  }
  const { slip } = result;
  const residualMm = slip.residualPx / slip.scalePxPerMm;
  return (
    <>
      <p>
        Ticket <code>{slip.ticketId}</code>, No. {slip.seat}.
        Residual {slip.residualPx.toFixed(2)} px · scale {slip.scalePxPerMm.toFixed(2)} px/mm ·
        residual {residualMm.toFixed(3)} mm (limit {MAX_RESIDUAL_MM} mm).
      </p>
      <h4>Crops</h4>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {slip.boxes.map((b, i) => (
          <figure key={i} style={{ margin: 0 }}>
            <BufferCanvas buf={b} label={`Box ${i + 1}`} />
            <figcaption>
              {i + 1} · {b.width} x {b.height} · {slip.boxFit[i] === 'box' ? 'by its edges' : 'by the slip'}
              {slip.cropFlags[i] && <strong style={{ color: '#c62828' }}> · to review</strong>}
            </figcaption>
          </figure>
        ))}
      </div>
      <h4>Boxes view ({slip.boxesView.width} x {slip.boxesView.height})</h4>
      <BufferCanvas buf={slip.boxesView} label="Boxes view" />
      <p>
        <button type="button" onClick={() => void downloadView(slip)}>Download view (JPEG)</button>
      </p>
    </>
  );
}

function ItemCard({ item, boxCount }: { item: Item; boxCount: number }) {
  return (
    <section style={{ borderTop: '1px solid #999', marginTop: '1rem' }}>
      <h3>{item.name}</h3>
      {item.state === 'loading' && <p>Reading the photo…</p>}
      {item.state === 'error' && <p role="alert">Error: {item.message}</p>}
      {item.state === 'done' && (
        <>
          <p>
            Photo of {item.photo.width} x {item.photo.height} px · {item.detections.length} QR detected in{' '}
            {Math.round(item.detectMs)} ms.
          </p>
          <PhotoWithCorners photo={item.photo} detections={item.detections} />
          <ul>
            {item.detections.map((d, i) => (
              <li key={i}>
                <code>{d.text}</code>:{' '}
                {d.corners.map((p, j) => `${CORNER_NAMES[j] ?? j} (${p.x.toFixed(0)}, ${p.y.toFixed(0)})`).join(' · ')}
              </li>
            ))}
          </ul>
          <SlipResult photo={item.photo} detections={item.detections} boxCount={boxCount} />
        </>
      )}
    </section>
  );
}

/** Detail mode: detects the QR codes, straightens the slip and shows the corners, the crops and the view. */
function SlipDetail() {
  const [boxCount, setBoxCount] = useState<number>(LAYOUT_T1.maxBoxes);
  const [items, setItems] = useState<Item[]>([]);
  const nextId = useRef(0);

  const setItem = (item: Item) => setItems((xs) => xs.map((x) => (x.id === item.id ? item : x)));

  async function onFiles(files: File[]) {
    const queued = files.map((file) => ({ id: nextId.current++, name: file.name, file }));
    setItems((xs) => [...xs, ...queued.map(({ id, name }) => ({ id, name, state: 'loading' as const }))]);
    // One photo at a time: each one takes up to 48 MiB in memory.
    for (const { id, name, file } of queued) {
      try {
        const photo = await fileToPixelBuffer(file);
        const t0 = performance.now();
        const detections = await detectQrs(photo);
        setItem({ id, name, state: 'done', photo, detections, detectMs: performance.now() - t0 });
      } catch (e) {
        setItem({ id, name, state: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  return (
    <>
      <p>
        For each photo: the corners of each QR (red, TL of the symbol), the reason if it fails, the crops of the
        boxes and the boxes view.
      </p>
      <p>
        <label>
          Slip boxes{' '}
          <select value={boxCount} onChange={(e) => setBoxCount(Number(e.target.value))}>
            {COUNTS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </p>
      <p>
        <label>
          Photos{' '}
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void onFiles(files);
            }}
          />
        </label>{' '}
        <button type="button" onClick={() => setItems([])} disabled={items.length === 0}>Remove all</button>
      </p>
      {items.map((item) => <ItemCard key={item.id} item={item} boxCount={boxCount} />)}
    </>
  );
}

type Mode = 'detail' | 'batch';

/** Uploads slip photos. Detail: one by one, with the corners. Batch: the R2 JSON and the reading run. */
export function SlipLab() {
  const [mode, setMode] = useState<Mode>('detail');
  return (
    <main>
      <h1>Straighten slips</h1>
      <p>
        Mode:{' '}
        {(['detail', 'batch'] as const).map((m) => (
          <label key={m} style={{ marginRight: '1rem' }}>
            <input type="radio" name="slip-mode" checked={mode === m} onChange={() => setMode(m)} />{' '}
            {m === 'detail' ? 'detail' : 'batch'}
          </label>
        ))}
      </p>
      {/* Both modes stay mounted: switching mode does not lose the uploaded photos. */}
      <div hidden={mode !== 'detail'}><SlipDetail /></div>
      <div hidden={mode !== 'batch'}><SlipBatch /></div>
    </main>
  );
}

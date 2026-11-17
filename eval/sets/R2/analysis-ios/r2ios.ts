// Builds the iOS R2 and R12 files (task 11, step 6) from what TizaLab measured on the iPhone and from visionqr's output.
//
//   node r2ios.mjs <TizaLab export.json> <visionqr.json> <rgba-dir> <expected.json> <R2 out.json> <R12 out.json>
//
// R2: for each photo, TizaLab's E6 row as exported. The QR corners from visionqr (the same Vision call as E6) go through
// `matchSlip` from @tiza/shared; `sameFitAsDevice` says whether that fit gives the residual and scale E6 reported, to
// the 3 decimals of its detail. With that homography, `measureBoxEdges` from the web (the detector of the web batch)
// measures the printed box edges against LAYOUT_T1, and `cropBorderIntrusion` checks the five crops E6 saved.
// R12: each E7 row (Vision OCR of one crop on the iPhone), normalized with `normalizeAnswer` and compared with
// expected.json like `summarizeRun` does, with equivalent fractions not accepted.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LAYOUT_T1,
  boxesViewRect,
  matchSlip,
  matchesKey,
  normalizeAnswer,
  type AnswerType,
  type Normalized,
  type QrDetection,
} from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges } from '../../../../web/src/imaging/boxEdges';
import type { PixelBuffer } from '../../../../web/src/imaging/pixelBuffer';
import { photoScaleAt } from '../../../../web/src/imaging/warp';

const MAX_EDGE_OFFSET_MM = 1.0; // R2_MAX_EDGE_OFFSET_MM in web/src/lab/photoBatch.ts
const BOX_COUNT = 5;
const EQUIVALENCE = { acceptEquivalentFractions: false };

interface Row { id: string; ok: boolean; ms: number | null; detail: string; output: string | null }
interface Export { exportedAt: string; device: string; os: string; app: string; firebaseSDK: string; results: Row[] }
interface VisionPhoto { photo: string; width: number; height: number; exifOrientation: number; detections: { text: string; corners: number[][] }[] }
interface Expected { ticketId: string; boxes: { id: string; seat: number; n: number; expected: string; type: AnswerType }[] }

const [exportPath, visionPath, rgbaDir, expectedPath, r2Out, r12Out] = process.argv.slice(2);
const exp: Export = JSON.parse(readFileSync(exportPath, 'utf8'));
const vision: VisionPhoto[] = JSON.parse(readFileSync(visionPath, 'utf8'));
const expected: Expected = JSON.parse(readFileSync(expectedPath, 'utf8'));
const rows = new Map(exp.results.map((r) => [r.id, r]));

function readRGBA(path: string): PixelBuffer {
  const buf = readFileSync(path);
  const width = buf.readUInt32LE(0);
  const height = buf.readUInt32LE(4);
  return { width, height, data: new Uint8ClampedArray(buf.buffer, buf.byteOffset + 8, width * height * 4) };
}

/** `name=value` from a TizaLab detail, or null. */
function field(detail: string, name: string): string | null {
  const m = new RegExp(`(?:^|; )${name}=([^;]*)`).exec(detail);
  return m ? m[1] : null;
}

const seatFromName = (name: string) => {
  const m = /-([1-9][0-9]?)\.[A-Za-z0-9]+$/.exec(name);
  return m ? Number(m[1]) : null;
};
const round = (v: number, digits: number) => Number(v.toFixed(digits));

// ---------- R2 ----------

const photos = vision.map((v) => {
  const label = v.photo.replace(/\.[^.]+$/, '');
  const e6 = rows.get(`E6-${label}`) ?? null;
  const nameSeat = seatFromName(v.photo);
  const deviceSeat = e6 ? Number(field(e6.detail, 'seat')) : null;
  const deviceResidual = e6 ? Number(field(e6.detail, 'residualPx')) : null;
  const deviceScale = e6 ? Number(field(e6.detail, 'scale')?.replace(' px/mm', '')) : null;
  const detections: QrDetection[] = v.detections.map((d) => ({ text: d.text, corners: d.corners.map(([x, y]) => ({ x, y })) }));
  const match = matchSlip(LAYOUT_T1, detections);
  const base = {
    photo: v.photo, width: v.width, height: v.height, exifOrientation: v.exifOrientation, device: e6,
    ok: e6?.ok === true, ticketId: e6 ? field(e6.detail, 'ticket') : null, seat: deviceSeat, nameSeat,
    seatMatchesName: e6?.ok === true ? deviceSeat === nameSeat : null, qr: v.detections,
  };
  if (!match.ok) return { ...base, macFit: { ok: false, reason: match.reason } };
  const h = match.slip.slipToImage;
  const scale = photoScaleAt(h, boxesViewRect(LAYOUT_T1, BOX_COUNT));
  const sameFitAsDevice = deviceResidual !== null && deviceScale !== null
    && round(match.slip.residualPx, 3) === deviceResidual && round(scale, 3) === deviceScale && match.slip.seat === deviceSeat;
  const edges = measureBoxEdges(readRGBA(join(rgbaDir, `${label}.rgba`)), h, BOX_COUNT);
  const cropIntrusion = Array.from({ length: BOX_COUNT }, (_, k) => cropBorderIntrusion(readRGBA(join(rgbaDir, `${label}-box-${k + 1}.rgba`))));
  return {
    ...base,
    macFit: { ok: true, residualPx: match.slip.residualPx, scalePxPerMm: scale, sameFitAsDevice, slipToImage: h },
    boxEdges: edges,
    maxEdgeOffsetMm: edges.maxAbsMm,
    maxMeasuredEdgeOffsetMm: edges.maxMeasuredAbsMm,
    missingEdges: edges.missing,
    cropIntrusion,
    cropsWithIntrusion: cropIntrusion.filter((c) => c.left || c.right || c.top || c.bottom).length,
  };
});

// Edges count only where the Mac's fit is the iPhone's; the crops are the iPhone's own, so intrusion counts every photo.
const rectified = photos.filter((p) => p.ok && 'boxEdges' in p);
const fitted = rectified.filter((p) => p.macFit.ok && p.macFit.sameFitAsDevice);
const measured = fitted.map((p) => p.maxMeasuredEdgeOffsetMm).filter((v): v is number => v !== null);
const r2 = {
  kind: 'slip-batch-ios',
  layoutId: 'T1',
  boxCount: BOX_COUNT,
  createdAt: new Date().toISOString(),
  device: { device: exp.device, os: exp.os, app: exp.app, exportedAt: exp.exportedAt },
  maxEdgeOffsetLimitMm: MAX_EDGE_OFFSET_MM,
  method: {
    rectify: 'TizaLab E6 on the iPhone: Vision QR (VNDetectBarcodesRequest, orientation .up, EXIF ignored), TizaCore matchSlip, crops at 10 px/mm with cropInset 1.5 mm',
    edges: 'on the Mac: the same Vision call (visionqr.swift), matchSlip from @tiza/shared, then measureBoxEdges from web/src/imaging/boxEdges.ts on the photo decoded by ImageIO. The summary counts only photos whose Mac fit gives the residual, scale and seat E6 reported (sameFitAsDevice); any other photo keeps the numbers of the Mac fit in its record',
    intrusion: 'cropBorderIntrusion from web/src/imaging/boxEdges.ts on the PNG crops E6 saved on the iPhone',
    refined: 'not implemented on iOS',
  },
  summary: {
    photos: photos.length,
    rectified: photos.filter((p) => p.ok).length,
    seatMatchesName: photos.filter((p) => p.seatMatchesName === true).length,
    sameFitAsDevice: fitted.length,
    notSameFitAsDevice: rectified.filter((p) => !fitted.includes(p)).map((p) => p.photo),
    // From here to worstEdgeOffsetMm, only the photos with sameFitAsDevice.
    photosWithinEdgeLimit: fitted.filter((p) => p.maxEdgeOffsetMm !== null && p.maxEdgeOffsetMm <= MAX_EDGE_OFFSET_MM).length,
    photosWithMeasuredEdgesWithinLimit: fitted.filter((p) => p.maxMeasuredEdgeOffsetMm !== null && p.maxMeasuredEdgeOffsetMm <= MAX_EDGE_OFFSET_MM).length,
    photosWithMissingEdges: fitted.filter((p) => p.missingEdges > 0).length,
    missingEdges: fitted.reduce((s, p) => s + p.missingEdges, 0),
    worstEdgeOffsetMm: measured.length === 0 ? null : Math.max(...measured),
    // Every rectified photo: the crops are the ones E6 saved on the iPhone.
    photosWithIntrusion: rectified.filter((p) => p.cropsWithIntrusion > 0).length,
    cropsWithIntrusion: rectified.reduce((s, p) => s + p.cropsWithIntrusion, 0),
  },
  photos,
};

// ---------- R12 ----------

function isCorrect(type: AnswerType, got: Normalized, want: Normalized): boolean {
  if (got.kind === 'blank') return want.kind === 'blank';
  return got.kind === 'value' && want.kind === 'value' && matchesKey(type, got.canonical, want.canonical, EQUIVALENCE);
}

const readings = photos.flatMap((p) => {
  const label = p.photo.replace(/\.[^.]+$/, '');
  const [phone, light] = label.split('-');
  if (!p.ok || p.seat === null) return [];
  return expected.boxes.filter((b) => b.seat === p.seat).sort((a, b) => a.n - b.n).map((b) => {
    const e7 = rows.get(`E7-${label}-B${b.n}`) ?? null;
    const got = normalizeAnswer(b.type, e7?.output ?? null);
    const want = normalizeAnswer(b.type, b.expected);
    return {
      photo: p.photo, phone, light, boxId: b.id, seat: b.seat, n: b.n, type: b.type, expected: b.expected,
      raw: e7?.output ?? null, normalized: got, correct: e7 !== null && isCorrect(b.type, got, want), ms: e7?.ms ?? null,
      device: e7,
    };
  });
});

function tally(rs: typeof readings) {
  return {
    n: rs.length,
    correct: rs.filter((r) => r.correct).length,
    blank: rs.filter((r) => r.normalized.kind === 'blank').length,
    invalid: rs.filter((r) => r.normalized.kind === 'invalid').length,
    wrongValue: rs.filter((r) => r.normalized.kind === 'value' && !r.correct).length,
  };
}
const groupBy = (key: (r: (typeof readings)[number]) => string) =>
  Object.fromEntries([...new Set(readings.map(key))].map((k) => [k, tally(readings.filter((r) => key(r) === k))]));
const ms = readings.map((r) => r.ms).filter((v): v is number => v !== null);

const r12 = {
  kind: 'slip-reading-ios',
  createdAt: new Date().toISOString(),
  device: { device: exp.device, os: exp.os, app: exp.app, exportedAt: exp.exportedAt },
  reader: 'TizaLab E7 on the iPhone: VNRecognizeTextRequest, accurate, es-ES and en-US, no language correction, on each E6 crop (290x190 px, 10 px/mm)',
  scoring: 'normalizeAnswer from @tiza/shared on the reading and on expected.json; correct as in summarizeRun (blank only if blank is expected; invalid never), equivalent fractions not accepted',
  summary: {
    ...tally(readings),
    avgMs: ms.length === 0 ? null : ms.reduce((s, v) => s + v, 0) / ms.length,
    byType: groupBy((r) => r.type),
    byPhoneAndLight: groupBy((r) => `${r.phone}-${r.light}`),
  },
  readings,
};

writeFileSync(r2Out, JSON.stringify(r2, null, 2) + '\n');
writeFileSync(r12Out, JSON.stringify(r12, null, 2) + '\n');
console.log(JSON.stringify({ r2: r2.summary, r12: r12.summary }, null, 2));

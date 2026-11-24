import { LAYOUT_T1, PX_PER_MM, boxRects, type Mat3, type Rect } from '@tiza/shared';
import type { PixelBuffer } from './pixelBuffer';
import { warpRegion } from './warp';

/** Each edge is searched up to this distance from its position in LAYOUT_T1, in mm. In the E6 photos, box 1 reaches ~4.5 mm. */
const EDGE_SEARCH_MM = 6;
/** Margin of the rectified region around the boxes: the search plus the background on each side of a stroke. */
const MARGIN_MM = 8;
/** Central fraction of the edge's length over which the darkness is averaged: handwriting weighs less. */
const CENTRAL_FRACTION = 0.6;
/**
 * Half-width, in mm, of the label column that the per-row profile leaves out: a 3.5 mm digit (about 2 mm wide)
 * centred in the box, with margin for the tilt.
 */
const LABEL_HALF_MM = 2.5;
/**
 * A stroke is a local maximum of the profile that stands out at least this much (darkness 0 to 255) over the
 * background on both sides.
 */
const MIN_PROMINENCE = 10;
/** Distance on each side of the maximum where the background is searched, in mm: less than the 2 mm gap between boxes. */
const PROMINENCE_SIDE_MM = 1.5;
/** Half-width of the local-maximum window, in mm (the stroke is 0.4 wide). */
const PEAK_HALF_MM = 0.4;
/** A stroke's centroid takes the span above half its height, up to this distance from the maximum, in mm. */
const PEAK_REACH_MM = 1.5;
/**
 * Continuity: the averaged span is split into CONTINUITY_BANDS bands, and a stroke counts as an edge candidate only
 * if in each band its contrast reaches at least CONTINUITY_RATIO of the contrast in the average, within at most
 * CONTINUITY_REACH_MM of its place (the edge may be tilted). The printed edge crosses the whole span; handwriting,
 * almost never. The contrast is relative to the paper (see `contrastAt`): a shadow over part of the span lowers how
 * much the stroke stands out in levels, but not in proportion to the paper it darkens.
 */
const CONTINUITY_BANDS = 4;
const CONTINUITY_RATIO = 0.6;
const CONTINUITY_REACH_MM = 0.8;
/** Tolerance, in mm, on the 2 mm gap between one box's right edge and the next one's left edge. */
const PAIR_TOL_MM = 0.4;
/**
 * An anchor agrees with a curve if it lies at most this far from it, in mm. Strict: a false pair (the neighbour's edge
 * and handwriting 2 mm from it) lies 2 mm off the curve of the others.
 */
const ANCHOR_TOL_MM = 0.3;
/**
 * A curve is accepted if anchors at at least this many positions confirm it, besides the ones that define it: a line
 * through two anchors, or a parabola through three, always agrees with them, true or not.
 */
const MIN_CONFIRMATION = 1;
/**
 * An edge takes a stroke only if there is an agreeing anchor at most this far (mm) along the row: the curve is not
 * extrapolated far from what supports it. One box pitch: enough for the outer edges from the first and the last
 * gap.
 */
const REACH_MM = LAYOUT_T1.box.pitch;
/**
 * An edge takes a stroke only if it is the only one at most this far (mm) from the chosen curve. Less than half of the
 * 2 mm between one box's right edge and the next one's left edge.
 */
const ASSIGN_TOL_MM = 0.5;

/** Signed displacement of each edge, in mm: what was measured minus LAYOUT_T1, + to the right and downwards. null: no stroke. */
export interface BoxEdgeOffsets { left: number | null; right: number | null; top: number | null; bottom: number | null }

/**
 * `maxAbsMm`: the largest |displacement| of all the edges; null if any edge was left without a stroke (it cannot be
 * claimed that all comply). `maxMeasuredAbsMm`: the largest over the measured edges; null if none was measured.
 * `missing`: edges without a stroke.
 */
export interface BoxEdges { boxes: BoxEdgeOffsets[]; maxAbsMm: number | null; maxMeasuredAbsMm: number | null; missing: number }

/** 255 minus the luminance (Rec. 601) of each pixel. */
function darkness(img: PixelBuffer): Float32Array {
  const out = new Float32Array(img.width * img.height);
  const d = img.data;
  for (let i = 0, o = 0; i < out.length; i++, o += 4) out[i] = 255 - (0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]);
  return out;
}

/** First and last pixel index whose centres fall in [fromMm, toMm], on an axis of `size` pixels that starts at originMm. */
function pixelSpan(originMm: number, fromMm: number, toMm: number, size: number): [number, number] {
  return [
    Math.max(0, Math.ceil((fromMm - originMm) * PX_PER_MM - 0.5)),
    Math.min(size - 1, Math.floor((toMm - originMm) * PX_PER_MM - 0.5)),
  ];
}

/** Darkness of each column, averaged over the given rows. */
function columnProfile(dark: Float32Array, width: number, rows: number[]): Float64Array {
  const p = new Float64Array(width);
  for (const r of rows) for (let c = 0; c < width; c++) p[c] += dark[r * width + c];
  return p.map((v) => v / Math.max(1, rows.length));
}

/** Darkness of each row, averaged over the given columns. */
function rowProfile(dark: Float32Array, width: number, height: number, cols: number[]): Float64Array {
  const p = new Float64Array(height);
  for (const c of cols) for (let r = 0; r < height; r++) p[r] += dark[r * width + c];
  return p.map((v) => v / Math.max(1, cols.length));
}

/** The indices of the spans [i0, i1], in order. */
function indices(spans: [number, number][]): number[] {
  return spans.flatMap(([i0, i1]) => Array.from({ length: Math.max(0, i1 - i0 + 1) }, (_, k) => i0 + k));
}

/** `xs` split into `n` consecutive groups of even sizes. */
function bands<T>(xs: T[], n: number): T[][] {
  return Array.from({ length: n }, (_, b) => xs.slice(Math.round((b * xs.length) / n), Math.round(((b + 1) * xs.length) / n)));
}

function minOf(p: Float64Array, from: number, to: number): number | null {
  let min: number | null = null;
  for (let k = Math.max(0, from); k <= Math.min(p.length - 1, to); k++) if (min === null || p[k] < min) min = p[k];
  return min;
}

/** The background under index i: the larger of the minima on each side, within PROMINENCE_SIDE_MM. */
function baseAt(p: Float64Array, i: number): number {
  const side = Math.round(PROMINENCE_SIDE_MM * PX_PER_MM);
  const left = minOf(p, i - side, i - 1);
  const right = minOf(p, i + 1, i + side);
  return Math.max(left ?? right ?? p[i], right ?? left ?? p[i]);
}

/**
 * Centre of the stroke, as a fractional index: centroid of the profile above `base` over the span around the maximum
 * `i` that stays above half its height. A tilted edge gives a flat-topped peak wider than the stroke: the span takes
 * it whole. Between two strokes 2 mm apart the profile drops to the background, so the span does not reach the
 * neighbour.
 */
function centroid(p: Float64Array, i: number, base: number): number {
  const half = (p[i] - base) / 2;
  const reach = Math.round(PEAK_REACH_MM * PX_PER_MM);
  let a = i;
  let b = i;
  while (a > 0 && i - a < reach && p[a - 1] - base >= half) a--;
  while (b < p.length - 1 && b - i < reach && p[b + 1] - base >= half) b++;
  let sw = 0;
  let s = 0;
  for (let k = a; k <= b; k++) {
    sw += p[k] - base;
    s += (p[k] - base) * k;
  }
  return s / sw;
}

/**
 * Contrast of the profile at index i, relative to the paper: what stands out over its background (`baseAt`) divided by
 * what is left of the background up to black, with darkness from 0 to 255.
 */
function contrastAt(p: Float64Array, i: number, base: number = baseAt(p, i)): number {
  return (p[i] - base) / Math.max(1, 255 - base);
}

/**
 * Positions (mm) of the profile's strokes, from smallest to largest: local maxima (the first of a plateau) that
 * stand out MIN_PROMINENCE (in levels) over the minimum on each side and that continue in each of the `bandProfiles`
 * bands, measured by contrast relative to the paper (see CONTINUITY_RATIO). A wide smudge does not stand out from its
 * sides; a short stroke does not continue in all the bands.
 */
function findPeaks(p: Float64Array, bandProfiles: Float64Array[], toMm: (index: number) => number): number[] {
  const half = Math.round(PEAK_HALF_MM * PX_PER_MM);
  const reach = Math.round(CONTINUITY_REACH_MM * PX_PER_MM);
  const peaks: number[] = [];
  for (let i = 0; i < p.length; i++) {
    let isMax = true;
    for (let k = Math.max(0, i - half); k <= Math.min(p.length - 1, i + half) && isMax; k++) {
      if (k < i ? p[k] >= p[i] : p[k] > p[i]) isMax = false;
    }
    if (!isMax) continue;
    const base = baseAt(p, i);
    if (p[i] - base < MIN_PROMINENCE) continue;
    const contrast = contrastAt(p, i, base);
    const continuous = bandProfiles.every((band) => {
      let best = -Infinity;
      for (let k = Math.max(0, i - reach); k <= Math.min(band.length - 1, i + reach); k++) best = Math.max(best, contrastAt(band, k));
      return best >= CONTINUITY_RATIO * contrast;
    });
    if (continuous) peaks.push(toMm(centroid(p, i, base)));
  }
  return peaks.sort((a, b) => a - b);
}

/** An edge: `u`, its position along the row (mm); `offsets`, the strokes at most EDGE_SEARCH_MM away, minus its position in the design. */
interface EdgeItem { u: number; offsets: number[] }

function edgeItem(u: number, expected: number, peaks: number[]): EdgeItem {
  return { u, offsets: peaks.map((mm) => mm - expected).filter((d) => Math.abs(d) <= EDGE_SEARCH_MM) };
}

/** An anchor of the curve: a displacement `d` at `u`. */
interface Anchor { u: number; d: number }

/** The polynomial of degree anchors.length - 1 that passes through the anchors (Lagrange), evaluated at u. */
function interpolate(anchors: Anchor[], u: number): number {
  let sum = 0;
  for (const [i, a] of anchors.entries()) {
    let term = a.d;
    for (const [j, b] of anchors.entries()) if (j !== i) term *= (u - b.u) / (a.u - b.u);
    sum += term;
  }
  return sum;
}

/** The curves to try: through one, two or three anchors with different `u`. */
function* curves(anchors: Anchor[]): Generator<Anchor[]> {
  for (const [i, p] of anchors.entries()) {
    yield [p];
    for (let j = i + 1; j < anchors.length; j++) {
      const q = anchors[j];
      if (q.u === p.u) continue;
      yield [p, q];
      for (let k = j + 1; k < anchors.length; k++) {
        const r = anchors[k];
        if (r.u !== p.u && r.u !== q.u) yield [p, q, r];
      }
    }
  }
}

/** The anchors that agree with the curve: at each `u`, the closest one within ANCHOR_TOL_MM. */
function agreeing(curve: Anchor[], anchors: Anchor[]): Anchor[] {
  const best = new Map<number, { a: Anchor; dist: number }>();
  for (const a of anchors) {
    const dist = Math.abs(a.d - interpolate(curve, a.u));
    if (dist > ANCHOR_TOL_MM) continue;
    const prev = best.get(a.u);
    if (prev === undefined || dist < prev.dist) best.set(a.u, { a, dist });
  }
  return [...best.values()].map((v) => v.a).sort((p, q) => p.u - q.u);
}

/** The curve through the anchors: constant, line or least-squares parabola (with 3 or more). */
function refit(anchors: Anchor[]): (u: number) => number {
  if (anchors.length <= 2) return (u) => interpolate(anchors, u);
  const mean = anchors.reduce((s, a) => s + a.u, 0) / anchors.length;
  // Normal equations of d = c0 + c1·t + c2·t², with t = u - mean.
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const v = [0, 0, 0];
  for (const a of anchors) {
    const t = a.u - mean;
    const row = [1, t, t * t];
    for (let i = 0; i < 3; i++) {
      v[i] += row[i] * a.d;
      for (let j = 0; j < 3; j++) m[i][j] += row[i] * row[j];
    }
  }
  const det = (x: number[][]) =>
    x[0][0] * (x[1][1] * x[2][2] - x[1][2] * x[2][1]) - x[0][1] * (x[1][0] * x[2][2] - x[1][2] * x[2][0])
    + x[0][2] * (x[1][0] * x[2][1] - x[1][1] * x[2][0]);
  const d = det(m);
  const c = [0, 1, 2].map((k) => det(m.map((r, i) => r.map((val, j) => (j === k ? v[i] : val)))) / d);
  return (u) => c[0] + c[1] * (u - mean) + c[2] * (u - mean) ** 2;
}

/**
 * Chooses at most one stroke for each edge. The homography error is smooth along the row (in the E6 photos, a curve of
 * 3 to 5 mm from end to end): constants, lines and parabolas through one, two or three `anchors` are tried and the
 * choice is by agreement, not by how many edges receive a stroke:
 * 1. more agreeing positions, and then more positions that confirm, besides the ones that define the curve (a
 *    parabola through three anchors always agrees with them);
 * 2. the final curve is fitted through all the agreeing anchors (`refit`);
 * 3. if another curve just as good by (1) gives another assignment, that assignment is ambiguous: those edges are null;
 * 4. an edge takes a stroke if it is the only one at most ASSIGN_TOL_MM from the curve and there is an agreeing anchor
 *    at most REACH_MM away; otherwise, null.
 * If the best curve does not have MIN_CONFIRMATION positions that confirm it, everything is null: nothing contrasts its
 * anchors, and another curve with less agreement is no more reliable.
 * `forcedNull`: edges already known to be ambiguous. It returns the measured displacement (not the curve's) of each
 * edge.
 */
function fitEdges(items: EdgeItem[], anchors: Anchor[], forcedNull: ReadonlySet<number> = new Set()): (number | null)[] {
  let bestScore: [number, number] | null = null;
  const tied = new Map<string, Anchor[]>();
  for (const curve of curves(anchors)) {
    const inliers = agreeing(curve, anchors);
    const score: [number, number] = [inliers.length, inliers.length - curve.length];
    const cmp = bestScore === null ? 1 : score[0] - bestScore[0] || score[1] - bestScore[1];
    if (cmp < 0) continue;
    if (cmp > 0) {
      bestScore = score;
      tied.clear();
    }
    tied.set(inliers.map((a) => `${a.u}:${a.d}`).join('|'), inliers);
  }
  if (bestScore === null || bestScore[1] < MIN_CONFIRMATION) return items.map(() => null);
  const assignments = [...tied.values()].map((inliers) => {
    const curve = refit(inliers);
    return items.map((it) => {
      if (!inliers.some((a) => Math.abs(a.u - it.u) <= REACH_MM)) return null;
      const near = it.offsets.filter((d) => Math.abs(d - curve(it.u)) <= ASSIGN_TOL_MM);
      return near.length === 1 ? near[0] : null;
    });
  });
  return items.map((_, i) => {
    if (forcedNull.has(i)) return null;
    const v = assignments[0][i];
    return assignments.every((a) => a[i] === v) ? v : null;
  });
}

/**
 * Anchors of the vertical edges, in order along the row: L1, R1, L2, R2, … (32 mm boxes, 2 mm gaps). Only the pairs of
 * strokes of a gap 2 mm apart (± PAIR_TOL_MM) and with no other stroke in between anchor, as on the printed slip: the
 * left one is Rk and the right one Lk+1. A loose stroke does not anchor, nor does one next to the first or the last
 * edge (it may be handwriting inside the box). A pair may be false: a box's edge and handwriting 2 mm from it, inside.
 * If it shares a stroke with another pair of the same gap, that gap is ambiguous: it does not anchor and its two edges
 * go in `ambiguous` (they stay null). If it does not share, it lies 2 mm off the curve formed by the other gaps and
 * does not agree with it (ANCHOR_TOL_MM).
 */
function verticalAnchors(items: EdgeItem[], peaks: number[]): { anchors: Anchor[]; ambiguous: Set<number> } {
  const gap = LAYOUT_T1.box.pitch - LAYOUT_T1.box.w;
  const anchors: Anchor[] = [];
  const ambiguous = new Set<number>();
  for (let k = 1; k + 1 < items.length; k += 2) {
    const right = items[k];
    const left = items[k + 1];
    const pairs: { p: number; q: number }[] = [];
    for (const dr of right.offsets) {
      for (const dl of left.offsets) {
        const p = right.u + dr;
        const q = left.u + dl;
        if (Math.abs(q - p - gap) <= PAIR_TOL_MM && !peaks.some((mm) => mm > p && mm < q)) pairs.push({ p, q });
      }
    }
    const shared = pairs.some((a, i) => pairs.some((b, j) => j > i && (a.p === b.p || a.q === b.q || a.p === b.q || a.q === b.p)));
    if (shared) {
      ambiguous.add(k);
      ambiguous.add(k + 1);
      continue;
    }
    for (const { p, q } of pairs) anchors.push({ u: (right.u + left.u) / 2, d: (p - right.u + (q - left.u)) / 2 });
  }
  return { anchors, ambiguous };
}

/**
 * Where the printed edges of the boxes fall on the slip rectified with `slipToImage`. It rectifies at PX_PER_MM the
 * region of the boxes with MARGIN_MM of margin and searches each edge up to EDGE_SEARCH_MM from its place in LAYOUT_T1.
 * The candidates are the strokes that cross the whole averaged span (see CONTINUITY_RATIO).
 * - Left and right: column darkness profile, averaged over the central 60 % of the boxes' height (all share rows). The
 *   2·boxCount edges are solved together with `fitEdges`, anchored by `verticalAnchors` (with a single box there are
 *   no gaps or anchors: they stay null; the lab uses 3 to 5).
 * - Top and bottom: row profile over the central 60 % of each box's width, without the label column, both shifted with
 *   the box according to its measured vertical edges (the label is above the top edge and does not enter). The top
 *   ones on one side and the bottom ones on the other, each with its own curve (they may shift differently), anchored
 *   by any of their strokes. Handwriting and the cut line (8 mm below the bottom edge) also anchor, but they do not
 *   agree between boxes like the edge does; if they do (the same mark in all), the assignment is ambiguous and stays
 *   null.
 */
export function measureBoxEdges(photo: PixelBuffer, slipToImage: Mat3, boxCount: number): BoxEdges {
  const boxes = boxRects(LAYOUT_T1, boxCount);
  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  const region: Rect = {
    x: first.x - MARGIN_MM,
    y: first.y - MARGIN_MM,
    w: last.x + last.w - first.x + 2 * MARGIN_MM,
    h: first.h + 2 * MARGIN_MM,
  };
  const img = warpRegion(photo, slipToImage, region, PX_PER_MM);
  const dark = darkness(img);
  const colMm = (i: number) => region.x + (i + 0.5) / PX_PER_MM;
  const rowMm = (i: number) => region.y + (i + 0.5) / PX_PER_MM;
  const trim = (1 - CENTRAL_FRACTION) / 2;

  const rows = indices([pixelSpan(region.y, first.y + trim * first.h, first.y + (1 - trim) * first.h, img.height)]);
  const xBands = bands(rows, CONTINUITY_BANDS).map((r) => columnProfile(dark, img.width, r));
  const xPeaks = findPeaks(columnProfile(dark, img.width, rows), xBands, colMm);
  const xItems = boxes.flatMap((b) => [edgeItem(b.x, b.x, xPeaks), edgeItem(b.x + b.w, b.x + b.w, xPeaks)]);
  const { anchors, ambiguous } = verticalAnchors(xItems, xPeaks);
  const x = fitEdges(xItems, anchors, ambiguous);

  const yPeaks = boxes.map((b, k) => {
    // The span and the label column shift with the box, according to its measured left and right edges (a box shifted
    // 5 mm would leave part of the span outside its edge). With neither measured, the span stays in its place in the
    // design and the whole band where the label could be is left out.
    const measured = [x[2 * k], x[2 * k + 1]].filter((v) => v !== null);
    const shift = measured.length === 0 ? 0 : measured.reduce((s, v) => s + v, 0) / measured.length;
    const halfWidth = measured.length === 0 ? LABEL_HALF_MM + EDGE_SEARCH_MM : LABEL_HALF_MM;
    const left = b.x + shift;
    const center = left + b.w / 2;
    const cols = indices([
      pixelSpan(region.x, left + trim * b.w, center - halfWidth, img.width),
      pixelSpan(region.x, center + halfWidth, left + (1 - trim) * b.w, img.width),
    ]);
    const yBands = bands(cols, CONTINUITY_BANDS).map((c) => rowProfile(dark, img.width, img.height, c));
    return findPeaks(rowProfile(dark, img.width, img.height, cols), yBands, rowMm);
  });
  const horizontal = (edgeY: (b: Rect) => number) => {
    const items = boxes.map((b, k) => edgeItem(b.x + b.w / 2, edgeY(b), yPeaks[k]));
    return fitEdges(items, items.flatMap((it) => it.offsets.map((d) => ({ u: it.u, d }))));
  };
  const top = horizontal((b) => b.y);
  const bottom = horizontal((b) => b.y + b.h);

  const out = boxes.map((_, k): BoxEdgeOffsets => ({ left: x[2 * k], right: x[2 * k + 1], top: top[k], bottom: bottom[k] }));
  const all = out.flatMap((b) => [b.left, b.right, b.top, b.bottom]);
  const measured = all.filter((v) => v !== null).map((v) => Math.abs(v));
  const missing = all.length - measured.length;
  const maxMeasuredAbsMm = measured.length === 0 ? null : Math.max(...measured);
  return { boxes: out, maxAbsMm: missing > 0 ? null : maxMeasuredAbsMm, maxMeasuredAbsMm, missing };
}

/** Per side of the crop: true if there is a printed edge in its inner band (see cropBorderIntrusion). */
export interface CropIntrusion { left: boolean; right: boolean; top: boolean; bottom: boolean }

/** Width, in mm, of the inner band on each side of the crop where a printed edge is searched. */
const INTRUSION_BAND_MM = 1.5;
/** An edge is a dark line over at least this fraction of the side's length: the printed stroke crosses the whole crop. */
const INTRUSION_MIN_FRACTION = 0.7;
/** A point of the line is dark if it exceeds the paper on each side by this much (darkness 0 to 255). */
const INTRUSION_CONTRAST = 20;
/** The paper on each side of the line is taken between these distances, in mm: past the half stroke and the blur. */
const INTRUSION_PAPER_MM = [0.6, 1.5] as const;
/** Gap the line may have without breaking, in mm (noise, uneven ink). */
const INTRUSION_MAX_GAP_MM = 0.5;
/**
 * Maximum tilt of the line relative to the side, in degrees (in steps of 1°): with a skewed homography, the edge
 * comes in tilted (up to ~6° in box 1's crop with QR A detected rotated by 6°).
 */
const INTRUSION_MAX_TILT_DEG = 6;

/** One side of the crop: `at(n, t)`, the darkness `n` pixels from the side inward and `t` along the side. */
interface CropSide { length: number; depth: number; at: (n: number, t: number) => number }

function minAlong(side: CropSide, t: number, from: number, to: number): number | null {
  let min: number | null = null;
  for (let n = Math.max(0, from); n <= Math.min(side.depth - 1, to); n++) {
    const v = side.at(n, t);
    if (min === null || v < min) min = v;
  }
  return min;
}

/**
 * Whether the side has a nearly parallel line (up to INTRUSION_MAX_TILT_DEG) within its INTRUSION_BAND_MM band,
 * continuously dark (gaps of up to INTRUSION_MAX_GAP_MM) over at least INTRUSION_MIN_FRACTION of the length. Only the
 * points of the line that fall in the band count. A point is dark if it exceeds the paper on both sides by
 * INTRUSION_CONTRAST (the darker of the minima on each side, between INTRUSION_PAPER_MM): a soft shadow raises both at
 * once. Right at the side, where there is no paper outwards, it is compared only with the inner one.
 */
function sideHasBorder(side: CropSide): boolean {
  const band = Math.min(side.depth, Math.round(INTRUSION_BAND_MM * PX_PER_MM));
  const [near, far] = INTRUSION_PAPER_MM.map((mm) => Math.round(mm * PX_PER_MM));
  const dark = Array.from({ length: band }, (_, n) => {
    const row = new Uint8Array(side.length);
    for (let t = 0; t < side.length; t++) {
      const inner = minAlong(side, t, n + near, n + far);
      const outer = n - near >= 0 ? minAlong(side, t, n - far, n - near) : null;
      const paper = Math.max(inner ?? -Infinity, outer ?? -Infinity);
      row[t] = Number.isFinite(paper) && side.at(n, t) - paper >= INTRUSION_CONTRAST ? 1 : 0;
    }
    return row;
  });
  const isDark = (n: number, t: number) => n >= 0 && n < band && dark[n][t] === 1;
  const need = Math.ceil(INTRUSION_MIN_FRACTION * side.length);
  const maxGap = Math.round(INTRUSION_MAX_GAP_MM * PX_PER_MM);
  const mid = (side.length - 1) / 2;
  for (let deg = -INTRUSION_MAX_TILT_DEG; deg <= INTRUSION_MAX_TILT_DEG; deg++) {
    const slope = Math.tan((deg * Math.PI) / 180);
    for (let n0 = 0; n0 < band; n0++) {
      let start = -1;
      let last = -1;
      for (let t = 0; t < side.length; t++) {
        const n = n0 + (t - mid) * slope;
        if (!isDark(Math.floor(n), t) && !isDark(Math.ceil(n), t)) continue;
        if (start < 0 || t - last - 1 > maxGap) start = t;
        last = t;
        if (last - start + 1 >= need) return true;
      }
    }
  }
  return false;
}

/**
 * A witness independent of the homography: which sides of a box crop (at PX_PER_MM) have a printed edge inside, in
 * their inner INTRUSION_BAND_MM. An edge is a line that crosses at least 70 % of the side's length (see
 * sideHasBorder); handwriting that touches the side does not. It looks only at the crop's pixels: it serves to check
 * the refinement without depending on it.
 */
export function cropBorderIntrusion(crop: PixelBuffer): CropIntrusion {
  const dark = darkness(crop);
  const { width: w, height: h } = crop;
  return {
    left: sideHasBorder({ length: h, depth: w, at: (n, t) => dark[t * w + n] }),
    right: sideHasBorder({ length: h, depth: w, at: (n, t) => dark[t * w + (w - 1 - n)] }),
    top: sideHasBorder({ length: w, depth: h, at: (n, t) => dark[n * w + t] }),
    bottom: sideHasBorder({ length: w, depth: h, at: (n, t) => dark[(h - 1 - n) * w + t] }),
  };
}

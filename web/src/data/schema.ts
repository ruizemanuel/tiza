import { parseReading } from '@tiza/shared';
import type { AttemptLog, GroupKey, ImagePreference, Misconception, Reading, TicketContent } from '@tiza/shared';

/*
 * The Firestore documents, all under `users/{uid}/`. Dates are milliseconds since the epoch, with the client's clock.
 * Bytes are seen here as Uint8Array: the repository converts them to `Bytes` and back.
 *
 *   classes/{automatic id}       ClassDoc
 *   tickets/{ticketId}           TicketDoc (the QR's 8-character id)
 *   slips/{slipId}               SlipDoc
 *   slipImages/{slipId}          SlipImagesDoc
 *   readings/{automatic id}      ReadingBatchDoc
 *   devices/{deviceId}           DeviceDoc
 *   suggestions/{automatic id}   SuggestionDoc
 *   plans/{ticketId}             PlanDoc
 *   notes/{ticketId}-{seat}      NoteDoc
 *   meta/settings                SettingsDoc
 *   meta/usage                   UsageDoc
 */

/** The id of a student's slip (and of its images document) in a ticket. */
export function slipId(ticketId: string, seat: number): string {
  return `${ticketId}-${seat}`;
}

export interface ClassDoc {
  name: string;
  grade: string;
  language: 'es' | 'en';
  seatCount: number;
  roster: Uint8Array | null; // the number ↔ name list, encrypted with the class key
  createdAt: number;
  demo: boolean;
}

export interface TicketDoc extends TicketContent {
  classId: string;
  status: 'draft' | 'approved';
  layoutId: 'T1';
  createdAt: number;
  approvedAt: number | null;
  generatedBy: { source: 'IN_CLOUD' | 'RECORDED'; model: string } | null;
  groupOverrides: Record<string, GroupKey>; // seat number → group the teacher moved the student to
  demo: boolean;
}

export interface SlipDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  capturedAt: number;
  capturedBy: string; // deviceId
  boxCount: number;
  refined: boolean;
  cropFlags: boolean[];
  boxFit: ('box' | 'slip')[];
  sample: boolean; // captured with "Use sample photos" (task 16)
  claim: { deviceId: string; until: number } | null;
  attempts: { captureId: string; log: AttemptLog; exhaustedBoxes: number[] }; // from another capture: it is discarded
  cloudRearm?: CloudRearm | null; // the last "Read now in the cloud" (reading/rearm.ts); absent on older slips
}

/**
 * What a "Read now in the cloud" rebuilds: each exhausted cloud key of capture `captureId` at the time of the
 * request, with its count and its `nextAt` (the time of the attempt that exhausted it). The page writes it; the
 * engine applies it.
 */
export interface CloudRearm {
  captureId: string;
  keys: Record<string, { count: number; nextAt: number }>;
}

export interface SlipImagesDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  boxesView: Uint8Array;
  boxesViewReversed: Uint8Array;
  boxes: Uint8Array[];
  deleteAfter: number | null;
}

export interface ReadingBatchDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  deviceId: string;
  readings: (Reading & { box: number })[];
}

export interface DeviceDoc {
  kind: 'web_desktop' | 'web_mobile' | 'ios';
  canReadLocal: boolean;
  lastActiveAt: number;
}

/** Saved with merge (`saveSettings`): the document may have only the fields the teacher changed. */
export interface SettingsDoc {
  imagePreference: ImagePreference;
  uiLanguage: 'en' | 'es';
}

export interface SuggestionDoc {
  ticketId: string;
  question: number;
  answer: string;
  misconceptionId: string | null;
  newMisconception: Omit<Misconception, 'id'> | null;
  status: 'suggested' | 'confirmed' | 'rejected';
  source: 'IN_CLOUD';
  model: string;
}

export interface PlanDoc {
  ticketId: string;
  plan: unknown; // the output of plan_reteach (PlanReteachOutput); whoever reads it passes it through its parser
  source: 'IN_CLOUD';
  model: string;
  createdAt: number;
}

export interface NoteDoc {
  ticketId: string;
  classId: string;
  seat: number;
  sealed: Uint8Array; // the text encrypted with the class key
  kind: 'personal' | 'template';
  source: 'ON_DEVICE' | 'IN_CLOUD';
  createdAt: number;
}

export interface UsageDoc {
  day: string;
  calls: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * A batch of readings as it arrives from Firestore (from this device or another), or null if it lacks `ticketId`,
 * `seat`, `captureId`, `deviceId` or the `readings` list. Each reading goes through `parseReading` and needs an
 * integer `box` greater than or equal to 1; those that do not are discarded and counted in `dropped`. It returns new
 * objects with only the contract's fields.
 */
export function parseReadingBatch(data: unknown): { batch: ReadingBatchDoc; dropped: number } | null {
  if (!isObject(data)) return null;
  const { ticketId, seat, captureId, deviceId, readings } = data;
  if (!isText(ticketId) || !isPositiveInteger(seat) || !isText(captureId) || !isText(deviceId)) return null;
  if (!Array.isArray(readings)) return null;

  const kept: ReadingBatchDoc['readings'] = [];
  for (const value of readings) {
    const reading = parseBoxReading(value);
    if (reading) kept.push(reading);
  }
  return { batch: { ticketId, seat, captureId, deviceId, readings: kept }, dropped: readings.length - kept.length };
}

function parseBoxReading(value: unknown): (Reading & { box: number }) | null {
  if (!isObject(value) || !isPositiveInteger(value.box)) return null;
  const reading = parseReading(value);
  return reading ? { ...reading, box: value.box } : null;
}

/**
 * The readings of the slip's current capture, by box and in ascending box order. It discards those from other
 * captures, other students or other tickets. Within a box they stay in the order of the batches; `resolveBox` orders
 * them on its own. The readings go without `box`.
 */
export function currentReadings(slip: SlipDoc, batches: readonly ReadingBatchDoc[]): Map<number, Reading[]> {
  const byBox = new Map<number, Reading[]>();
  for (const batch of batches) {
    if (batch.ticketId !== slip.ticketId || batch.seat !== slip.seat || batch.captureId !== slip.captureId) continue;
    for (const { box, ...reading } of batch.readings) {
      const list = byBox.get(box);
      if (list) list.push(reading);
      else byBox.set(box, [reading]);
    }
  }
  return new Map([...byBox.entries()].sort(([a], [b]) => a - b));
}

/**
 * Whether this device can claim the slip to read it: `stale` if `captureId` is no longer the current capture; `taken`
 * if another device has it with a deadline that expires after `now`; otherwise, `claim` (without a claim, with its
 * own or with an expired one).
 */
export function claimDecision(slip: SlipDoc, captureId: string, deviceId: string, now: number): 'claim' | 'taken' | 'stale' {
  if (slip.captureId !== captureId) return 'stale';
  const claim = slip.claim;
  if (claim && claim.deviceId !== deviceId && claim.until > now) return 'taken';
  return 'claim';
}

import { parseReading } from '@tiza/shared';
import type { Reading } from '@tiza/shared';
import type { RecordedReadings } from '../reading/recorded';
import { DEMO_TICKET_ID } from './demoTicket';

/*
 * What the demo downloads from Hosting: the photos of the 12 slips of the demo class (eval/sets/D, downsized) and the
 * recorded reading of those same slips. The controller adds the files in web/public/demo/ (task 16, step 6); nothing
 * here needs them to exist: a photo that does not arrive is a failed card, and without the recorded reading the demo
 * reads only live.
 */

/**
 * The sample photos, in roster order from 1 to 12. From the iPhone 16, except those of 4 and 7, from the Moto g32: the
 * iPhone's crops of those two do not refine.
 */
export const DEMO_PHOTOS: string[] = Array.from({ length: 12 }, (_, i) => {
  const seat = i + 1;
  return `/demo/photos/${seat === 4 || seat === 7 ? 'motog32' : 'iphone16'}-${seat}.jpg`;
});

/** Where the recorded reading is (RecordedReadings, exported from /lab). */
export const RECORDED_URL = '/demo/recorded.json';

/** How long the recorded reading is waited for: the demo engine only starts with it (or without it). */
export const RECORDED_TIMEOUT_MS = 10_000;

/** The readings that are recorded: the cloud ones of the two views. Not the arbiter and not the teacher. */
const RECORDED_ROLES: readonly Reading['readerId'][] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

const SEAT_KEY = /^[1-9][0-9]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A recorded reading with a recorded role, an integer `box` ≥ 1 and the parseReading contract; otherwise, null. */
function recordedReading(value: unknown): (Reading & { box: number }) | null {
  if (!isObject(value)) return null;
  const { box } = value;
  if (typeof box !== 'number' || !Number.isInteger(box) || box < 1) return null;
  const reading = parseReading(value);
  return reading && RECORDED_ROLES.includes(reading.readerId) ? { ...reading, box } : null;
}

/** The file, validated reading by reading: null if it is not from the demo ticket or has no valid reading. */
function parseRecorded(json: unknown): RecordedReadings | null {
  if (!isObject(json) || json.ticketId !== DEMO_TICKET_ID || !isObject(json.slips)) return null;
  const slips: RecordedReadings['slips'] = {};
  for (const [seat, list] of Object.entries(json.slips)) {
    if (!SEAT_KEY.test(seat) || !Array.isArray(list)) continue;
    const readings = list.map(recordedReading).filter((r) => r !== null);
    if (readings.length > 0) slips[seat] = readings;
  }
  return Object.keys(slips).length > 0 ? { ticketId: DEMO_TICKET_ID, slips } : null;
}

/**
 * The demo's recorded reading, from /demo/recorded.json; null if it is not there (404), there is no network, it does
 * not arrive within RECORDED_TIMEOUT_MS, it is not JSON (without the file, Hosting and the dev server return the app's
 * page), it is from another ticket or it has no valid reading. Each invalid reading is discarded. The engine uses it
 * only with slips from "Use sample photos".
 */
export async function loadRecordedReadings(): Promise<RecordedReadings | null> {
  try {
    const response = await fetch(RECORDED_URL, { signal: AbortSignal.timeout(RECORDED_TIMEOUT_MS) });
    if (!response.ok) return null;
    return parseRecorded(JSON.parse(await response.text()));
  } catch {
    return null; // no network, too late or not JSON: the demo reads live only
  }
}

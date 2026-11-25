import { RETRY_WAITS_MS, attemptKey, chooseRecipe, imagesToCloud, recordAttempt } from '@tiza/shared';
import type { AttemptKey, AttemptLog, PlannedCall, RecipeDecision, Reading, RoleAttempts, RoutingInput } from '@tiza/shared';
import { DEMO_LIMIT_DETAIL, isDailyQuotaError } from '../ai/modelClient';
import type { ModelClient } from '../ai/modelClient';
import { arbitrateBox, readPerBox, readView } from '../ai/readSlip';
import type { RoleRun, SlipToRead } from '../ai/readSlip';
import { isNetworkError, isNetworkFailure } from '../data/connectivity';
import type { TizaConfig } from '../data/remoteConfig';
import type { ReadingBatchDoc } from '../data/schema';
import { readingOpen, slipStates, storedAttempts } from './boxStates';
import { createPacer } from './pacer';
import { applyCloudRearm } from './rearm';
import { recordedBatch } from './recorded';
import type { RecordedReadings } from './recorded';
import { slipToRead } from './slipToRead';
import { CLAIM_TIMEOUT_MS, LEASE_MS, RENEW_MS, UNCLAIMED_RETRY_MS } from './store';
import type { QueueSlip } from './store';
import type { ReadingStore } from './store';

/*
 * A device's reading engine (spec §6.4): one slip at a time, from the queue of slips of the approved tickets.
 *
 * Each round looks at the latest snapshot of the queue, plans each slip (chooseRecipe and planSlip) and reads the one
 * with the earliest capture that has calls to make (or, in the demo, the recorded reading to receive) and is not
 * skipped: it claims it (with a connection and outside the demo; without the claim, it reads it only if its whole plan
 * is Nano), loads its images and makes the plan's calls in order. Each success leaves a batch of readings; each
 * attempt, well or badly, goes in the log, which is saved when the slip is done. With nothing to do, it sleeps until
 * the next retry or the end of a skip, a `poke()` or a new snapshot of the queue.
 *
 * "Read now in the cloud" leaves in the slip a mark that rebuilds, once, its exhausted cloud keys: the engine applies
 * it before planning (rearm.ts).
 *
 * In the demo, a sample slip receives the recorded reading instead of the cloud (spec §6.4 and §9) with the 429 of the
 * day's quota, past the visitor's cap, on an outage (D4: outageSeen on any of its cloud keys) and while the demo
 * cannot count its calls (D5: the `uncountable` pause). Own photos never: they go on with the retries or wait.
 *
 * The queue may be slow to show what this device has just written. That is why the engine remembers the readings and
 * the log it wrote for each capture and adds them to the queue's snapshot: that way it never plans again a call it has
 * already made.
 */

export interface EngineProgress {
  slipId: string | null; // the slip just read; null when the engine is left with nothing to do
  done: number; // slips in the queue to which this device can no longer add anything
  total: number; // slips in the queue
  recipe: RecipeDecision['recipe'] | null; // the recipe with which `slipId` was read
  demoLimit: boolean; // the cloud is paused by the demo visitor's daily cap, until the next local day
  demoUncountable: boolean; // the cloud is paused because the demo could not count its calls (UNCOUNTABLE_PAUSE_MS)
}

export interface EngineDeps {
  store: ReadingStore;
  client: ModelClient;
  clock: { now(): number; sleep(ms: number): Promise<void> };
  config(): TizaConfig;
  routing(): Omit<RoutingInput, 'forceCloud'>; // `online`, the session's connection: it goes to false if confirmUnreachable gives true
  forceCloud(slipId: string): boolean;
  deviceId: string;
  isDemo: boolean; // the demo's anonymous account: it reads without a claim, and its sample slips can receive the recorded reading
  recorded: RecordedReadings | null;
  onProgress(p: EngineProgress): void;
  onLocalFailure(): void;
  onLocalSuccess(): void; // a local call that added readings: the session resets its count of consecutive failures
  /**
   * A cloud call (or the demo's count) failed with what looks like a network error, or the claim of a slip with cloud
   * calls gave `offline` with a connection: the session probes the origin. true if it does not reach (the session goes
   * offline); false if it does, and then the failure is one more.
   */
  confirmUnreachable(): Promise<boolean>;
  onReached(): void; // a cloud call answered: there is a connection
}

// They live in ai/modelClient (without dependencies) so that the pages use them without loading the engine.
export { DEMO_LIMIT_DETAIL, isDailyQuotaError };

type BoxReading = Reading & { box: number };
/** `network`: the failure is a network one (it did not reach the server), not the model's. */
type Outcome = { ok: true; readings: BoxReading[] } | { ok: false; failure: string; detail: string; network: boolean };

/** What this device wrote of a capture: the queue may not show it yet. */
interface Written {
  captureId: string;
  readings: BoxReading[];
  log: AttemptLog;
}

/** A slip from the latest snapshot, planned. */
interface Slot {
  source: QueueSlip; // the queue's object
  q: QueueSlip; // with what this device wrote and the queue does not show yet
  decision: RecipeDecision;
  calls: PlannedCall[]; // without the cloud ones if the slip already has the recorded reading or receives it now
  recordNow: boolean; // demo: a sample slip after an outage (D4) receives the recorded reading, without calling
  wakeAt: number | null;
  done: boolean;
}

/** A skip: up to an hour, or while the slip does not change (not counting its claim, which this same device changes). */
type Skip = { until: number } | { unchanged: string };

/**
 * The cloud paused for the whole engine, because a call could not go out: `limit`, the demo reached its daily cap (until
 * the next local day, when the count goes back to zero); `uncounted`, the count failed for something other than the
 * network; `uncountable`, it failed that way UNCOUNTABLE_AFTER times in a row (D5).
 */
type CloudPause = { why: 'limit' | 'uncounted' | 'uncountable'; until: number };

/** How long the cloud waits after a demo count fails for something other than the network: as long as a first retry. */
const UNCOUNTED_PAUSE_MS = RETRY_WAITS_MS[0];

/** Consecutive non-network count failures after which the demo treats the cloud as uncountable for a while (D5). */
export const UNCOUNTABLE_AFTER = 3;
/** How long that pause lasts: afterwards, the count is tried again. */
export const UNCOUNTABLE_PAUSE_MS = 600_000;

/** Failures of a cloud key that, with the model's last one, count as an outage (D4). */
export const OUTAGE_FAILED_ATTEMPTS = 2;

/**
 * Whether the log of a cloud key shows an outage (D4): the key is exhausted, or it has OUTAGE_FAILED_ATTEMPTS
 * failures with the last one `model_error` (at least RETRY_WAITS_MS[0] failing). A lone failure is not enough, and a
 * network one confirmed by the probe is not noted, so it does not count.
 */
export function outageSeen(entry: RoleAttempts | undefined): boolean {
  if (!entry) return false;
  return entry.exhausted || (entry.failures >= OUTAGE_FAILED_ATTEMPTS && entry.lastFailure === 'model_error');
}

/** Whether any cloud key in the log shows an outage. */
function cloudOutage(log: AttemptLog): boolean {
  return Object.entries(log).some(([key, entry]) => key.startsWith('cloud:') && outageSeen(entry));
}

/** The start of the local day after `now`. */
function nextLocalDay(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

const isCloud = (role: PlannedCall['role']) => role.startsWith('cloud:');

/** What counts as a change of the slip for a skip: everything but the claim. */
function changeKey(q: QueueSlip): string {
  return JSON.stringify([{ ...q.slip, claim: null }, q.readings.length]);
}

function readingKey(r: BoxReading): string {
  return JSON.stringify([r.box, r.readerId, r.model, r.source, r.at, r.raw, r.mark ?? null]);
}

/** Per key, the attempt with more calls (tied, this device's). */
function mergeLogs(stored: AttemptLog, mine: AttemptLog): AttemptLog {
  const out: AttemptLog = { ...stored };
  for (const [key, entry] of Object.entries(mine)) if (!out[key] || entry.count >= out[key].count) out[key] = entry;
  return out;
}

/** The slip with other readings and another log of its current capture. */
function withState(q: QueueSlip, readings: BoxReading[], log: AttemptLog): QueueSlip {
  const { exhaustedBoxes } = storedAttempts(q.slip);
  return { ...q, readings, slip: { ...q.slip, attempts: { captureId: q.slip.captureId, log, exhaustedBoxes } } };
}

/** The calls the engine makes: `nano:per_box` one box at a time. */
function units(calls: PlannedCall[]): PlannedCall[] {
  return calls.flatMap((c) => (c.role === 'nano:per_box' ? c.boxes.map((n) => ({ ...c, boxes: [n] })) : [c]));
}

/** Whether the slip has anything to do now: calls, or the recorded reading after an outage. */
function hasWork(s: Slot): boolean {
  return s.calls.length > 0 || s.recordNow;
}

function byCapture(a: Slot, b: Slot): number {
  return a.source.slip.capturedAt - b.source.slip.capturedAt || (a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0);
}

function sameProgress(a: EngineProgress, b: EngineProgress): boolean {
  return (
    a.slipId === b.slipId &&
    a.done === b.done &&
    a.total === b.total &&
    a.recipe === b.recipe &&
    a.demoLimit === b.demoLimit &&
    a.demoUncountable === b.demoUncountable
  );
}

export function startEngine(deps: EngineDeps): { stop(): void; poke(): void } {
  const { store, clock } = deps;
  const pace = createPacer(clock);
  const skips = new Map<string, Skip>();
  const written = new Map<string, Written>();
  const images = new Map<string, { captureId: string; toRead: SlipToRead }>();
  const releasing = new Set<string>(); // slips whose claim is being released in the background
  let pause: CloudPause | null = null;
  let uncountedInARow = 0; // consecutive demo counts that failed without being the network; a `go` or a `limit` resets it to zero
  let latest: QueueSlip[] = [];
  let stopped = false;
  let version = 0; // goes up with each snapshot of the queue and each poke
  let waiting: (() => void) | null = null;
  let lastProgress: EngineProgress | null = null;

  function wake(): void {
    version++;
    const resolve = waiting;
    waiting = null;
    resolve?.();
  }

  const current = (id: string) => latest.find((s) => s.id === id);

  /** The recipe and the plan look at the same thing: the project switch also turns off the cloud of `routing()`. */
  function routingNow(): Omit<RoutingInput, 'forceCloud'> {
    const r = deps.routing();
    return { ...r, cloudImagesEnabled: r.cloudImagesEnabled && deps.config().cloudImagesEnabled };
  }

  /** Whether an image can go to the cloud now: with a connection, the preference and the configuration of the moment. */
  function cloudAllowed(): boolean {
    const r = routingNow();
    return r.online && imagesToCloud(r);
  }

  /** The cloud pause, if it is still in force. */
  function cloudPause(now: number): CloudPause | null {
    if (pause && pause.until <= now) pause = null;
    return pause;
  }

  /** Demo: whether the slip can receive the recorded reading (a sample slip of the recorded ticket that does not have it yet). */
  function recordable(q: QueueSlip, now: number): boolean {
    if (!deps.isDemo || deps.recorded === null || q.readings.some((r) => r.source === 'RECORDED')) return false;
    return recordedBatch(deps.recorded, q.slip, deps.deviceId, now) !== null;
  }

  /**
   * The slip with what this device wrote of its current capture and the "read now in the cloud" mark applied
   * (rearm.ts). The mark goes to each log before merging them: otherwise one's exhausted attempt would win on its own.
   */
  function withWritten(q: QueueSlip): QueueSlip {
    const { captureId, cloudRearm } = q.slip;
    const stored = storedAttempts(q.slip).log;
    const armed = applyCloudRearm(stored, cloudRearm, captureId);
    const mine = written.get(q.id);
    if (!mine || mine.captureId !== captureId) return armed === stored ? q : withState(q, q.readings, armed);
    const seen = new Set(q.readings.map(readingKey));
    const readings = [...q.readings, ...mine.readings.filter((r) => !seen.has(readingKey(r)))];
    return withState(q, readings, mergeLogs(armed, applyCloudRearm(mine.log, cloudRearm, captureId)));
  }

  /**
   * The plan of a slip in the queue, with the configuration and the connection of the moment. A resolved slip
   * (readingOpen false: each box accepted, blank, arbitrated, reviewed, or sent to review for something that another
   * reading does not change) has no calls with any recipe or with "read now in the cloud": planSlip would ask for the
   * readings of the new recipe's roles, which change nothing (task 18, F3). A new capture has no readings, so it is read.
   */
  function planOne(source: QueueSlip, now: number): Slot {
    const cfg = deps.config();
    const routing = routingNow();
    const q = withWritten(source);
    const decision = chooseRecipe({ ...routing, forceCloud: deps.forceCloud(source.id) });
    if (!readingOpen(q)) return { source, q, decision, calls: [], recordNow: false, wakeAt: null, done: true };
    const { states, plan } = slipStates(q, decision, cfg.models, { arbiterAutoAccept: cfg.arbiterAutoAccept }, routing.online, now);
    // Demo: with the recorded reading already added, the slip does not go back to the cloud. A sample slip whose log
    // shows an outage on some cloud key (D4; from this session or another) receives it before any cloud call, without
    // calling, even if its cloud plan is empty because those keys were exhausted. With the cloud paused, its calls are
    // not planned and the slip waits without spending attempts; past the cap, or while the demo cannot count its calls,
    // a sample slip still goes to readNow, which gives it the recorded reading without counting again.
    const recorded = q.readings.some((r) => r.source === 'RECORDED');
    const recordNow = cloudOutage(storedAttempts(q.slip).log) && recordable(q, now);
    const paused = cloudPause(now);
    const toRecorded = (paused?.why === 'limit' || paused?.why === 'uncountable') && recordable(q, now);
    const offCloud = recorded || recordNow || (paused !== null && !toRecorded);
    const calls = offCloud ? plan.calls.filter((c) => !isCloud(c.role)) : plan.calls;
    const done = !recordNow && calls.length === 0 && plan.wakeAt === null && !states.some((s) => s.status === 'pending');
    return { source, q, decision, calls, recordNow, wakeAt: plan.wakeAt, done };
  }

  function survey(now: number): Slot[] {
    const slots: Slot[] = [];
    for (const source of latest) {
      try {
        slots.push(planOne(source, now));
      } catch (error) {
        console.error(`reading engine: could not plan slip ${source.id}`, error);
      }
    }
    // What belongs to slips no longer in the queue or that have another capture is forgotten; the images too, when done.
    const live = new Map(slots.map((s) => [s.source.id, s]));
    for (const [id, w] of written) if (live.get(id)?.source.slip.captureId !== w.captureId) written.delete(id);
    for (const [id, img] of images) {
      const slot = live.get(id);
      if (!slot || slot.done || slot.source.slip.captureId !== img.captureId) images.delete(id);
    }
    for (const id of skips.keys()) if (!live.has(id)) skips.delete(id);
    return slots;
  }

  function skipped(slot: Slot, now: number): boolean {
    const skip = skips.get(slot.source.id);
    if (!skip) return false;
    const holds = 'until' in skip ? skip.until > now : skip.unchanged === changeKey(slot.source);
    if (!holds) skips.delete(slot.source.id);
    return holds;
  }

  function report(slipId: string | null, recipe: EngineProgress['recipe'], always: boolean): void {
    const slots = survey(clock.now());
    const why = cloudPause(clock.now())?.why;
    const p: EngineProgress = {
      slipId,
      done: slots.filter((s) => s.done).length,
      total: slots.length,
      recipe,
      demoLimit: why === 'limit',
      demoUncountable: why === 'uncountable',
    };
    if (!always && lastProgress && sameProgress(lastProgress, p)) return;
    lastProgress = p;
    try {
      deps.onProgress(p);
    } catch (error) {
      console.error('reading engine: onProgress failed', error);
    }
  }

  /** Tells the session how a call went; a failure of the listener does not cut the slip. */
  function notify(hook: 'onLocalFailure' | 'onLocalSuccess' | 'onReached'): void {
    try {
      deps[hook]();
    } catch (error) {
      console.error(`reading engine: ${hook} failed`, error);
    }
  }

  /**
   * The claim, or `offline` if the transaction does not finish within CLAIM_TIMEOUT_MS: the engine no longer waits for
   * it, and attempt does with that `offline` the same as with the transaction's. A claim that the transaction takes
   * later is left to its deadline, without releasing it: it expires LEASE_MS after the request (its `until` comes from
   * `now`), this device can take it again whenever it wants (claimDecision lets one's own claim be taken) and another
   * device waits at most that. Releasing it could release a new one from this same device.
   */
  function claimWithin(id: string, captureId: string): Promise<Awaited<ReturnType<ReadingStore['claim']>>> {
    const deadline = clock.sleep(CLAIM_TIMEOUT_MS).then(() => 'offline' as const);
    return Promise.race([store.claim(id, captureId, clock.now()), deadline]);
  }

  /** Whether the session confirms the origin is unreachable (see EngineDeps.confirmUnreachable); a probe failure is false. */
  async function cut(): Promise<boolean> {
    try {
      return await deps.confirmUnreachable();
    } catch (error) {
      console.error('reading engine: confirmUnreachable failed', error);
      return false;
    }
  }

  /** Renews the claim every RENEW_MS until `stop()`. */
  function keepClaim(id: string): { stop(): void } {
    let on = true;
    void (async () => {
      for (;;) {
        await clock.sleep(RENEW_MS);
        if (!on || stopped) return;
        try {
          await store.renew(id, clock.now());
        } catch (error) {
          console.error(`reading engine: could not renew the claim of ${id}`, error);
        }
      }
    })();
    return {
      stop: () => {
        on = false;
      },
    };
  }

  /**
   * Releases the claim without the engine waiting for it: the next slip starts at once (task 18, F4). Meanwhile this slip
   * is not claimed again, because a new claim from this device could end up released by this one. When done, well or
   * badly, the engine looks at the queue again; a failure goes to the console.
   */
  function releaseInBackground(id: string): void {
    releasing.add(id);
    let pending: Promise<void>;
    try {
      pending = store.release(id);
    } catch (error) {
      pending = Promise.reject(error);
    }
    void pending
      .catch((error: unknown) => console.error(`reading engine: could not release ${id}`, error))
      .finally(() => {
        releasing.delete(id);
        wake();
      });
  }

  /** The capture's images, cached per capture; null if they do not load. */
  async function imagesFor(q: QueueSlip): Promise<SlipToRead | null> {
    const { captureId } = q.slip;
    const cached = images.get(q.id);
    if (cached?.captureId === captureId) return cached.toRead;
    const doc = await store.loadImages(q.id, captureId);
    if (!doc || doc.captureId !== captureId) return null;
    const toRead = slipToRead(doc, q.types, q.language);
    images.set(q.id, { captureId, toRead });
    return toRead;
  }

  async function invoke(call: PlannedCall, toRead: SlipToRead): Promise<Outcome> {
    const now = () => clock.now();
    let run: RoleRun;
    if (call.role === 'nano:per_box') {
      run = await readPerBox(deps.client, toRead, call.boxes, now);
    } else if (call.role === 'cloud:arbiter') {
      const box = toRead.boxes.find((b) => b.n === call.boxes[0]);
      if (!box) throw new Error(`the slip does not have the image of box ${call.boxes[0]}`);
      const r = await arbitrateBox(deps.client, box, toRead.language, call.model, now);
      run = r.ok ? { readings: new Map([[box.n, r.reading]]), failures: [] } : { readings: new Map(), failures: [r.failure] };
    } else {
      run = await readView(deps.client, call.role, toRead, call.role === 'nano:boxes_view' ? null : call.model, now);
    }
    const failure = run.failures[0];
    if (failure) return { ok: false, failure: failure.failure, detail: failure.detail, network: isNetworkFailure(failure.detail) };
    return { ok: true, readings: [...run.readings].map(([box, reading]) => ({ ...reading, box })) };
  }

  /**
   * Whether a cloud call can go out: `go`, counted (outside the demo, always). If not, it does not go out and it is not
   * an attempt (it is not noted, spends no retries and does not count as failed in the transparency panel):
   * - `limit`: the demo reached its cap, now or before; the cloud is paused until the next local day, without counting
   *   again. A sample slip receives the recorded reading.
   * - `uncountable`: the count failed without being the network UNCOUNTABLE_AFTER times in a row, now or before (D5); the
   *   cloud is paused UNCOUNTABLE_PAUSE_MS, without counting again, and when it expires the count is tried again. A
   *   sample slip receives the recorded reading; own ones wait.
   * - `stop`: the count failed. Because of the network (Firestore `unavailable` and the probe that does not reach the
   *   origin), the session goes offline; because of something else (also a UsageTimeoutError, D7), the cloud is paused
   *   UNCOUNTED_PAUSE_MS.
   * A count that answers, `go` or `limit`, resets the consecutive failures to zero; a confirmed outage does not touch
   * them.
   */
  async function admit(): Promise<'go' | 'limit' | 'uncountable' | 'stop'> {
    const paused = cloudPause(clock.now());
    if (paused?.why === 'limit' || paused?.why === 'uncountable') return paused.why;
    try {
      const allowed = await store.countCloudCall();
      uncountedInARow = 0;
      if (allowed) return 'go';
      pause = { why: 'limit', until: nextLocalDay(clock.now()) };
      return 'limit';
    } catch (error) {
      // A confirmed outage already left the session offline; any other failure of the count pauses the cloud.
      if (isNetworkError(error) && (await cut())) return 'stop';
      uncountedInARow++;
      if (uncountedInARow >= UNCOUNTABLE_AFTER) {
        const minutes = UNCOUNTABLE_PAUSE_MS / 60_000;
        console.warn(`reading engine: the demo count failed ${uncountedInARow} times in a row; the cloud waits ${minutes} minutes`, error);
        pause = { why: 'uncountable', until: clock.now() + UNCOUNTABLE_PAUSE_MS };
        return 'uncountable';
      }
      console.warn('reading engine: could not count a demo call; the cloud waits one minute', error);
      pause = { why: 'uncounted', until: clock.now() + UNCOUNTED_PAUSE_MS };
      return 'stop';
    }
  }

  /**
   * Makes the slip's plan calls and saves the log. With another capture in the queue, or with the engine stopped, it
   * abandons without writing anything else: after stop() the queue no longer reports, so it would not be known whether
   * the capture changed.
   */
  async function readNow(slot: Slot, toRead: SlipToRead): Promise<void> {
    const { q, decision } = slot;
    const { id } = q;
    const { ticketId, seat, captureId } = q.slip;
    const isCurrent = () => current(id)?.slip.captureId === captureId;
    let mine = written.get(id);
    if (!mine || mine.captureId !== captureId) {
      mine = { captureId, readings: [], log: {} };
      written.set(id, mine);
    }
    const remembered = mine;
    let log = storedAttempts(q.slip).log;
    // The keys this reading notes: saveAttempts writes only those and does not overwrite the ones another reader noted meanwhile.
    const touched = new Set<AttemptKey>();
    let readings = q.readings;
    let recorded = readings.some((r) => r.source === 'RECORDED');

    const add = async (batch: ReadingBatchDoc) => {
      await store.append(batch);
      remembered.readings.push(...batch.readings);
      readings = [...readings, ...batch.readings];
    };
    const note = (key: AttemptKey, outcome: Parameters<typeof recordAttempt>[2], model: string) => {
      log = recordAttempt(log, key, outcome, model, clock.now());
      remembered.log = log;
      touched.add(key);
    };
    /**
     * Demo: adds the recorded reading if the slip is a sample one and does not have it yet. true if the slip has it. It
     * is not a call to a model: it notes nothing in the log.
     */
    const addRecorded = async (): Promise<boolean> => {
      if (recorded || !deps.isDemo || !deps.recorded) return recorded;
      const batch = recordedBatch(deps.recorded, q.slip, deps.deviceId, clock.now());
      if (!batch) return false;
      await add(batch);
      recorded = true;
      return true;
    };

    const abandoned = () => stopped || !isCurrent();

    // Demo: a sample slip whose log already shows an outage (D4) receives the recorded reading without calling the cloud.
    if (slot.recordNow) {
      if (abandoned()) return;
      await addRecorded();
    }

    for (const call of units(slot.calls)) {
      const cloud = isCloud(call.role);
      if (cloud && recorded) continue;
      if (abandoned()) return;
      if (cloud) {
        // The teacher may have switched to "Only my devices", or the switch was turned off: the slip is left unrecorded.
        if (!cloudAllowed()) break;
        await pace(call.model);
        if (abandoned()) return;
        if (!cloudAllowed()) break;
      }
      if (cloud) {
        const admitted = await admit();
        if (abandoned()) return;
        if (admitted !== 'go') {
          // Past the cap, or without being able to count (D5), a sample slip goes on with the recorded reading (and no more
          // cloud); otherwise, the slip waits.
          if (admitted !== 'stop' && (await addRecorded())) {
            if (abandoned()) return;
            continue;
          }
          break;
        }
      }
      const outcome = await invoke(call, toRead);
      if (abandoned()) return;

      const key = attemptKey(call.role, call.boxes[0]);
      if (outcome.ok) {
        if (cloud) notify('onReached');
        if (outcome.readings.length > 0) {
          await add({ ticketId, seat, captureId, deviceId: deps.deviceId, readings: outcome.readings });
          if (abandoned()) return;
        }
        note(key, { ok: true }, call.model);
        if (!cloud && outcome.readings.length > 0) notify('onLocalSuccess');
        continue;
      }
      if (cloud && outcome.network) {
        // It looks like a network one: if the probe does not reach the origin either, it did not reach the server. It is
        // not an attempt, spends no retries and does not count as a failed call, and the session goes offline
        // (routing().online goes to false): the engine stops planning the cloud until it comes back. If the probe reaches,
        // it is one more failure (a blocked endpoint, CORS, a missing chunk) and it is noted: that way it can be exhausted.
        const offline = await cut();
        if (abandoned()) return;
        if (offline) break;
      }
      note(key, { ok: false, failure: outcome.failure }, call.model);
      if (!cloud) {
        // A local call that fails returns the slip to the queue: the rest of its plan waits for the next round.
        notify('onLocalFailure');
        break;
      }
      // The call went out and failed, so it is noted. A demo sample slip receives the recorded reading, and no longer
      // goes back to the cloud, with the cloud's daily quota (a real 429) or on an outage (D4): with this failure, the key
      // became exhausted or has OUTAGE_FAILED_ATTEMPTS failures with the model's last one.
      if (isDailyQuotaError(outcome.detail) || outageSeen(log[key])) {
        await addRecorded();
        if (abandoned()) return;
      }
    }

    if (abandoned()) return;
    const cfg = deps.config();
    const routing = routingNow();
    const last = slipStates(withState(q, readings, log), decision, cfg.models, { arbiterAutoAccept: cfg.arbiterAutoAccept }, routing.online, clock.now());
    await store.saveAttempts(id, captureId, log, last.plan.exhaustedBoxes, [...touched]);
  }

  /**
   * With a connection and without a claim, a slip with cloud calls is not read (D2): it would spend the cloud quota
   * twice, and another device could claim and read the same capture. true if the slip is let go: like after a failure
   * that looks like a network one, the origin is probed. If it does not reach, the session is already offline; if it
   * does, the slip is claimed again in UNCLAIMED_RETRY_MS. A Nano-only slip is still read without a claim: it spends no
   * quota (spec §6.4).
   */
  async function unclaimedCloud(id: string, calls: PlannedCall[]): Promise<boolean> {
    if (!calls.some((c) => isCloud(c.role))) return false;
    if (!(await cut())) skips.set(id, { until: clock.now() + UNCLAIMED_RETRY_MS });
    return true;
  }

  /**
   * Claims, loads and reads the slip. false if it was skipped (someone else's claim, old capture, images that do not load,
   * error). In the demo it does not claim (task 2b): its anonymous account lives only in this browser, so no other device
   * can read the same capture or spend the quota twice, which is the reason for the claim (D2); where the browser has Web
   * Locks, the engine also runs in one tab at a time (useEngine's lock; without them, each tab runs its own engine). That
   * way, with Firestore down and the origin responding, the slip reaches admit() and the count that fails leads to the
   * `uncountable` pause (D5) instead of one skip after another.
   */
  async function attempt(slot: Slot): Promise<boolean> {
    const { id } = slot.source;
    const { captureId } = slot.source.slip;
    let claimed = false;
    let lease: { stop(): void } | null = null;
    try {
      if (!deps.isDemo && deps.routing().online) {
        const result = await claimWithin(id, captureId);
        if (result === 'taken') {
          const claim = current(id)?.slip.claim;
          const now = clock.now();
          const until = claim && claim.deviceId !== deps.deviceId && claim.until > now ? claim.until : now + LEASE_MS;
          skips.set(id, { until });
          return false;
        }
        if (result === 'stale') {
          skips.set(id, { unchanged: changeKey(slot.source) });
          return false;
        }
        // The transaction did not reach the server, did not finish in CLAIM_TIMEOUT_MS, or the own capture did not arrive
        // in time.
        if (result === 'offline' && (await unclaimedCloud(id, slot.calls))) return false;
        claimed = result === 'claimed';
        if (claimed) lease = keepClaim(id);
      }
      if (stopped) return false;
      const toRead = await imagesFor(slot.q);
      if (stopped) return false;
      if (!toRead) {
        skips.set(id, { unchanged: changeKey(slot.source) });
        return false;
      }
      // While the claim went to the server, more of the slip may have arrived (its readings, if the queue was loading):
      // it is read with the queue's plan of now. With another capture or nothing pending, it is let go and the engine goes on.
      const source = current(id);
      if (!source || source.slip.captureId !== captureId) return false;
      const fresh = planOne(source, clock.now());
      if (!hasWork(fresh)) return false;
      // The same rule as after the claim, on the plan that is read: while the claim waited, an unclaimed slip may have
      // gained cloud calls ("Read now in the cloud", Nano no longer available, a box disputed by another device's
      // readings), or the session may have come back online.
      if (!claimed && !deps.isDemo && deps.routing().online && (await unclaimedCloud(id, fresh.calls))) return false;
      await readNow(fresh, toRead);
      return true;
    } catch (error) {
      console.error(`reading engine: slip ${id} failed`, error);
      skips.set(id, { unchanged: changeKey(slot.source) });
      return false;
    } finally {
      lease?.stop();
      if (claimed) releaseInBackground(id);
    }
  }

  function nextDeadline(slots: Slot[]): number | null {
    const now = clock.now();
    const times: number[] = [];
    for (const s of slots) if (s.wakeAt !== null && s.wakeAt > now) times.push(s.wakeAt);
    for (const s of skips.values()) if ('until' in s && s.until > now) times.push(s.until);
    const paused = cloudPause(now);
    if (paused) times.push(paused.until);
    return times.length > 0 ? Math.min(...times) - now : null;
  }

  function idle(ms: number | null): Promise<void> {
    return new Promise((resolve) => {
      waiting = resolve;
      if (ms !== null) void clock.sleep(ms).then(resolve);
    });
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      try {
        const seen = version;
        const slots = survey(clock.now());
        const ready = slots.filter((s) => hasWork(s) && !skipped(s, clock.now()) && !releasing.has(s.source.id)).sort(byCapture);
        let read: Slot | null = null;
        for (const slot of ready) {
          if (stopped) break;
          if (await attempt(slot)) {
            read = slot;
            break;
          }
        }
        if (stopped) break;
        if (read) {
          report(read.source.id, read.decision.recipe, true);
          continue;
        }
        report(null, null, false);
        if (version !== seen) continue;
        await idle(nextDeadline(slots));
        waiting = null;
      } catch (error) {
        console.error('reading engine: a round failed', error);
        await idle(RENEW_MS);
        waiting = null;
      }
    }
  }

  const unsubscribe = store.subscribeQueue((slips) => {
    latest = slips;
    wake();
  });
  void loop();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      wake();
    },
    /** Looks at the queue again. Something outside changed (connection, settings): the slips skipped for images or capture are retried. */
    poke() {
      for (const [id, skip] of skips) if ('unchanged' in skip) skips.delete(id);
      wake();
    },
  };
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ON_DEVICE_MODEL } from '@tiza/shared';
import type { AnswerType, AttemptKey, AttemptLog, Question, Reading, RoleAttempts, RoutingInput } from '@tiza/shared';
import type { ModelClient, ModelResponse } from '../src/ai/modelClient';
import { transparencyCounts } from '../src/app/results/transparency';
import { createConnectivity } from '../src/data/connectivity';
import { UsageTimeoutError } from '../src/data/repo';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';
import type { TizaConfig } from '../src/data/remoteConfig';
import { claimDecision } from '../src/data/schema';
import type { ReadingBatchDoc, SlipDoc, SlipImagesDoc } from '../src/data/schema';
import { displayStates, slipStates } from '../src/reading/boxStates';
import { cloudRearmFor } from '../src/reading/rearm';
import { DEMO_LIMIT_DETAIL, OUTAGE_FAILED_ATTEMPTS, UNCOUNTABLE_AFTER, UNCOUNTABLE_PAUSE_MS, isDailyQuotaError, outageSeen, startEngine } from '../src/reading/engine';
import type { EngineDeps, EngineProgress } from '../src/reading/engine';
import { recordedBatch } from '../src/reading/recorded';
import type { RecordedReadings } from '../src/reading/recorded';
import { CLAIM_TIMEOUT_MS, LEASE_MS, RENEW_MS, UNCLAIMED_RETRY_MS, queueSlip } from '../src/reading/store';
import type { QueueSlip, ReadingStore } from '../src/reading/store';

// remoteConfig.ts imports the Firebase module; here only its default values are needed.
vi.mock('../src/firebase', () => ({}));

const T0 = 1_800_000_000_000;
const DEVICE = 'dev-a';
const TICKET = 'TCKT0001';
const TYPES: AnswerType[] = ['integer', 'integer', 'choice', 'fraction', 'integer'];
const VALUES = ['48', '7', 'B', '3/4', '12'];
const M35 = 'gemini-3.5-flash-lite';
const M31 = 'gemini-3.1-flash-lite';
const QUOTA_429 =
  '[429 Too Many Requests] Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, ' +
  'quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier';
const policy = { arbiterAutoAccept: false };

type BoxReading = Reading & { box: number };
type ClaimResult = Awaited<ReturnType<ReadingStore['claim']>>;

// ---------------------------------------------------------------------------------------------------------------
// Fake clock: `sleep` waits for the test to advance the clock with `run`.

function fakeClock(start: number) {
  let t = start;
  let sleepers: { at: number; resolve: () => void }[] = [];
  const flush = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((resolve) => sleepers.push({ at: t + Math.max(0, ms), resolve })),
    /** Runs the engine until it has nothing left to do before `ms` ms from now, and leaves the clock there. */
    async run(ms = 0) {
      const end = t + ms;
      for (;;) {
        await flush();
        sleepers.sort((a, b) => a.at - b.at);
        const next = sleepers[0];
        if (!next || next.at > end) break;
        t = Math.max(t, next.at);
        const due = sleepers.filter((s) => s.at <= t);
        sleepers = sleepers.filter((s) => s.at > t);
        for (const s of due) s.resolve();
      }
      t = end;
      await flush();
    },
  };
}
type FakeClock = ReturnType<typeof fakeClock>;

// ---------------------------------------------------------------------------------------------------------------
// Slips and images. Each image carries its slip, its capture and what it is: so the scripted client knows the role.

const encode = (text: string) => new TextEncoder().encode(text);

function slipDoc(seat: number, over: Partial<SlipDoc> = {}): SlipDoc {
  const captureId = over.captureId ?? `cap-${seat}`;
  return {
    ticketId: TICKET,
    seat,
    captureId,
    capturedAt: T0 - 10_000 + seat,
    capturedBy: DEVICE,
    boxCount: TYPES.length,
    refined: true,
    cropFlags: TYPES.map(() => false),
    boxFit: TYPES.map(() => 'box' as const),
    sample: false,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
    ...over,
  };
}

function imagesOf(slip: SlipDoc): SlipImagesDoc {
  const tag = (kind: string) => encode(`${slip.seat}:${slip.captureId}:${kind}`);
  return {
    ticketId: slip.ticketId,
    seat: slip.seat,
    captureId: slip.captureId,
    boxesView: tag('view'),
    boxesViewReversed: tag('reversed'),
    boxes: TYPES.map((_, i) => tag(`box${i + 1}`)),
    deleteAfter: null,
  };
}

const QUESTIONS: Question[] = TYPES.map((type, i) => ({ n: i + 1, prompt: `p${i + 1}`, type, key: '1', acceptEquivalentFractions: false }));
const TICKET_DOC = { questions: QUESTIONS, language: 'es' as const };

// ---------------------------------------------------------------------------------------------------------------
// In-memory store. It notifies the queue on every write, like the local cache of Firestore.

interface Saved {
  slipId: string;
  captureId: string;
  log: AttemptLog;
  exhaustedBoxes: number[];
  touched: AttemptKey[]; // the keys noted by the reading that it saved
}

class MemoryStore implements ReadingStore {
  slips = new Map<string, SlipDoc>();
  images = new Map<string, SlipImagesDoc | null>();
  batches: ReadingBatchDoc[] = [];
  claims: { slipId: string; captureId: string; result: ClaimResult; at: number }[] = [];
  saves: Saved[] = [];
  cloudCalls = 0;
  countTries = 0; // count requests, also the ones that failed
  cloudLimit = Number.POSITIVE_INFINITY;
  countFails: Error | null = null; // the error with which the demo count fails
  forcedClaim: ((slipId: string) => ClaimResult | undefined) | null = null;
  onAppend: ((batch: ReadingBatchDoc) => void) | null = null;
  onClaim: ((slipId: string) => void) | null = null;
  private listeners = new Set<(slips: QueueSlip[]) => void>();
  private readonly deviceId: string;
  readonly events: string[];

  constructor(deviceId: string, events: string[]) {
    this.deviceId = deviceId;
    this.events = events;
  }

  add(slip: SlipDoc, images: SlipImagesDoc | null = imagesOf(slip)): string {
    const id = `${slip.ticketId}-${slip.seat}`;
    this.slips.set(id, slip);
    this.images.set(id, images);
    this.emit();
    return id;
  }

  /** A new capture, like putCapture: without a claim and with an empty log. */
  recapture(id: string, captureId: string): void {
    const slip = { ...this.slips.get(id)!, captureId, claim: null, attempts: { captureId, log: {}, exhaustedBoxes: [] } };
    this.slips.set(id, slip);
    this.images.set(id, imagesOf(slip));
    this.emit();
  }

  update(id: string, over: Partial<SlipDoc>): void {
    this.slips.set(id, { ...this.slips.get(id)!, ...over });
    this.emit();
  }

  queue(): QueueSlip[] {
    return [...this.slips].map(([id, slip]) => queueSlip(id, slip, TICKET_DOC, this.batches));
  }

  slip(id: string): QueueSlip {
    return this.queue().find((q) => q.id === id)!;
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb(this.queue());
  }

  subscribeQueue(cb: (slips: QueueSlip[]) => void): () => void {
    this.listeners.add(cb);
    cb(this.queue());
    return () => {
      this.listeners.delete(cb);
    };
  }

  async loadImages(slipId: string, captureId: string): Promise<SlipImagesDoc | null> {
    const images = this.images.get(slipId) ?? null;
    return images && images.captureId === captureId ? images : null;
  }

  claimHold: Promise<void> | null = null; // while it is not fulfilled, the claim transaction does not finish

  async claim(slipId: string, captureId: string, now: number): Promise<ClaimResult> {
    this.events.push(`claim ${slipId}`);
    if (this.claimHold) await this.claimHold;
    this.onClaim?.(slipId);
    const slip = this.slips.get(slipId);
    let result = this.forcedClaim?.(slipId);
    if (result === undefined) {
      const decision = slip ? claimDecision(slip, captureId, this.deviceId, now) : 'stale';
      result = decision === 'claim' ? 'claimed' : decision;
    }
    this.claims.push({ slipId, captureId, result, at: now });
    if (result === 'claimed') this.update(slipId, { claim: { deviceId: this.deviceId, until: now + LEASE_MS } });
    return result;
  }

  async renew(slipId: string, now: number): Promise<void> {
    this.events.push(`renew ${slipId}`);
    if (this.slips.get(slipId)?.claim?.deviceId === this.deviceId) this.update(slipId, { claim: { deviceId: this.deviceId, until: now + LEASE_MS } });
  }

  releaseHold: Promise<void> | null = null; // while it is not fulfilled, release does not finish
  releaseError: Error | null = null;

  async release(slipId: string): Promise<void> {
    this.events.push(`release ${slipId}`);
    if (this.releaseHold) await this.releaseHold;
    if (this.releaseError) throw this.releaseError;
    if (this.slips.get(slipId)?.claim?.deviceId === this.deviceId) this.update(slipId, { claim: null });
  }

  async append(batch: ReadingBatchDoc): Promise<void> {
    this.events.push(`append ${batch.seat} ${[...new Set(batch.readings.map((r) => r.readerId))].join(',')}`);
    this.batches.push(structuredClone(batch));
    this.emit();
    this.onAppend?.(batch);
  }

  async saveAttempts(slipId: string, captureId: string, log: AttemptLog, exhaustedBoxes: number[], touched: readonly AttemptKey[]): Promise<void> {
    this.events.push(`save ${slipId}`);
    this.saves.push(structuredClone({ slipId, captureId, log, exhaustedBoxes, touched: [...touched] }));
    this.update(slipId, { attempts: { captureId, log, exhaustedBoxes } });
  }

  async countCloudCall(): Promise<boolean> {
    this.countTries++;
    if (this.countFails) throw this.countFails;
    this.cloudCalls++;
    return this.cloudCalls <= this.cloudLimit;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Scripted client: each call is recognized by the image it carries (slip, capture, view or box).

interface Seen {
  role: string;
  seat: number;
  captureId: string;
  box?: number;
  model: string;
  at: number;
}
/** Values per box (1..n), an error that the client throws, or a response as is. */
type Reply = string[] | Error | ModelResponse;

type ReplyFn = (c: Seen, ctx: { calls: Seen[]; clock: FakeClock }) => Reply | Promise<Reply>;

function scriptedClient(clock: FakeClock, events: string[], reply: ReplyFn): { client: ModelClient; calls: Seen[] } {
  const calls: Seen[] = [];
  const client: ModelClient = {
    initDeviceModel: async () => {},
    generate: async (call) => {
      if (!call.image || call.image.type !== 'image/jpeg') throw new Error('expected an image/jpeg image');
      const [seat, captureId, kind] = (await call.image.text()).split(':');
      const local = call.route === 'on_device';
      const box = kind.startsWith('box') ? Number(kind.slice(3)) : undefined;
      const role = local
        ? box === undefined ? 'nano:boxes_view' : 'nano:per_box'
        : kind === 'view' ? 'cloud:boxes_view' : kind === 'reversed' ? 'cloud:boxes_view_reversed' : 'cloud:arbiter';
      const seen: Seen = { role, seat: Number(seat), captureId, model: local ? ON_DEVICE_MODEL : call.cloudModel!, at: clock.now() };
      if (box !== undefined) seen.box = box;
      calls.push(seen);
      events.push(`call ${role}${box === undefined ? '' : `#${box}`} ${seen.model}`);
      const r = await reply(seen, { calls, clock });
      if (r instanceof Error) throw r;
      if (!Array.isArray(r)) return r;
      const source = local ? 'ON_DEVICE' : 'IN_CLOUD';
      if (box !== undefined) return { text: JSON.stringify({ text: r[box - 1] }), source };
      const order = role === 'cloud:boxes_view_reversed' ? [...r.keys()].reverse() : [...r.keys()];
      return { text: JSON.stringify({ answers: order.map((i, k) => ({ box: k + 1, text: r[i] })) }), source };
    },
  };
  return { client, calls };
}

// ---------------------------------------------------------------------------------------------------------------
// Setting up a test

const CLOUD_ROUTING: Omit<RoutingInput, 'forceCloud'> = {
  preference: 'cloud',
  cloudImagesEnabled: true,
  localReading2: 'nano',
  deviceCanReadLocal: false,
  localReaderActiveWithin24h: false,
  online: true,
};
const LOCAL_ROUTING: Omit<RoutingInput, 'forceCloud'> = { ...CLOUD_ROUTING, preference: 'auto', deviceCanReadLocal: true };

interface Setup {
  slips?: SlipDoc[];
  images?: (SlipImagesDoc | null)[];
  routing?: Omit<RoutingInput, 'forceCloud'>;
  config?: Partial<TizaConfig>;
  isDemo?: boolean;
  recorded?: RecordedReadings | null;
  forced?: boolean; // "read now in the cloud" for all the slips
  reply?: ReplyFn;
  prepare?: (store: MemoryStore) => void;
  onLocal?: (event: 'failure' | 'success', engine: { stop(): void }) => void;
  probe?: () => boolean; // what the connection probe finds; by default, the server
}

const running: { stop(): void }[] = [];
afterEach(() => {
  for (const engine of running.splice(0)) engine.stop();
});

function setup(o: Setup = {}) {
  const clock = fakeClock(T0);
  const events: string[] = [];
  const store = new MemoryStore(DEVICE, events);
  const ids = (o.slips ?? [slipDoc(1)]).map((s, i) => store.add(s, o.images ? o.images[i] : imagesOf(s)));
  o.prepare?.(store);
  const state = { config: { ...CONFIG_DEFAULTS, ...o.config }, routing: o.routing ?? CLOUD_ROUTING, forced: o.forced ?? false, localFailures: 0, local: [] as string[] };
  const holder: { engine?: { stop(): void; poke(): void } } = {};
  const { client, calls } = scriptedClient(clock, events, o.reply ?? (() => VALUES));
  // The session connection, as useEngine builds it: navigator.onLine true, the probe with the fake clock, and each
  // change wakes the engine.
  const conn = createConnectivity({
    navigatorOnline: () => true,
    probe: async () => o.probe?.() ?? true,
    schedule: (run, ms) => {
      let on = true;
      void clock.sleep(ms).then(() => on && run());
      return () => {
        on = false;
      };
    },
    events: null,
  });
  conn.subscribe(() => holder.engine?.poke());
  const progress: EngineProgress[] = [];
  const deps: EngineDeps = {
    store,
    client,
    clock,
    config: () => state.config,
    routing: () => ({ ...state.routing, online: state.routing.online && conn.online() }),
    forceCloud: () => state.forced,
    deviceId: DEVICE,
    isDemo: o.isDemo ?? false,
    recorded: o.recorded ?? null,
    onProgress: (p) => progress.push(p),
    onLocalFailure: () => {
      state.localFailures++;
      state.local.push('failure');
      o.onLocal?.('failure', holder.engine!);
    },
    onLocalSuccess: () => {
      state.local.push('success');
      o.onLocal?.('success', holder.engine!);
    },
    confirmUnreachable: () => conn.confirmUnreachable(),
    onReached: () => conn.reached(),
  };
  const engine = startEngine(deps);
  holder.engine = engine;
  running.push(engine);
  const states = (id = ids[0]) => {
    const q = store.slip(id);
    return displayStates(q.slip, q.readings, q.types, { arbiterAutoAccept: state.config.arbiterAutoAccept });
  };
  return { clock, store, calls, events, progress, engine, state, ids, id: ids[0], states, conn };
}

const roles = (calls: Seen[]) => calls.map((c) => [c.role, c.model]);
const allReadings = (store: MemoryStore) => store.batches.flatMap((b) => b.readings);
const statuses = (states: { status: string; reason: string | null }[]) => states.map((s) => [s.status, s.reason]);
const accepted = TYPES.map(() => ['accepted', null]);

// ---------------------------------------------------------------------------------------------------------------

describe('startEngine', () => {
  it('1. cloud recipe, happy path: 3.1-lite and then 3.5-lite, two batches, everything accepted and the attempts saved', async () => {
    const h = setup();
    await h.clock.run();
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(h.store.batches).toHaveLength(2);
    expect(h.store.batches.map((b) => [b.captureId, b.deviceId, b.readings.length])).toEqual([
      ['cap-1', DEVICE, 5],
      ['cap-1', DEVICE, 5],
    ]);
    expect(statuses(h.states())).toEqual(accepted);
    expect(h.store.saves).toHaveLength(1);
    const saved = h.store.saves[0];
    expect(saved).toMatchObject({ slipId: h.id, captureId: 'cap-1', exhaustedBoxes: [] });
    expect(saved.log['cloud:boxes_view']).toMatchObject({ count: 1, failures: 0, models: [M31] });
    expect(saved.log['cloud:boxes_view_reversed']).toMatchObject({ count: 1, failures: 0, models: [M35] });
    expect(h.events.at(-1)).toBe(`release ${h.id}`);
    expect(h.progress[0]).toEqual({ slipId: h.id, done: 1, total: 1, recipe: 'cloud', demoLimit: false, demoUncountable: false });
  });

  it('2. reading 2 fails once with model_error: no reading of that role, nextAt + 60 s, and it is retried with 3.5-lite', async () => {
    const h = setup({ reply: (c, { calls }) => (c.role === 'cloud:boxes_view_reversed' && calls.filter((x) => x.role === c.role).length === 1 ? new Error('model overloaded') : VALUES) });
    await h.clock.run();
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(allReadings(h.store).some((r) => r.readerId === 'cloud:boxes_view_reversed')).toBe(false);
    expect(h.store.saves[0].log['cloud:boxes_view_reversed']).toMatchObject({ count: 1, failures: 1, nextAt: T0 + 60_000, lastFailure: 'model_error' });
    expect(statuses(h.states())).toEqual(TYPES.map(() => ['pending', null]));

    await h.clock.run(59_999);
    expect(h.calls).toHaveLength(2);
    await h.clock.run(1);
    expect(roles(h.calls).slice(2)).toEqual([['cloud:boxes_view_reversed', M35]]);
    expect(h.calls[2].at).toBe(T0 + 60_000);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('3. 3.1-lite does not respond in three attempts of reading 1, which comes out with 3.5-lite; the pair of the same model is re-read with 3.1-lite', async () => {
    const seenPending: unknown[] = [];
    const h = setup({
      reply: (c) => {
        if (c.role === 'cloud:boxes_view' && c.model === M31) return new Error('deadline exceeded');
        if (c.role === 'cloud:boxes_view_reversed' && c.model === M31) seenPending.push(statuses(h.states()));
        return VALUES;
      },
    });
    await h.clock.run(1_200_000);
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view', M35],
      ['cloud:boxes_view_reversed', M31],
    ]);
    expect(h.calls.map((c) => c.at - T0)).toEqual([0, 0, 60_000, 300_000, 1_200_000, 1_200_000]);
    // Before the re-read: the two readings with 3.5-lite agree and stay pending because they are from the same model.
    expect(seenPending).toEqual([TYPES.map(() => ['pending', 'same_model'])]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('4. four failures of reading 2 exhaust it: to review with retries_exhausted and the 5 boxes in exhaustedBoxes', async () => {
    const h = setup({ reply: (c) => (c.role === 'cloud:boxes_view_reversed' ? new Error('internal') : VALUES) });
    await h.clock.run(1_200_000);
    expect(h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0)).toEqual([0, 60_000, 300_000, 1_200_000]);
    const last = h.store.saves.at(-1)!;
    expect(last.exhaustedBoxes).toEqual([1, 2, 3, 4, 5]);
    expect(last.log['cloud:boxes_view_reversed']).toMatchObject({ count: 4, failures: 4, exhausted: true });
    expect(statuses(h.states())).toEqual(TYPES.map(() => ['needs_review', 'retries_exhausted']));
    await h.clock.run(10_000_000);
    expect(h.calls).toHaveLength(5);
  });

  it('5. claim taken until t + 120 s: no call for that slip and a single claim attempt until it expires', async () => {
    const h = setup({ slips: [slipDoc(1, { claim: { deviceId: 'dev-b', until: T0 + 120_000 } })] });
    await h.clock.run(119_999);
    expect(h.store.claims.map((c) => c.result)).toEqual(['taken']);
    expect(h.calls).toHaveLength(0);
    await h.clock.run(1);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([
      ['taken', 0],
      ['claimed', 120_000],
    ]);
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
  });

  it('6. offline: no claim, the local recipe runs and no cloud call is planned', async () => {
    const routing = { ...LOCAL_ROUTING, localReading2: 'cloud' as const, online: false };
    const h = setup({ routing });
    const q = h.store.slip(h.id);
    const offlinePlan = slipStates(q, { recipe: 'local', reading2: 'cloud', arbiter: true }, CONFIG_DEFAULTS.models, policy, false, T0).plan;
    expect(offlinePlan.calls.map((c) => c.role)).toEqual(['nano:per_box']);

    await h.clock.run();
    expect(h.store.claims).toHaveLength(0);
    expect(roles(h.calls)).toEqual([1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]));
    expect(h.calls.map((c) => c.box)).toEqual([1, 2, 3, 4, 5]);
    expect(h.store.batches.map((b) => b.readings.map((r) => [r.box, r.readerId]))).toEqual([1, 2, 3, 4, 5].map((n) => [[n, 'nano:per_box']]));
    expect(h.store.saves.at(-1)!.exhaustedBoxes).toEqual([]);

    // With a connection again (the session notifies with poke), reading 2 goes out through the cloud.
    h.state.routing = { ...routing, online: true };
    h.engine.poke();
    await h.clock.run();
    expect(roles(h.calls).slice(5)).toEqual([['cloud:boxes_view', M31]]);
    expect(h.store.claims.map((c) => c.result)).toEqual(['claimed']);
  });

  it('7. another capture in the middle of the reading: the second call is not made and no new batch is left with the old capture', async () => {
    const h = setup({
      prepare: (store) => {
        store.onAppend = (batch) => {
          if (batch.captureId === 'cap-1') store.recapture('TCKT0001-1', 'cap-1b');
        };
      },
    });
    await h.clock.run(10_000);
    // The new capture is read afterwards: its first call waits the 4 s of the same model.
    expect(h.calls.map((c) => [c.role, c.captureId, c.at - T0])).toEqual([
      ['cloud:boxes_view', 'cap-1', 0],
      ['cloud:boxes_view', 'cap-1b', 4000],
      ['cloud:boxes_view_reversed', 'cap-1b', 4000],
    ]);
    expect(h.store.batches.filter((b) => b.captureId === 'cap-1')).toHaveLength(1);
    expect(h.store.saves.map((s) => s.captureId)).toEqual(['cap-1b']);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('8. a failed call adds no readings', async () => {
    const h = setup({ reply: (c) => (c.role === 'cloud:boxes_view' ? { text: 'not JSON', source: 'IN_CLOUD' } : VALUES) });
    await h.clock.run();
    expect(h.calls).toHaveLength(2);
    expect(h.store.batches).toHaveLength(1);
    expect(allReadings(h.store).map((r) => r.readerId)).toEqual(TYPES.map(() => 'cloud:boxes_view_reversed'));
    expect(h.store.saves[0].log['cloud:boxes_view']).toMatchObject({ count: 1, failures: 1, lastFailure: 'bad_json' });
  });

  describe('9. daily quota in the demo', () => {
    const recorded: RecordedReadings = {
      ticketId: TICKET,
      slips: {
        '1': [
          ...VALUES.map((raw, i): BoxReading => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw, ms: 900, at: 50 })),
          ...VALUES.map((raw, i): BoxReading => ({ box: i + 1, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: M35, raw, ms: 800, at: 70 })),
        ],
      },
    };
    const quota = (c: Seen): Reply => (c.role === 'cloud:boxes_view' ? new Error(QUOTA_429) : VALUES);

    it('with a sample slip: a RECORDED batch and no more cloud calls for that slip', async () => {
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, reply: quota });
      await h.clock.run();
      expect(roles(h.calls)).toEqual([['cloud:boxes_view', M31]]);
      const recordedBatches = h.store.batches.filter((b) => b.readings.every((r) => r.source === 'RECORDED'));
      expect(recordedBatches).toHaveLength(1);
      expect(h.store.batches).toHaveLength(1);
      expect(statuses(h.states())).toEqual(accepted);
      await h.clock.run(2_000_000);
      expect(h.calls).toHaveLength(1);
      expect(h.store.batches).toHaveLength(1);
    });

    it('the daily cap of the demo gives the recorded reading without calling the model, and notes no attempt (M4)', async () => {
      expect(isDailyQuotaError(DEMO_LIMIT_DETAIL)).toBe(true);
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, prepare: (s) => (s.cloudLimit = 0) });
      await h.clock.run();
      expect(h.calls).toHaveLength(0);
      expect(h.store.batches.map((b) => b.readings.every((r) => r.source === 'RECORDED'))).toEqual([true]);
      expect(h.store.saves[0].log).toEqual({});
      expect(h.store.cloudCalls).toBe(1);
      expect(statuses(h.states())).toEqual(accepted);
    });

    it('past the cap, each sample slip receives the recorded reading without counting again; the own one waits without calls', async () => {
      const own = slipDoc(3);
      const h = setup({ slips: [slipDoc(1, { sample: true }), own, slipDoc(2, { sample: true })], isDemo: true, recorded: { ...recorded, slips: { ...recorded.slips, '2': recorded.slips['1'] } }, prepare: (s) => (s.cloudLimit = 0) });
      await h.clock.run(2_000_000);
      expect(h.calls).toHaveLength(0);
      expect(h.store.countTries).toBe(1);
      expect(h.store.batches.map((b) => [b.seat, b.readings.every((r) => r.source === 'RECORDED')])).toEqual([
        [1, true],
        [2, true],
      ]);
      expect(statuses(h.states(h.ids[1]))).toEqual(TYPES.map(() => ['pending', null]));
    });

    it('if the count fails because of the network (Firestore unavailable): no attempt or recorded batch, the session goes offline and the probe unblocks it', async () => {
      const unavailable = Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });
      let cut = true;
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, prepare: (s) => (s.countFails = unavailable), probe: () => !cut });
      await h.clock.run(10_000);
      expect(h.calls).toHaveLength(0);
      expect(h.store.batches).toHaveLength(0);
      expect(h.store.cloudCalls).toBe(0);
      expect(h.store.saves.at(-1)!.log).toEqual({});
      expect(h.conn.online()).toBe(false);

      h.store.countFails = null;
      cut = false;
      await h.clock.run(5_000);
      // Without noted attempts, each reading goes out with the first model of its list.
      expect(roles(h.calls)).toEqual([
        ['cloud:boxes_view', M31],
        ['cloud:boxes_view_reversed', M35],
      ]);
      expect(h.calls.map((c) => c.at - T0)).toEqual([15_000, 15_000]);
      expect(statuses(h.states())).toEqual(accepted);
    });

    it('with an own slip (sample: false): no recorded batch', async () => {
      const h = setup({ isDemo: true, recorded, reply: quota });
      await h.clock.run(60_000);
      expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
      expect(roles(h.calls)).toEqual([
        ['cloud:boxes_view', M31],
        ['cloud:boxes_view_reversed', M35],
        ['cloud:boxes_view', M31],
      ]);
    });

    it('outside the demo, the same error is retried normally', async () => {
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: false, recorded, reply: quota });
      await h.clock.run(60_000);
      expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
      expect(h.calls.filter((c) => c.role === 'cloud:boxes_view').map((c) => c.at - T0)).toEqual([0, 60_000]);
    });
  });

  it('10. two calls to the same model start 4000 ms or more apart', async () => {
    const h = setup({ slips: [slipDoc(1), slipDoc(2)] });
    await h.clock.run(10_000);
    expect(h.calls.map((c) => [c.seat, c.role, c.at - T0])).toEqual([
      [1, 'cloud:boxes_view', 0],
      [1, 'cloud:boxes_view_reversed', 0],
      [2, 'cloud:boxes_view', 4000],
      [2, 'cloud:boxes_view_reversed', 4000],
    ]);
    for (const model of [M35, M31]) {
      const starts = h.calls.filter((c) => c.model === model).map((c) => c.at);
      for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(4000);
    }
  });

  it('11. local recipe with an arbiter: the disputed box gets an arbiter after the two primary ones and, without a tiebreak, goes to review', async () => {
    const h = setup({
      routing: LOCAL_ROUTING,
      reply: (c) => {
        if (c.role === 'nano:boxes_view') return VALUES.map((v, i) => (i === 1 ? '1' : v));
        return VALUES;
      },
    });
    await h.clock.run();
    expect(h.calls.map((c) => [c.role, c.box ?? null, c.model])).toEqual([
      ...[1, 2, 3, 4, 5].map((n) => ['nano:per_box', n, ON_DEVICE_MODEL]),
      ['nano:boxes_view', null, ON_DEVICE_MODEL],
      ['cloud:arbiter', 2, M35],
    ]);
    expect(statuses(h.states())).toEqual(accepted.map((s, i) => (i === 1 ? ['needs_review', 'arbiter_unconfirmed'] : s)));
  });

  it('12. route_violation in a local call: key exhausted, onLocalFailure and no other call of that slip in that round', async () => {
    const h = setup({ routing: LOCAL_ROUTING, reply: (c) => (c.role === 'nano:per_box' && c.box === 1 ? { text: '{"text":"48"}', source: 'IN_CLOUD' } : VALUES) });
    await h.clock.run();
    const failed = h.events.indexOf(`call nano:per_box#1 ${ON_DEVICE_MODEL}`);
    expect(failed).toBeGreaterThanOrEqual(0);
    const after = h.events.slice(failed + 1);
    expect(after.slice(0, 2)).toEqual([`save ${h.id}`, `release ${h.id}`]);
    expect(h.state.localFailures).toBeGreaterThanOrEqual(1);
    expect(h.store.saves[0].log['nano:per_box#1']).toMatchObject({ count: 1, exhausted: true, lastFailure: 'route_violation' });
    expect(h.calls.filter((c) => c.role === 'nano:per_box' && c.box === 1)).toHaveLength(1);
    expect(allReadings(h.store).some((r) => r.box === 1 && r.readerId === 'nano:per_box')).toBe(false);
  });

  it('failure, success, failure: onLocalFailure twice and onLocalSuccess once, in that order', async () => {
    const h = setup({
      routing: LOCAL_ROUTING,
      reply: (c) => (c.role === 'nano:per_box' && (c.box === 1 || c.box === 3) ? new Error('session destroyed') : VALUES),
      // The session would mark the device after the second failure: here the engine is stopped to look at only those
      // three.
      onLocal: (event, engine) => {
        if (event === 'failure' && h.state.local.filter((e) => e === 'failure').length === 2) engine.stop();
      },
    });
    await h.clock.run();
    expect(h.calls.map((c) => [c.role, c.box])).toEqual([
      ['nano:per_box', 1],
      ['nano:per_box', 2],
      ['nano:per_box', 3],
    ]);
    expect(h.state.local).toEqual(['failure', 'success', 'failure']);
  });

  it('onLocalSuccess only with a local call that adds readings, never with a cloud one', async () => {
    const h = setup({ routing: { ...LOCAL_ROUTING, localReading2: 'cloud' } });
    await h.clock.run();
    expect(roles(h.calls)).toEqual([...[1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]), ['cloud:boxes_view', M31]]);
    expect(h.state.local).toEqual(['success', 'success', 'success', 'success', 'success']);
  });

  it.each([
    ['the Remote Config switch is turned off', (h: ReturnType<typeof setup>) => (h.state.config = { ...h.state.config, cloudImagesEnabled: false })],
    ['the teacher switches to "Only my devices"', (h: ReturnType<typeof setup>) => (h.state.routing = { ...h.state.routing, preference: 'devices_only' })],
  ])('13. %s between the first and the second cloud call: the second is not made and its attempt is not recorded', async (_what, flip) => {
    const ref: { h?: ReturnType<typeof setup> } = {};
    const h = setup({
      reply: (c) => {
        if (c.role === 'cloud:boxes_view') flip(ref.h!);
        return VALUES;
      },
    });
    ref.h = h;
    await h.clock.run(2_000_000);
    expect(roles(h.calls)).toEqual([['cloud:boxes_view', M31]]);
    expect(Object.keys(h.store.saves[0].log)).toEqual(['cloud:boxes_view']);
    expect(h.store.batches).toHaveLength(1);
  });

  describe('a call that did not go out is not a failed call (M4)', () => {
    /** What the transparency panel shows with the stored logs of the slips. */
    const failed = (h: ReturnType<typeof setup>) => {
      const logs = h.ids.map((id) => h.store.slip(id).slip.attempts.log);
      return transparencyCounts([], h.store.batches, logs).calls.failed;
    };

    it('at the demo cap: the panel shows 0 failed calls, the count does not keep growing and the cloud comes back the next day', async () => {
      const h = setup({ slips: [slipDoc(1), slipDoc(2)], isDemo: true, prepare: (s) => (s.cloudLimit = 0) });
      await h.clock.run(2_000_000);
      expect(h.calls).toHaveLength(0);
      expect(h.store.countTries).toBe(1);
      expect(failed(h)).toBe(0);
      // The pause reaches the page through the progress of the engine.
      expect(h.progress.at(-1)).toMatchObject({ slipId: null, demoLimit: true });
      for (const id of h.ids) expect(statuses(h.states(id))).toEqual(TYPES.map(() => ['pending', null]));

      // The next local day, one more count: this store is still past the cap, so the cloud waits another day.
      const d = new Date(h.clock.now());
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      await h.clock.run(midnight - h.clock.now() - 1);
      expect(h.store.countTries).toBe(1);
      await h.clock.run(10_000);
      expect(h.store.countTries).toBe(2);
      expect(h.calls).toHaveLength(0);
      expect(failed(h)).toBe(0);

      // With room under the cap, it reads.
      h.store.cloudLimit = Number.POSITIVE_INFINITY;
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 2).getTime();
      await h.clock.run(next - h.clock.now() + 10_000);
      expect(h.calls.filter((c) => c.seat === 1)).toHaveLength(2);
      expect(statuses(h.states())).toEqual(accepted);
      expect(h.progress.at(-1)).toMatchObject({ demoLimit: false });
    });

    it('a count that fails with unavailable but the probe reaches the server: it is not an outage; no attempt and the cloud waits a minute', async () => {
      const unavailable = Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = setup({ isDemo: true, prepare: (s) => (s.countFails = unavailable), probe: () => true });
        await h.clock.run(59_999);
        expect(h.conn.online()).toBe(true);
        expect(h.store.countTries).toBe(1);
        expect(h.calls).toHaveLength(0);
        expect(h.store.saves.at(-1)!.log).toEqual({});
        expect(warn).toHaveBeenCalledWith('reading engine: could not count a demo call; the cloud waits one minute', unavailable);
        h.store.countFails = null;
        await h.clock.run(1);
        expect(h.calls).toHaveLength(2);
      } finally {
        warn.mockRestore();
      }
    });

    it('a count that fails for something other than the network: no attempt, no call, and it is tried again after a minute, not before', async () => {
      const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = setup({ isDemo: true, prepare: (s) => (s.countFails = denied) });
        await h.clock.run(59_999);
        expect(h.store.countTries).toBe(1);
        expect(h.calls).toHaveLength(0);
        expect(h.store.saves.at(-1)!.log).toEqual({});
        expect(h.conn.online()).toBe(true);
        expect(warn).toHaveBeenCalledWith('reading engine: could not count a demo call; the cloud waits one minute', denied);

        h.store.countFails = null;
        await h.clock.run(1);
        expect(roles(h.calls)).toEqual([
          ['cloud:boxes_view', M31],
          ['cloud:boxes_view_reversed', M35],
        ]);
        expect(failed(h)).toBe(0);
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('a network failure is not a model failure (I1)', () => {
    const reversedAt = (h: ReturnType<typeof setup>) => h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0);
    const FETCH_FAILED = 'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/models/m:generateContent: Failed to fetch (AI/fetch-error)';

    it.each([
      ['the probe reaches the server', (_h: ReturnType<typeof setup>, net: { cut: boolean }) => (net.cut = false), 45_000],
      ['another call of the session reaches the cloud', (h: ReturnType<typeof setup>) => h.conn.reached(), 20_000],
    ] as const)('Failed to fetch with navigator.onLine true: no attempt, nothing exhausted, offline until %s; then the slip is read', async (_what, recover, at) => {
      const net = { cut: true };
      const h = setup({ reply: () => (net.cut ? new Error(FETCH_FAILED) : VALUES), probe: () => !net.cut });
      await h.clock.run(10_000);
      // A single request: afterwards the engine plans no more cloud calls, nor does it claim.
      expect(roles(h.calls)).toEqual([['cloud:boxes_view', M31]]);
      expect(h.store.claims).toHaveLength(1);
      expect(h.store.saves.at(-1)).toMatchObject({ log: {}, exhaustedBoxes: [] });
      expect(statuses(h.states())).toEqual(TYPES.map(() => ['pending', null]));
      expect(h.conn.online()).toBe(false);

      // The 15 s probe has not reached yet.
      await h.clock.run(10_000);
      expect(h.calls).toHaveLength(1);
      expect(h.conn.online()).toBe(false);

      recover(h, net);
      net.cut = false;
      await h.clock.run(at - 20_000);
      expect(h.conn.online()).toBe(true);
      expect(roles(h.calls).slice(1)).toEqual([
        ['cloud:boxes_view', M31],
        ['cloud:boxes_view_reversed', M35],
      ]);
      expect(h.calls[1].at - T0).toBe(at);
      expect(statuses(h.states())).toEqual(accepted);
      expect(h.store.saves.at(-1)!.log['cloud:boxes_view']).toMatchObject({ count: 1, failures: 0 });
    });

    it('the same failure with the probe reaching the server (a blocked endpoint, CORS): one model_error attempt, the session keeps its connection and the consecutive failures exhaust it', async () => {
      let probes = 0;
      const h = setup({
        reply: (c) => (c.role === 'cloud:boxes_view_reversed' ? new TypeError('Failed to fetch') : VALUES),
        probe: () => {
          probes++;
          return true;
        },
      });
      await h.clock.run();
      expect(h.store.saves.at(-1)!.log['cloud:boxes_view_reversed']).toMatchObject({ count: 1, failures: 1, lastFailure: 'model_error', nextAt: T0 + 60_000 });
      expect(h.conn.online()).toBe(true);
      expect(probes).toBe(1);

      await h.clock.run(1_200_000);
      expect(reversedAt(h)).toEqual([0, 60_000, 300_000, 1_200_000]);
      expect(h.store.saves.at(-1)!.log['cloud:boxes_view_reversed']).toMatchObject({ count: 4, failures: 4, exhausted: true });
      expect(statuses(h.states())).toEqual(TYPES.map(() => ['needs_review', 'retries_exhausted']));
      expect(h.conn.online()).toBe(true);
      expect(probes).toBe(4);
    });

    it('a network failure in reading 2 notes nothing of it: reading 1 stays as it was', async () => {
      const net = { cut: false };
      const h = setup({
        reply: (c) => {
          if (c.role === 'cloud:boxes_view') net.cut = true;
          return net.cut && c.role === 'cloud:boxes_view_reversed' ? new TypeError('Failed to fetch') : VALUES;
        },
        probe: () => !net.cut,
      });
      await h.clock.run(10_000);
      expect(Object.keys(h.store.saves.at(-1)!.log)).toEqual(['cloud:boxes_view']);
      net.cut = false;
      await h.clock.run(10_000);
      expect(roles(h.calls).slice(2)).toEqual([['cloud:boxes_view_reversed', M35]]);
      expect(statuses(h.states())).toEqual(accepted);
    });
  });

  it('images that do not load: no call and a single claim until the slip changes', async () => {
    const h = setup({ images: [null] });
    await h.clock.run(1_000_000);
    expect(h.store.claims).toHaveLength(1);
    expect(h.calls).toHaveLength(0);
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run();
    expect(h.calls.map((c) => c.captureId)).toEqual(['cap-1b', 'cap-1b']);
  });

  it('images that do not load: a poke tries again', async () => {
    const h = setup({ images: [null] });
    await h.clock.run();
    expect(h.calls).toHaveLength(0);
    h.store.images.set(h.id, imagesOf(h.store.slips.get(h.id)!));
    h.engine.poke();
    await h.clock.run();
    expect(h.calls).toHaveLength(2);
  });

  it('stale claim: the slip is skipped until it changes, and the same round goes on with the next one', async () => {
    const h = setup({ slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.forcedClaim = (id) => (id === 'TCKT0001-1' ? 'stale' : undefined)) });
    await h.clock.run(10_000);
    expect(h.store.claims.map((c) => [c.slipId, c.result])).toEqual([
      ['TCKT0001-1', 'stale'],
      ['TCKT0001-2', 'claimed'],
    ]);
    expect(h.calls.every((c) => c.seat === 2)).toBe(true);
    h.store.forcedClaim = null;
    h.store.recapture('TCKT0001-1', 'cap-1b');
    await h.clock.run(10_000);
    expect(h.calls.filter((c) => c.seat === 1).map((c) => c.captureId)).toEqual(['cap-1b', 'cap-1b']);
  });

  it('renews the claim every 30 s while the slip lasts and releases it at the end', async () => {
    // The first call takes 70 s: the engine renews at 30 s and at 60 s.
    const h = setup({ reply: async (c, ctx) => (c.role === 'cloud:boxes_view' ? ctx.clock.sleep(70_000).then(() => VALUES) : VALUES) });
    await h.clock.run(70_000);
    expect(h.events.filter((e) => /^(claim|renew|save|release)/.test(e))).toEqual([
      `claim ${h.id}`,
      `renew ${h.id}`,
      `renew ${h.id}`,
      `save ${h.id}`,
      `release ${h.id}`,
    ]);
    await h.clock.run(200_000);
    expect(h.events.filter((e) => e.startsWith('renew'))).toHaveLength(2);
    expect([RENEW_MS, LEASE_MS]).toEqual([30_000, 120_000]);
  });

  it('stop: makes no more calls', async () => {
    const h = setup({ slips: [slipDoc(1), slipDoc(2)] });
    h.engine.stop();
    await h.clock.run(10_000);
    expect(h.calls).toHaveLength(0);
  });

  /** What happened since stop() was called. */
  async function stopAt(h: ReturnType<typeof setup>, ms: number): Promise<string[]> {
    await h.clock.run(ms);
    const mark = h.events.length;
    h.engine.stop();
    await h.clock.run(200_000);
    return h.events.slice(mark);
  }

  it.each([
    ['cloud', CLOUD_ROUTING, 'cloud:boxes_view'],
    ['local', LOCAL_ROUTING, 'nano:per_box'],
  ] as const)('stop during an ongoing %s call: no batch or saveAttempts afterwards, and the claim is released', async (_what, routing, role) => {
    // The first call takes 10 s; the engine stops at 5 s.
    const h = setup({ routing, reply: async (c, ctx) => (c.role === role && ctx.calls.length === 1 ? ctx.clock.sleep(10_000).then(() => VALUES) : VALUES) });
    const after = await stopAt(h, 5_000);
    expect(h.calls).toHaveLength(1);
    expect(after.filter((e) => /^(append|save|call)/.test(e))).toEqual([]);
    expect(after).toContain(`release ${h.id}`);
    expect(h.store.batches).toHaveLength(0);
    expect(h.store.saves).toHaveLength(0);
  });

  it('stop during the pacer wait: no call or saveAttempts, and the claim is released', async () => {
    // Slip 2 waits 4 s for its first call (the same model as slip 1); the engine stops at 2 s.
    const h = setup({ slips: [slipDoc(1), slipDoc(2)] });
    const after = await stopAt(h, 2_000);
    expect(h.calls.every((c) => c.seat === 1)).toBe(true);
    expect(after.filter((e) => /^(append|save|call)/.test(e))).toEqual([]);
    expect(after).toContain('release TCKT0001-2');
    expect(h.store.saves.map((s) => s.slipId)).toEqual(['TCKT0001-1']);
  });

  it('the readings that resolve the slip arrive between the plan and the claim: no call for that slip', async () => {
    const other = (readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string): ReadingBatchDoc => ({
      ticketId: TICKET,
      seat: 1,
      captureId: 'cap-1',
      deviceId: 'dev-b',
      readings: VALUES.map((raw, i) => ({ box: i + 1, readerId, kind: 'boxes_view', source: 'IN_CLOUD', model, raw, ms: 900, at: T0 - 5000 })),
    });
    const h = setup({
      prepare: (store) => {
        // The queue was still loading: the batches of this slip arrive while the claim goes to the server.
        store.onClaim = () => {
          store.onClaim = null;
          void store.append(other('cloud:boxes_view', M31));
          void store.append(other('cloud:boxes_view_reversed', M35));
        };
      },
    });
    await h.clock.run(10_000);
    expect(h.calls).toHaveLength(0);
    expect(h.store.claims).toHaveLength(1);
    expect(h.store.saves).toHaveLength(0);
    expect(h.events.at(-1)).toBe(`release ${h.id}`);
    expect(statuses(h.states())).toEqual(accepted);
  });
});

describe('a resolved slip does not go back to a model (task 18, F3)', () => {
  /** The batches of a local reading that resolves the slip: the two Nano readings agree on each box. */
  function localBatches(seat: number, roles: readonly ('nano:per_box' | 'nano:boxes_view')[] = ['nano:per_box', 'nano:boxes_view']): ReadingBatchDoc[] {
    return roles.map((readerId) => ({
      ticketId: TICKET,
      seat,
      captureId: `cap-${seat}`,
      deviceId: 'dev-b',
      readings: VALUES.map((raw, i): BoxReading => ({
        box: i + 1,
        readerId,
        kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view',
        source: 'ON_DEVICE',
        model: ON_DEVICE_MODEL,
        raw,
        at: T0 - 5000 + i,
      })),
    }));
  }
  const NANO_ROLES = [...[1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]), ['nano:boxes_view', ON_DEVICE_MODEL]];
  const CLOUD_ROLES = [
    ['cloud:boxes_view', M31],
    ['cloud:boxes_view_reversed', M35],
  ];

  /** What the engine did with the slips: calls, claims, batches and saved logs. */
  const work = (h: ReturnType<typeof setup>) => [h.calls.length, h.store.claims.length, h.store.batches.length, h.store.saves.length];

  it.each([
    ['local → cloud', LOCAL_ROUTING, CLOUD_ROUTING, NANO_ROLES],
    ['cloud → local', CLOUD_ROUTING, LOCAL_ROUTING, CLOUD_ROLES],
  ] as const)('changes the recipe (%s) with the slip resolved: no call, no claim', async (_what, first, then, firstRoles) => {
    const h = setup({ routing: first });
    await h.clock.run();
    expect(roles(h.calls)).toEqual(firstRoles);
    expect(statuses(h.states())).toEqual(accepted);
    const before = work(h);

    h.state.routing = then;
    h.engine.poke();
    await h.clock.run(2_000_000);
    expect(work(h)).toEqual(before);
    expect(statuses(h.states())).toEqual(accepted);
    expect(h.progress.at(-1)).toMatchObject({ done: 1, total: 1 });
  });

  it('"Read now in the cloud" with the slip resolved on the device: no call, no claim', async () => {
    const h = setup({ routing: LOCAL_ROUTING });
    await h.clock.run();
    expect(roles(h.calls)).toEqual(NANO_ROLES);
    const before = work(h);

    h.state.forced = true;
    h.engine.poke();
    await h.clock.run(2_000_000);
    expect(work(h)).toEqual(before);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('"Read now in the cloud" with the slip open (a single local reading): it is read in the cloud, as until now', async () => {
    const h = setup({ routing: LOCAL_ROUTING, forced: true, prepare: (store) => store.batches.push(...localBatches(1, ['nano:per_box'])) });
    expect(statuses(h.states())).toEqual(TYPES.map(() => ['pending', null]));
    await h.clock.run();
    expect(roles(h.calls)).toEqual(CLOUD_ROLES);
    expect(h.progress[0]).toMatchObject({ slipId: h.id, recipe: 'cloud' });
  });

  it('a new capture of a resolved slip is another slip: it is read with the recipe of the moment', async () => {
    const h = setup({ routing: LOCAL_ROUTING });
    await h.clock.run();
    h.state.forced = true;
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run();
    expect(h.calls.slice(NANO_ROLES.length).map((c) => [c.role, c.model, c.captureId])).toEqual(CLOUD_ROLES.map(([role, model]) => [role, model, 'cap-1b']));
    expect(statuses(h.states())).toEqual(accepted);
  });

  // Controller's amendment: a box to review that another reading can resolve (retries_exhausted, same_model)
  // leaves the slip open; one that another reading does not change (arbiter_unconfirmed, crop_flagged…) does not.
  /** Nano reads each box, but its view fails without a retry: all five end up in review with retries_exhausted. */
  const viewFails: ReplyFn = (c) => (c.role === 'nano:boxes_view' ? { text: '{"answers":[]}', source: 'IN_CLOUD' } : VALUES);
  const exhausted = TYPES.map(() => ['needs_review', 'retries_exhausted']);
  const NANO_BOXES = [1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]);

  it.each([
    ['"Read now in the cloud"', (h: ReturnType<typeof setup>) => (h.state.forced = true)],
    ['a recipe change (local → cloud)', (h: ReturnType<typeof setup>) => (h.state.routing = CLOUD_ROUTING)],
  ])('a slip with boxes exhausted on the device (retries_exhausted) is read in the cloud with %s', async (_what, change) => {
    const h = setup({ routing: LOCAL_ROUTING, reply: viewFails });
    await h.clock.run();
    expect(roles(h.calls)).toEqual([...NANO_BOXES, ['nano:boxes_view', ON_DEVICE_MODEL]]);
    expect(statuses(h.states())).toEqual(exhausted);
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(6);

    change(h);
    h.engine.poke();
    await h.clock.run();
    expect(roles(h.calls).slice(6)).toEqual(CLOUD_ROLES);
    expect(statuses(h.states())).toEqual(accepted);
  });

  const closedCases: [string, Setup, string[][]][] = [
    [
      'arbiter_unconfirmed',
      { routing: LOCAL_ROUTING, reply: (c) => (c.role === 'nano:boxes_view' ? VALUES.map((v, i) => (i === 1 ? '1' : v)) : VALUES) },
      [...NANO_ROLES, ['cloud:arbiter', M35]],
    ],
    ['crop_flagged', { slips: [slipDoc(1, { cropFlags: [false, true, false, false, false] })] }, CLOUD_ROLES],
  ];
  it.each(closedCases)('a slip whose only box in review is %s does not go back to a model, neither forced nor with another recipe', async (reason, o, firstRoles) => {
    const h = setup(o);
    await h.clock.run();
    expect(roles(h.calls)).toEqual(firstRoles);
    expect(statuses(h.states())).toEqual(accepted.map((s, i) => (i === 1 ? ['needs_review', reason] : s)));
    const before = work(h);

    h.state.forced = true;
    h.engine.poke();
    await h.clock.run(2_000_000);
    h.state.forced = false;
    h.state.routing = h.state.routing === CLOUD_ROUTING ? LOCAL_ROUTING : CLOUD_ROUTING;
    h.engine.poke();
    await h.clock.run(2_000_000);
    expect(work(h)).toEqual(before);
  });

  it('demo: a sample slip resolved on the device counts no cloud call, with the cloud recipe or forced', async () => {
    const recorded: RecordedReadings = {
      ticketId: TICKET,
      slips: { '1': VALUES.map((raw, i): BoxReading => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw, at: 50 })) },
    };
    for (const [routing, forced] of [
      [CLOUD_ROUTING, false],
      [LOCAL_ROUTING, true],
    ] as const) {
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, routing, forced, prepare: (store) => store.batches.push(...localBatches(1)) });
      expect(statuses(h.states())).toEqual(accepted);
      await h.clock.run(2_000_000);
      expect(h.store.cloudCalls).toBe(0);
      expect(h.calls).toHaveLength(0);
      expect(h.store.claims).toHaveLength(0);
      expect(h.store.batches).toHaveLength(2);
      h.engine.stop();
    }
  });
});

describe('"Read now in the cloud" re-arms the exhausted cloud readings, once per request (M3)', () => {
  const exhaustedStates = TYPES.map(() => ['needs_review', 'retries_exhausted']);
  /** What the page does when asked: the mark of the exhausted cloud keys of the current capture. */
  const press = (h: ReturnType<typeof setup>) => h.store.update(h.id, { cloudRearm: cloudRearmFor(h.store.slips.get(h.id)!) });
  const reversed = (h: ReturnType<typeof setup>) => h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0);

  it('a slip with reading 2 exhausted receives a new round for each request, and only one; the earlier failures stay counted', async () => {
    let fixed = false;
    const h = setup({ reply: (c) => (c.role === 'cloud:boxes_view_reversed' && !fixed ? new Error('internal') : VALUES) });
    await h.clock.run(1_200_000);
    expect(reversed(h)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(statuses(h.states())).toEqual(exhaustedStates);
    // Without a request, nothing reopens it.
    await h.clock.run(1_000_000);
    expect(reversed(h)).toHaveLength(4);

    press(h);
    await h.clock.run(1_200_000);
    expect(reversed(h).slice(4)).toEqual([2_200_000, 2_260_000, 2_500_000, 3_400_000]);
    expect(h.store.saves.at(-1)!.log['cloud:boxes_view_reversed']).toMatchObject({ count: 4, failures: 8, exhausted: true });
    expect(statuses(h.states())).toEqual(exhaustedStates);
    await h.clock.run(10_000_000);
    expect(reversed(h)).toHaveLength(8);

    fixed = true;
    press(h);
    await h.clock.run(10_000);
    expect(reversed(h)).toHaveLength(9);
    expect(statuses(h.states())).toEqual(accepted);
  });

  /** The slip of capture `cap-1` with reading 1 done and reading 2 exhausted (four failures, the last at T0 − 1 s). */
  function exhaustedSlip(rearm: SlipDoc['cloudRearm']): Setup & { slips: [SlipDoc] } {
    const at = T0 - 1000;
    const log: AttemptLog = {
      'cloud:boxes_view': { count: 1, failures: 0, nextAt: T0 - 50_000, exhausted: false, lastFailure: null, models: [M31] },
      'cloud:boxes_view_reversed': { count: 4, failures: 4, nextAt: at, exhausted: true, lastFailure: 'model_error', models: [M35, M31, M35, M31] },
    };
    const slip = slipDoc(1, { attempts: { captureId: 'cap-1', log, exhaustedBoxes: [1, 2, 3, 4, 5] }, cloudRearm: rearm });
    const batch: ReadingBatchDoc = {
      ticketId: TICKET,
      seat: 1,
      captureId: 'cap-1',
      deviceId: 'dev-b',
      readings: VALUES.map((raw, i) => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw, at: T0 - 100_000 })),
    };
    return { slips: [slip], prepare: (store) => store.batches.push(batch) };
  }

  it('the mark stays saved in the slip: another page load (a new engine) applies it', async () => {
    const h = setup(exhaustedSlip({ captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }));
    expect(statuses(h.states())).toEqual(exhaustedStates);
    await h.clock.run();
    expect(roles(h.calls)).toEqual([['cloud:boxes_view_reversed', M35]]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it.each([
    ['a mark already used (the key was exhausted again afterwards)', { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 9000 } } }],
    ['the mark of another capture', { captureId: 'cap-0', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }],
    ['no mark', null],
  ] as const)('%s re-arms nothing', async (_what, rearm) => {
    const h = setup(exhaustedSlip(rearm));
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(0);
    expect(statuses(h.states())).toEqual(exhaustedStates);
  });

  it('cloudRearmFor: the exhausted cloud keys of the current capture, with their count and their time; with none, null', () => {
    const [slip] = exhaustedSlip(null).slips;
    expect(cloudRearmFor(slip)).toEqual({ captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } });
    expect(cloudRearmFor(slipDoc(1))).toBeNull();
    // A record of another capture does not count.
    expect(cloudRearmFor({ ...slip, captureId: 'cap-2' })).toBeNull();
    // The exhausted local keys are not cloud ones.
    const local: AttemptLog = { 'nano:per_box#1': { count: 1, failures: 1, nextAt: T0, exhausted: true, lastFailure: 'route_violation', models: [ON_DEVICE_MODEL] } };
    expect(cloudRearmFor(slipDoc(1, { attempts: { captureId: 'cap-1', log: local, exhaustedBoxes: [] } }))).toBeNull();
  });
});

describe('the claim has a deadline (M5)', () => {
  const leaseEvents = (h: ReturnType<typeof setup>) => h.events.filter((e) => /^(claim|renew|release)/.test(e));
  /** The six calls of the local recipe with reading 2 of Nano (5 nano:per_box and nano:boxes_view), at time `at`. */
  const nanoPlanAt = (at: number) => Array.from({ length: 6 }, () => at);

  it('a claim transaction that never finishes: at 20 s the engine reads a Nano-only slip without a claim, as if offline, and goes on with the next slip', async () => {
    const h = setup({ routing: LOCAL_ROUTING, slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.claimHold = new Promise(() => {})) });
    await h.clock.run(CLAIM_TIMEOUT_MS - 1);
    expect(h.calls).toHaveLength(0);
    await h.clock.run(1);
    expect(h.calls.filter((c) => c.seat === 1).map((c) => c.at - T0)).toEqual(nanoPlanAt(20_000));
    await h.clock.run(CLAIM_TIMEOUT_MS + 10_000);
    expect(h.calls.filter((c) => c.seat === 2).map((c) => c.at - T0)).toEqual(nanoPlanAt(40_000));
    // With no claim taken there is nothing to renew or release.
    expect(leaseEvents(h)).toEqual([`claim ${h.ids[0]}`, `claim ${h.ids[1]}`]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[1]))).toEqual(accepted);
    expect(CLAIM_TIMEOUT_MS).toBe(20_000);
  });

  it('a claim transaction that never finishes, with cloud calls: at 20 s the engine does not read, probes, and claims it again at UNCLAIMED_RETRY_MS', async () => {
    let probes = 0;
    const h = setup({
      prepare: (s) => (s.claimHold = new Promise(() => {})),
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run(CLAIM_TIMEOUT_MS + UNCLAIMED_RETRY_MS - 1);
    expect(leaseEvents(h)).toEqual([`claim ${h.id}`]);
    expect(probes).toBe(1);
    await h.clock.run(1);
    expect(leaseEvents(h)).toEqual([`claim ${h.id}`, `claim ${h.id}`]);
    expect(h.calls).toHaveLength(0);
    expect(h.conn.online()).toBe(true);
  });

  it('a claim that is taken late stays at its deadline: it expires at LEASE_MS from the request, the engine neither renews nor releases it, and this device takes it again', async () => {
    let settle = () => {};
    const h = setup({ routing: LOCAL_ROUTING, prepare: (s) => (s.claimHold = new Promise<void>((resolve) => (settle = resolve))) });
    void h.clock.sleep(25_000).then(() => settle());
    await h.clock.run(30_000);
    expect(h.calls.map((c) => c.at - T0)).toEqual(nanoPlanAt(20_000));
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([['claimed', 0]]);
    expect(h.store.slips.get(h.id)!.claim).toEqual({ deviceId: DEVICE, until: T0 + LEASE_MS });
    await h.clock.run(200_000);
    expect(leaseEvents(h)).toEqual([`claim ${h.id}`]);

    // A new capture of the slip: this device claims it even if the late claim were still valid.
    h.store.claimHold = null;
    h.store.update(h.id, { claim: { deviceId: DEVICE, until: h.clock.now() + LEASE_MS } });
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run(10_000);
    expect(h.store.claims.at(-1)!.result).toBe('claimed');
  });
});

describe('with a connection and no claim, a slip with cloud calls is not read (D2)', () => {
  it('online, the claim gives offline and the slip has cloud calls; the probe reaches: it does not read, and claims it again at UNCLAIMED_RETRY_MS', async () => {
    let probes = 0;
    const h = setup({
      prepare: (s) => (s.forcedClaim = () => 'offline'),
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run(UNCLAIMED_RETRY_MS - 1);
    expect(h.calls).toHaveLength(0);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([['offline', 0]]);
    expect(probes).toBe(1);
    expect(h.conn.online()).toBe(true);
    await h.clock.run(1);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([
      ['offline', 0],
      ['offline', UNCLAIMED_RETRY_MS],
    ]);
    expect(h.calls).toHaveLength(0);

    // When the claim is taken, the slip is read with it.
    h.store.forcedClaim = null;
    await h.clock.run(UNCLAIMED_RETRY_MS);
    expect(h.store.claims.at(-1)!.result).toBe('claimed');
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(UNCLAIMED_RETRY_MS).toBe(5_000);
  });

  it('online, the claim gives offline and the probe does not reach: it does not read, and the session goes offline', async () => {
    const h = setup({ prepare: (s) => (s.forcedClaim = () => 'offline'), probe: () => false });
    await h.clock.run(60_000);
    expect(h.calls).toHaveLength(0);
    expect(h.conn.online()).toBe(false);
    expect(h.store.claims.map((c) => c.result)).toEqual(['offline']);
  });

  it('online, the claim gives offline and the plan is Nano-only: it reads without a claim, as today', async () => {
    let probes = 0;
    const h = setup({
      routing: LOCAL_ROUTING,
      prepare: (s) => (s.forcedClaim = () => 'offline'),
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run();
    expect(h.calls.map((c) => [c.role, c.box ?? null])).toEqual([...[1, 2, 3, 4, 5].map((n) => ['nano:per_box', n]), ['nano:boxes_view', null]]);
    expect(h.store.claims.map((c) => c.result)).toEqual(['offline']);
    expect(probes).toBe(0);
    // With no claim taken there is nothing to renew or release.
    expect(h.events.filter((e) => /^(renew|release)/.test(e))).toEqual([]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('online, the claim gives offline on a Nano-only plan that gains cloud calls while the claim waits: it does not read the new plan, and claims it again at UNCLAIMED_RETRY_MS', async () => {
    let probes = 0;
    let settle = () => {};
    const h = setup({
      routing: LOCAL_ROUTING,
      prepare: (s) => {
        s.forcedClaim = () => 'offline';
        s.claimHold = new Promise<void>((resolve) => (settle = resolve));
      },
      probe: () => {
        probes++;
        return true;
      },
    });
    // The survey planned the slip Nano-only; while its claim is on the way, the teacher presses "Read now in the cloud".
    h.state.forced = true;
    settle();
    await h.clock.run(UNCLAIMED_RETRY_MS - 1);
    expect(h.calls).toHaveLength(0);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([['offline', 0]]);
    expect(probes).toBe(1);
    expect(h.conn.online()).toBe(true);
    await h.clock.run(1);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([
      ['offline', 0],
      ['offline', UNCLAIMED_RETRY_MS],
    ]);
    expect(h.calls).toHaveLength(0);
  });
});

describe('two readers of a capture do not overwrite the attempts of each other (D3)', () => {
  it('saveAttempts receives only the keys that this reading noted', async () => {
    // Another device already noted a cloud key of this capture, and it arrived with the queue before this device read
    // it.
    const other: AttemptLog = { 'cloud:boxes_view': { count: 1, failures: 0, nextAt: T0 + 60_000, exhausted: false, lastFailure: null, models: [M31] } };
    const h = setup({ routing: LOCAL_ROUTING, slips: [slipDoc(1, { attempts: { captureId: 'cap-1', log: other, exhaustedBoxes: [] } })] });
    await h.clock.run();
    expect(h.store.saves).toHaveLength(1);
    const [saved] = h.store.saves;
    expect(saved.touched).toEqual([...[1, 2, 3, 4, 5].map((n) => `nano:per_box#${n}`), 'nano:boxes_view']);
    // The record goes whole, with the key of the other device: what changes is which keys are written.
    expect(saved.log['cloud:boxes_view']).toEqual(other['cloud:boxes_view']);
  });
});

describe('the demo under outages: recorded reading and a failing count (D4, D5)', () => {
  const recorded: RecordedReadings = {
    ticketId: TICKET,
    slips: {
      '1': [
        ...VALUES.map((raw, i): BoxReading => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw, ms: 900, at: 50 })),
        ...VALUES.map((raw, i): BoxReading => ({ box: i + 1, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: M35, raw, ms: 800, at: 70 })),
      ],
    },
  };
  const isRecorded = (b: ReadingBatchDoc) => b.readings.every((r) => r.source === 'RECORDED');
  const recordedSeats = (h: ReturnType<typeof setup>) => h.store.batches.filter(isRecorded).map((b) => b.seat);
  const cloudFails: ReplyFn = (c) => (c.role.startsWith('cloud:') ? new Error('model overloaded') : VALUES);
  const reversedFails: ReplyFn = (c) => (c.role === 'cloud:boxes_view_reversed' ? new Error('internal') : VALUES);
  const exhaustedStates = TYPES.map(() => ['needs_review', 'retries_exhausted']);
  const attempts = (over: Partial<RoleAttempts>): RoleAttempts => ({ count: 1, failures: 1, nextAt: T0 - 1000, exhausted: false, lastFailure: 'model_error', models: [M31], ...over });
  const withLog = (log: AttemptLog): Partial<SlipDoc> => ({ attempts: { captureId: 'cap-1', log, exhaustedBoxes: [] } });
  const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });

  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('demo, sample slip: the second model_error failure of a cloud key brings the recorded reading and no more cloud calls to that slip', async () => {
    const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, reply: cloudFails });
    await h.clock.run();
    // One failure of each reading: not yet.
    expect(h.store.batches).toHaveLength(0);
    await h.clock.run(60_000);
    expect(h.calls.map((c) => [c.role, c.at - T0])).toEqual([
      ['cloud:boxes_view', 0],
      ['cloud:boxes_view_reversed', 0],
      ['cloud:boxes_view', 60_000],
    ]);
    // The recorded batch arrives after the second failed attempt, and reading 2 no longer goes out.
    const second = h.events.lastIndexOf(h.events.filter((e) => e.startsWith('call cloud:boxes_view ')).at(-1)!);
    expect(h.events.slice(second + 1).filter((e) => /^(call|append)/.test(e))).toEqual(['append 1 cloud:boxes_view,cloud:boxes_view_reversed']);
    expect(recordedSeats(h)).toEqual([1]);
    expect(h.store.batches).toHaveLength(1);
    expect(statuses(h.states())).toEqual(accepted);
    // The recorded reading is not an attempt: the log only has what went out to the model.
    const last = h.store.saves.at(-1)!;
    expect(last.touched).toEqual(['cloud:boxes_view']);
    expect(last.log['cloud:boxes_view']).toMatchObject({ count: 2, failures: 2, lastFailure: 'model_error' });
    expect(last.log['cloud:boxes_view_reversed']).toMatchObject({ count: 1, failures: 1 });
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(3);
    expect(h.store.batches).toHaveLength(1);
  });

  it.each([
    ['reading 2 exhausted and reading 1 without attempts', { 'cloud:boxes_view_reversed': attempts({ count: 4, failures: 4, exhausted: true, models: [M35, M31, M35, M31] }) }],
    ['both exhausted (no cloud call in the plan)', {
      'cloud:boxes_view': attempts({ count: 4, failures: 4, exhausted: true, models: [M31, M31, M31, M35] }),
      'cloud:boxes_view_reversed': attempts({ count: 1, failures: 1, exhausted: true, lastFailure: 'bad_shape', models: [M35] }),
    }],
    ['reading 1 with two model_error failures (from an earlier session)', { 'cloud:boxes_view': attempts({ count: 2, failures: 2, nextAt: T0 + 200_000, models: [M31, M35] }) }],
  ] as const)('demo, sample slip with an exhausted key in the stored log: it receives the recorded one without calling (%s)', async (_what, log) => {
    const h = setup({ slips: [slipDoc(1, { sample: true, ...withLog(log) })], isDemo: true, recorded });
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(0);
    expect(h.store.countTries).toBe(0);
    expect(recordedSeats(h)).toEqual([1]);
    expect(h.store.batches).toHaveLength(1);
    expect(statuses(h.states())).toEqual(accepted);
    expect(h.store.saves.at(-1)!.touched).toEqual([]);
  });

  it('demo, own photo: two failures bring no recorded reading; it goes on with the retries and, when exhausted, goes to review (retries_exhausted)', async () => {
    const h = setup({ isDemo: true, recorded, reply: reversedFails });
    await h.clock.run(1_200_000);
    expect(h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(h.store.saves.at(-1)!.log['cloud:boxes_view_reversed']).toMatchObject({ count: 4, failures: 4, exhausted: true });
    expect(statuses(h.states())).toEqual(exhaustedStates);
  });

  it('outside the demo, a slip with sample: true: never receives a recorded reading', async () => {
    const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: false, recorded, reply: reversedFails });
    await h.clock.run(1_200_000);
    expect(h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(statuses(h.states())).toEqual(exhaustedStates);
    await h.clock.run(10_000_000);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
  });

  it('a network failure confirmed by the probe does not count for the outage', async () => {
    const FETCH_FAILED = 'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/models/m:generateContent: Failed to fetch (AI/fetch-error)';
    const net = { cut: true };
    // Reading 1 already failed once with model_error: one more noted failure would bring the recorded reading.
    const before = attempts({});
    const h = setup({
      slips: [slipDoc(1, { sample: true, ...withLog({ 'cloud:boxes_view': before }) })],
      isDemo: true,
      recorded,
      reply: () => (net.cut ? new Error(FETCH_FAILED) : VALUES),
      probe: () => !net.cut,
    });
    await h.clock.run(10_000);
    expect(roles(h.calls)).toEqual([['cloud:boxes_view', M35]]);
    expect(h.conn.online()).toBe(false);
    expect(h.store.saves.at(-1)!.log['cloud:boxes_view']).toEqual(before);
    expect(h.store.batches).toHaveLength(0);

    // With the network back, the slip goes on like any other (its pair of the same model is re-read after a minute).
    net.cut = false;
    await h.clock.run(200_000);
    expect(h.conn.online()).toBe(true);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('demo: three consecutive counts that fail without being the network leave the cloud paused as uncountable for 10 minutes; sample slips receive the recorded one and own ones wait; progress.demoUncountable is true', async () => {
    expect([UNCOUNTABLE_AFTER, UNCOUNTABLE_PAUSE_MS]).toEqual([3, 600_000]);
    const own = slipDoc(3);
    const h = setup({
      slips: [slipDoc(1, { sample: true }), own, slipDoc(2, { sample: true })],
      isDemo: true,
      recorded: { ...recorded, slips: { ...recorded.slips, '2': recorded.slips['1'] } },
      prepare: (s) => (s.countFails = denied),
    });
    // The first two failures pause the cloud a minute each, as today.
    await h.clock.run(119_999);
    expect(h.store.countTries).toBe(2);
    expect(h.progress.at(-1)).toMatchObject({ demoLimit: false, demoUncountable: false });
    expect(h.store.batches).toHaveLength(0);

    await h.clock.run(1);
    expect(h.store.countTries).toBe(3);
    expect(recordedSeats(h)).toEqual([1]);
    expect(warn).toHaveBeenCalledWith('reading engine: the demo count failed 3 times in a row; the cloud waits 10 minutes', denied);
    // During the pause, each sample slip receives the recorded reading without counting again (the second, after the
    // turn of the model in the pacer); the own one waits without calls.
    await h.clock.run(10_000);
    expect(h.store.countTries).toBe(3);
    expect(h.calls).toHaveLength(0);
    expect(recordedSeats(h)).toEqual([1, 2]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[2]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[1]))).toEqual(TYPES.map(() => ['pending', null]));
    expect(h.progress.at(-1)).toMatchObject({ slipId: null, demoLimit: false, demoUncountable: true });
    expect(transparencyCounts([], h.store.batches, h.ids.map((id) => h.store.slip(id).slip.attempts.log)).calls.failed).toBe(0);

    // Ten minutes without counting; when the pause expires, the count is tried again.
    await h.clock.run(T0 + 120_000 + UNCOUNTABLE_PAUSE_MS - 1 - h.clock.now());
    expect(h.store.countTries).toBe(3);
    expect(h.calls).toHaveLength(0);
    h.store.countFails = null;
    await h.clock.run(1);
    expect(h.calls.map((c) => [c.seat, c.role, c.at - T0])).toEqual([
      [3, 'cloud:boxes_view', 720_000],
      [3, 'cloud:boxes_view_reversed', 720_000],
    ]);
    expect(statuses(h.states(h.ids[1]))).toEqual(accepted);
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: false });
  });

  it('demo: a count that goes well resets the consecutive failures to zero', async () => {
    const ref: { store?: MemoryStore } = {};
    const h = setup({
      slips: [slipDoc(1), slipDoc(2)],
      isDemo: true,
      prepare: (s) => {
        ref.store = s;
        s.countFails = denied;
      },
      // While slip 1 is read, the count fails again: slip 2 finds it failing.
      reply: (c) => {
        if (c.seat === 1 && c.role === 'cloud:boxes_view_reversed') ref.store!.countFails = denied;
        return VALUES;
      },
    });
    await h.clock.run(60_000);
    expect(h.store.countTries).toBe(2);
    // A count that goes well (slip 1 is read), and then two more failures.
    h.store.countFails = null;
    await h.clock.run(60_000 + 4_000 + 60_000);
    expect(h.calls.filter((c) => c.seat === 1)).toHaveLength(2);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(h.store.countTries).toBe(2 + 2 + 2);
    // They are two in a row, not four: the cloud waits a minute, not ten.
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: false });
    await h.clock.run(60_000);
    expect(h.store.countTries).toBe(7);
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: true });
  });

  it('demo: a UsageTimeoutError counts as a failure of the count that is not a network one', async () => {
    let probes = 0;
    const timeout = new UsageTimeoutError(10_000);
    const h = setup({
      isDemo: true,
      prepare: (s) => (s.countFails = timeout),
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run(59_999);
    expect(h.store.countTries).toBe(1);
    expect(warn).toHaveBeenCalledWith('reading engine: could not count a demo call; the cloud waits one minute', timeout);
    await h.clock.run(60_001);
    expect(h.store.countTries).toBe(3);
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: true });
    // Not even a probe: it is not a network outage, and the session keeps its connection.
    expect(probes).toBe(0);
    expect(h.conn.online()).toBe(true);
    expect(h.calls).toHaveLength(0);
  });

  // Task 2b: the anonymous account of the demo lives only in this browser and the engine runs in one tab at a time (the
  // lock `tiza-reading-engine`), so the reason for the claim (D2: two devices that read the same capture and spend the
  // cloud quota twice) does not apply. With Firestore down and Hosting up, the claim gave `offline`, the engine skipped
  // the slip before admit() and the failing count (D5) never arrived.
  it('demo: the engine never calls store.claim, and reads the slip', async () => {
    let claim: ReturnType<typeof vi.spyOn> | undefined;
    const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, prepare: (s) => (claim = vi.spyOn(s, 'claim')) });
    await h.clock.run(10_000);
    expect(claim).not.toHaveBeenCalled();
    expect(h.events.filter((e) => /^(claim|renew|release)/.test(e))).toEqual([]);
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(recordedSeats(h)).toEqual([]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('demo: with the claim store failing like Firestore down, three account failures that are not the network pause the cloud as uncountable and the sample slips get the recorded reading', async () => {
    let claim: ReturnType<typeof vi.spyOn> | undefined;
    let probes = 0;
    const timeout = new UsageTimeoutError(10_000);
    const h = setup({
      slips: [slipDoc(1, { sample: true }), slipDoc(3), slipDoc(2, { sample: true })],
      isDemo: true,
      recorded: { ...recorded, slips: { ...recorded.slips, '2': recorded.slips['1'] } },
      prepare: (s) => {
        // Firestore down: the claim gives offline and the demo count fails without being the network (D7: the 10 s
        // deadline).
        s.forcedClaim = () => 'offline';
        s.countFails = timeout;
        claim = vi.spyOn(s, 'claim');
      },
      // Hosting is still up: the probe reaches the origin.
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run(200_000);
    expect(claim).not.toHaveBeenCalled();
    expect(h.store.countTries).toBe(UNCOUNTABLE_AFTER);
    expect(h.calls).toHaveLength(0);
    expect(probes).toBe(0);
    expect(h.progress.at(-1)).toMatchObject({ demoLimit: false, demoUncountable: true });
    // A recorded batch for each sample slip; the own photo, without it, waits.
    expect(recordedSeats(h).sort()).toEqual([1, 2]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[2]))).toEqual(accepted);
    expect(h.store.slip(h.ids[1]).readings).toEqual([]);
    expect(statuses(h.states(h.ids[1]))).toEqual(TYPES.map(() => ['pending', null]));
  });

  it('outside the demo, the claim rules of Task 1 are unchanged', async () => {
    // The same outside the demo: with a connection and no claim, the slip with cloud calls is not read (D2). It is
    // probed, claimed again every UNCLAIMED_RETRY_MS, and the demo count is never requested.
    let probes = 0;
    const h = setup({
      slips: [slipDoc(1, { sample: true })],
      isDemo: false,
      recorded,
      prepare: (s) => {
        s.forcedClaim = () => 'offline';
        s.countFails = new UsageTimeoutError(10_000);
      },
      probe: () => {
        probes++;
        return true;
      },
    });
    await h.clock.run(2 * UNCLAIMED_RETRY_MS);
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([
      ['offline', 0],
      ['offline', UNCLAIMED_RETRY_MS],
      ['offline', 2 * UNCLAIMED_RETRY_MS],
    ]);
    expect(probes).toBe(3);
    expect(h.store.countTries).toBe(0);
    expect(h.calls).toHaveLength(0);
    expect(h.store.batches).toHaveLength(0);

    // With the claim taken, it is read with it: it is renewed while it lasts and released at the end.
    h.store.forcedClaim = null;
    h.store.countFails = null;
    await h.clock.run(UNCLAIMED_RETRY_MS);
    expect(h.store.claims.at(-1)!.result).toBe('claimed');
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(h.events.filter((e) => e.startsWith('release'))).toEqual([`release ${h.id}`]);
    expect(recordedSeats(h)).toEqual([]);
  });
});

describe('the claim is released in the background (task 18, amendment F4)', () => {
  it('the next slip starts even though the claim of the previous one is still being released', async () => {
    const h = setup({ slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.releaseHold = new Promise(() => {})) });
    await h.clock.run(10_000);
    expect(h.calls.map((c) => [c.seat, c.role])).toEqual([
      [1, 'cloud:boxes_view'],
      [1, 'cloud:boxes_view_reversed'],
      [2, 'cloud:boxes_view'],
      [2, 'cloud:boxes_view_reversed'],
    ]);
    expect(h.events.filter((e) => e.startsWith('release'))).toEqual(['release TCKT0001-1', 'release TCKT0001-2']);
  });

  it('while its claim is being released, the same slip is not claimed again; once released, it goes on with the rest of its plan', async () => {
    let free = () => {};
    const h = setup({
      routing: LOCAL_ROUTING,
      reply: (c, { calls }) => (c.role === 'nano:per_box' && c.box === 1 && calls.length === 1 ? new Error('session destroyed') : VALUES),
      prepare: (s) => (s.releaseHold = new Promise<void>((resolve) => (free = resolve))),
    });
    await h.clock.run(10_000);
    // A local failure returns the slip to the queue with the rest of its plan ready: it waits for the claim to be
    // released.
    expect(h.calls.map((c) => [c.role, c.box])).toEqual([['nano:per_box', 1]]);
    expect(h.store.claims).toHaveLength(1);

    h.store.releaseHold = null;
    free();
    await h.clock.run(10_000);
    expect(h.store.claims.map((c) => c.result)).toEqual(['claimed', 'claimed']);
    expect(h.calls.map((c) => [c.role, c.box ?? null]).slice(1, 3)).toEqual([
      ['nano:per_box', 2],
      ['nano:per_box', 3],
    ]);
  });

  it('a failure when releasing the claim goes to the console and the engine goes on with the next slip', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const h = setup({ slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.releaseError = new Error('permission-denied')) });
      await h.clock.run(10_000);
      expect(h.calls.filter((c) => c.seat === 2)).toHaveLength(2);
      expect(consoleError).toHaveBeenCalledWith('reading engine: could not release TCKT0001-1', h.store.releaseError);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('queueSlip', () => {
  it('carries only the readings of the current capture, with their box, and the types in the order of the questions', () => {
    const slip = slipDoc(1);
    const reading = (box: number, raw: string): BoxReading => ({ box, readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at: 1 });
    const batches: ReadingBatchDoc[] = [
      { ticketId: TICKET, seat: 1, captureId: 'cap-1', deviceId: 'd', readings: [reading(1, '48'), reading(2, '7')] },
      { ticketId: TICKET, seat: 1, captureId: 'cap-old', deviceId: 'd', readings: [reading(1, '99')] },
      { ticketId: TICKET, seat: 2, captureId: 'cap-1', deviceId: 'd', readings: [reading(1, '98')] },
      { ticketId: 'OTRO0001', seat: 1, captureId: 'cap-1', deviceId: 'd', readings: [reading(1, '97')] },
    ];
    const shuffled = { questions: [QUESTIONS[2], QUESTIONS[0], QUESTIONS[4], QUESTIONS[1], QUESTIONS[3]], language: 'en' as const };
    expect(queueSlip('TCKT0001-1', slip, shuffled, batches)).toEqual({
      id: 'TCKT0001-1',
      slip,
      types: TYPES,
      language: 'en',
      readings: [reading(1, '48'), reading(2, '7')],
    });
  });
});

describe('recordedBatch', () => {
  const r = (box: number, at: number, readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string): BoxReading => ({
    box,
    readerId,
    kind: 'boxes_view',
    source: 'IN_CLOUD',
    model,
    raw: `v${box}`,
    ms: 500,
    at,
  });
  const rec: RecordedReadings = { ticketId: TICKET, slips: { '1': [r(1, 900, 'cloud:boxes_view_reversed', M35), r(1, 100, 'cloud:boxes_view', M31), r(2, 100, 'cloud:boxes_view', M31)] } };

  it('null with another ticket, with a slip that is not a sample or without readings for that seat number', () => {
    expect(recordedBatch(rec, slipDoc(1, { sample: true, ticketId: 'OTRO0001' }), DEVICE, T0)).toBeNull();
    expect(recordedBatch(rec, slipDoc(1, { sample: false }), DEVICE, T0)).toBeNull();
    expect(recordedBatch(rec, slipDoc(2, { sample: true }), DEVICE, T0)).toBeNull();
    expect(recordedBatch({ ...rec, slips: { '1': [] } }, slipDoc(1, { sample: true }), DEVICE, T0)).toBeNull();
  });

  it('the recorded readings as RECORDED, with the current capture, `at` from now in the same order, and the same role, model and raw', () => {
    const batch = recordedBatch(rec, slipDoc(1, { sample: true, captureId: 'cap-9' }), DEVICE, T0);
    expect(batch).toEqual({
      ticketId: TICKET,
      seat: 1,
      captureId: 'cap-9',
      deviceId: DEVICE,
      readings: [
        { ...r(1, 900, 'cloud:boxes_view_reversed', M35), source: 'RECORDED', at: T0 + 1 },
        { ...r(1, 100, 'cloud:boxes_view', M31), source: 'RECORDED', at: T0 },
        { ...r(2, 100, 'cloud:boxes_view', M31), source: 'RECORDED', at: T0 },
      ],
    });
  });
});

describe('outageSeen', () => {
  const entry = (over: Partial<RoleAttempts>): RoleAttempts => ({ count: 1, failures: 1, nextAt: T0, exhausted: false, lastFailure: 'model_error', models: [M31], ...over });

  it('an exhausted key, or with OUTAGE_FAILED_ATTEMPTS failures and the last one model_error', () => {
    expect(OUTAGE_FAILED_ATTEMPTS).toBe(2);
    expect(outageSeen(undefined)).toBe(false);
    expect(outageSeen(entry({}))).toBe(false);
    expect(outageSeen(entry({ count: 2, failures: 2, lastFailure: 'bad_json' }))).toBe(false);
    expect(outageSeen(entry({ count: 2, failures: 2, lastFailure: 'model_error' }))).toBe(true);
    expect(outageSeen(entry({ count: 1, failures: 1, exhausted: true, lastFailure: 'bad_shape' }))).toBe(true);
  });
});

describe('isDailyQuotaError', () => {
  it('recognizes the daily quota: contains "429" and "PerDay"', () => {
    expect(isDailyQuotaError(QUOTA_429)).toBe(true);
    expect(isDailyQuotaError('[429 Too Many Requests] GenerateRequestsPerMinutePerProjectPerModel')).toBe(false);
    expect(isDailyQuotaError('[500] PerDay')).toBe(false);
    expect(DEMO_LIMIT_DETAIL).toBe('tiza demo daily limit (429 PerDay)');
  });
});

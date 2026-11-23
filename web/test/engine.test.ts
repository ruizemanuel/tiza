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

// remoteConfig.ts importa el módulo de Firebase; acá solo hacen falta sus valores por defecto.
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
// Reloj falso: `sleep` espera a que la prueba adelante el reloj con `run`.

function fakeClock(start: number) {
  let t = start;
  let sleepers: { at: number; resolve: () => void }[] = [];
  const flush = async () => {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>((resolve) => sleepers.push({ at: t + Math.max(0, ms), resolve })),
    /** Corre el motor hasta que no le queda nada que hacer antes de `ms` ms desde ahora, y deja el reloj ahí. */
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
// Tiras e imágenes. Cada imagen lleva su tira, su captura y qué es: así el cliente guionado sabe qué rol lee.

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
// Almacén en memoria. Avisa la cola en cada escritura, como la caché local de Firestore.

interface Saved {
  slipId: string;
  captureId: string;
  log: AttemptLog;
  exhaustedBoxes: number[];
  touched: AttemptKey[]; // las claves que anotó la lectura que guardó
}

class MemoryStore implements ReadingStore {
  slips = new Map<string, SlipDoc>();
  images = new Map<string, SlipImagesDoc | null>();
  batches: ReadingBatchDoc[] = [];
  claims: { slipId: string; captureId: string; result: ClaimResult; at: number }[] = [];
  saves: Saved[] = [];
  cloudCalls = 0;
  countTries = 0; // pedidos de cuenta, también los que fallaron
  cloudLimit = Number.POSITIVE_INFINITY;
  countFails: Error | null = null; // el error con que falla la cuenta de la demo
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

  /** Una captura nueva, como putCapture: sin reclamo y con un registro vacío. */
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

  claimHold: Promise<void> | null = null; // mientras no se cumple, la transacción del reclamo no termina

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

  releaseHold: Promise<void> | null = null; // mientras no se cumple, release no termina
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
// Cliente guionado: cada llamada se reconoce por la imagen que lleva (tira, captura, vista o casillero).

interface Seen {
  role: string;
  seat: number;
  captureId: string;
  box?: number;
  model: string;
  at: number;
}
/** Valores por casillero (1..n), un error que lanza el cliente o una respuesta tal cual. */
type Reply = string[] | Error | ModelResponse;

type ReplyFn = (c: Seen, ctx: { calls: Seen[]; clock: FakeClock }) => Reply | Promise<Reply>;

function scriptedClient(clock: FakeClock, events: string[], reply: ReplyFn): { client: ModelClient; calls: Seen[] } {
  const calls: Seen[] = [];
  const client: ModelClient = {
    initDeviceModel: async () => {},
    generate: async (call) => {
      if (!call.image || call.image.type !== 'image/jpeg') throw new Error('se esperaba una imagen image/jpeg');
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
// Armado de una prueba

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
  forced?: boolean; // "leer ahora en la nube" para todas las tiras
  reply?: ReplyFn;
  prepare?: (store: MemoryStore) => void;
  onLocal?: (event: 'failure' | 'success', engine: { stop(): void }) => void;
  probe?: () => boolean; // lo que encuentra la sonda de la conexión; por defecto, el servidor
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
  // La conexión de la sesión, como la arma useEngine: navigator.onLine en true, la sonda con el reloj falso, y cada
  // cambio despierta al motor.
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
  it('1. receta de nube, camino feliz: 3.1-lite y después 3.5-lite, dos lotes, todo aceptado y los intentos guardados', async () => {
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

  it('2. la lectura 2 falla una vez con model_error: sin lectura de ese rol, nextAt + 60 s, y se reintenta con 3.5-lite', async () => {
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

  it('3. 3.1-lite no responde en tres intentos de la lectura 1, que sale con 3.5-lite; el par del mismo modelo se relee con 3.1-lite', async () => {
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
    // Antes de la relectura: las dos lecturas con 3.5-lite coinciden y quedan pendientes por ser del mismo modelo.
    expect(seenPending).toEqual([TYPES.map(() => ['pending', 'same_model'])]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('4. cuatro fallas de la lectura 2 la agotan: a revisión con retries_exhausted y los 5 casilleros en exhaustedBoxes', async () => {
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

  it('5. reclamo taken hasta t + 120 s: ninguna llamada para esa tira y un solo intento de reclamo hasta que vence', async () => {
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

  it('6. sin conexión: sin reclamo, la receta local corre y no se planea ninguna llamada de nube', async () => {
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

    // Con conexión otra vez (la sesión avisa con poke), la lectura 2 sale por la nube.
    h.state.routing = { ...routing, online: true };
    h.engine.poke();
    await h.clock.run();
    expect(roles(h.calls).slice(5)).toEqual([['cloud:boxes_view', M31]]);
    expect(h.store.claims.map((c) => c.result)).toEqual(['claimed']);
  });

  it('7. otra captura en medio de la lectura: la segunda llamada no se hace y no queda ningún lote nuevo con la captura vieja', async () => {
    const h = setup({
      prepare: (store) => {
        store.onAppend = (batch) => {
          if (batch.captureId === 'cap-1') store.recapture('TCKT0001-1', 'cap-1b');
        };
      },
    });
    await h.clock.run(10_000);
    // La captura nueva se lee después: su primera llamada espera los 4 s del mismo modelo.
    expect(h.calls.map((c) => [c.role, c.captureId, c.at - T0])).toEqual([
      ['cloud:boxes_view', 'cap-1', 0],
      ['cloud:boxes_view', 'cap-1b', 4000],
      ['cloud:boxes_view_reversed', 'cap-1b', 4000],
    ]);
    expect(h.store.batches.filter((b) => b.captureId === 'cap-1')).toHaveLength(1);
    expect(h.store.saves.map((s) => s.captureId)).toEqual(['cap-1b']);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('8. una llamada fallida no agrega lecturas', async () => {
    const h = setup({ reply: (c) => (c.role === 'cloud:boxes_view' ? { text: 'no es JSON', source: 'IN_CLOUD' } : VALUES) });
    await h.clock.run();
    expect(h.calls).toHaveLength(2);
    expect(h.store.batches).toHaveLength(1);
    expect(allReadings(h.store).map((r) => r.readerId)).toEqual(TYPES.map(() => 'cloud:boxes_view_reversed'));
    expect(h.store.saves[0].log['cloud:boxes_view']).toMatchObject({ count: 1, failures: 1, lastFailure: 'bad_json' });
  });

  describe('9. cuota diaria en la demo', () => {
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

    it('con una tira de ejemplo: un lote RECORDED y ninguna llamada de nube más para esa tira', async () => {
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

    it('el tope diario de la demo da la lectura grabada sin llamar al modelo, y no anota ningún intento (M4)', async () => {
      expect(isDailyQuotaError(DEMO_LIMIT_DETAIL)).toBe(true);
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, prepare: (s) => (s.cloudLimit = 0) });
      await h.clock.run();
      expect(h.calls).toHaveLength(0);
      expect(h.store.batches.map((b) => b.readings.every((r) => r.source === 'RECORDED'))).toEqual([true]);
      expect(h.store.saves[0].log).toEqual({});
      expect(h.store.cloudCalls).toBe(1);
      expect(statuses(h.states())).toEqual(accepted);
    });

    it('pasado el tope, cada tira de ejemplo recibe la lectura grabada sin volver a contar; la propia espera sin llamadas', async () => {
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

    it('si la cuenta falla por la red (Firestore unavailable): ningún intento ni lote grabado, la sesión queda sin conexión y la sonda la destraba', async () => {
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
      // Sin intentos anotados, cada lectura sale con el primer modelo de su lista.
      expect(roles(h.calls)).toEqual([
        ['cloud:boxes_view', M31],
        ['cloud:boxes_view_reversed', M35],
      ]);
      expect(h.calls.map((c) => c.at - T0)).toEqual([15_000, 15_000]);
      expect(statuses(h.states())).toEqual(accepted);
    });

    it('con una tira propia (sample: false): sin lote grabado', async () => {
      const h = setup({ isDemo: true, recorded, reply: quota });
      await h.clock.run(60_000);
      expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
      expect(roles(h.calls)).toEqual([
        ['cloud:boxes_view', M31],
        ['cloud:boxes_view_reversed', M35],
        ['cloud:boxes_view', M31],
      ]);
    });

    it('fuera de la demo, el mismo error se reintenta normalmente', async () => {
      const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: false, recorded, reply: quota });
      await h.clock.run(60_000);
      expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
      expect(h.calls.filter((c) => c.role === 'cloud:boxes_view').map((c) => c.at - T0)).toEqual([0, 60_000]);
    });
  });

  it('10. dos llamadas al mismo modelo empiezan con 4000 ms o más de diferencia', async () => {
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

  it('11. receta local con árbitro: el casillero en disputa recibe un árbitro después de las dos primarias y, sin desempate, va a revisión', async () => {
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

  it('12. route_violation en una llamada local: clave agotada, onLocalFailure y ninguna otra llamada de esa tira en esa vuelta', async () => {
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

  it('falla, éxito, falla: onLocalFailure dos veces y onLocalSuccess una, en ese orden', async () => {
    const h = setup({
      routing: LOCAL_ROUTING,
      reply: (c) => (c.role === 'nano:per_box' && (c.box === 1 || c.box === 3) ? new Error('session destroyed') : VALUES),
      // La sesión marcaría el equipo después de la segunda falla: acá se para el motor para mirar solo esas tres.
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

  it('onLocalSuccess solo con una llamada local que agrega lecturas, nunca con una de nube', async () => {
    const h = setup({ routing: { ...LOCAL_ROUTING, localReading2: 'cloud' } });
    await h.clock.run();
    expect(roles(h.calls)).toEqual([...[1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]), ['cloud:boxes_view', M31]]);
    expect(h.state.local).toEqual(['success', 'success', 'success', 'success', 'success']);
  });

  it.each([
    ['el interruptor de Remote Config se apaga', (h: ReturnType<typeof setup>) => (h.state.config = { ...h.state.config, cloudImagesEnabled: false })],
    ['el docente pasa a "Solo mis dispositivos"', (h: ReturnType<typeof setup>) => (h.state.routing = { ...h.state.routing, preference: 'devices_only' })],
  ])('13. %s entre la primera y la segunda llamada de nube: la segunda no se hace y no se registra su intento', async (_what, flip) => {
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

  describe('una llamada que no salió no es una llamada fallida (M4)', () => {
    /** Lo que muestra el panel de transparencia con los registros guardados de las tiras. */
    const failed = (h: ReturnType<typeof setup>) => {
      const logs = h.ids.map((id) => h.store.slip(id).slip.attempts.log);
      return transparencyCounts([], h.store.batches, logs).calls.failed;
    };

    it('en el tope de la demo: el panel muestra 0 llamadas fallidas, la cuenta no sigue creciendo y la nube vuelve al día siguiente', async () => {
      const h = setup({ slips: [slipDoc(1), slipDoc(2)], isDemo: true, prepare: (s) => (s.cloudLimit = 0) });
      await h.clock.run(2_000_000);
      expect(h.calls).toHaveLength(0);
      expect(h.store.countTries).toBe(1);
      expect(failed(h)).toBe(0);
      // La pausa llega a la página por el progreso del motor.
      expect(h.progress.at(-1)).toMatchObject({ slipId: null, demoLimit: true });
      for (const id of h.ids) expect(statuses(h.states(id))).toEqual(TYPES.map(() => ['pending', null]));

      // El día local siguiente, una cuenta más: este almacén sigue pasado del tope, así que la nube espera otro día.
      const d = new Date(h.clock.now());
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      await h.clock.run(midnight - h.clock.now() - 1);
      expect(h.store.countTries).toBe(1);
      await h.clock.run(10_000);
      expect(h.store.countTries).toBe(2);
      expect(h.calls).toHaveLength(0);
      expect(failed(h)).toBe(0);

      // Con lugar en el tope, se lee.
      h.store.cloudLimit = Number.POSITIVE_INFINITY;
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 2).getTime();
      await h.clock.run(next - h.clock.now() + 10_000);
      expect(h.calls.filter((c) => c.seat === 1)).toHaveLength(2);
      expect(statuses(h.states())).toEqual(accepted);
      expect(h.progress.at(-1)).toMatchObject({ demoLimit: false });
    });

    it('una cuenta que falla con unavailable pero la sonda llega al servidor: no es un corte; ningún intento y la nube espera un minuto', async () => {
      const unavailable = Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = setup({ isDemo: true, prepare: (s) => (s.countFails = unavailable), probe: () => true });
        await h.clock.run(59_999);
        expect(h.conn.online()).toBe(true);
        expect(h.store.countTries).toBe(1);
        expect(h.calls).toHaveLength(0);
        expect(h.store.saves.at(-1)!.log).toEqual({});
        expect(warn).toHaveBeenCalledWith('motor de lectura: no se pudo contar una llamada de la demo; la nube espera un minuto', unavailable);
        h.store.countFails = null;
        await h.clock.run(1);
        expect(h.calls).toHaveLength(2);
      } finally {
        warn.mockRestore();
      }
    });

    it('una cuenta que falla por otra cosa que la red: ningún intento, ninguna llamada, y se vuelve a probar al minuto, no antes', async () => {
      const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = setup({ isDemo: true, prepare: (s) => (s.countFails = denied) });
        await h.clock.run(59_999);
        expect(h.store.countTries).toBe(1);
        expect(h.calls).toHaveLength(0);
        expect(h.store.saves.at(-1)!.log).toEqual({});
        expect(h.conn.online()).toBe(true);
        expect(warn).toHaveBeenCalledWith('motor de lectura: no se pudo contar una llamada de la demo; la nube espera un minuto', denied);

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

  describe('una falla de red no es una falla del modelo (I1)', () => {
    const reversedAt = (h: ReturnType<typeof setup>) => h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0);
    const FETCH_FAILED = 'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/models/m:generateContent: Failed to fetch (AI/fetch-error)';

    it.each([
      ['la sonda llega al servidor', (_h: ReturnType<typeof setup>, net: { cut: boolean }) => (net.cut = false), 45_000],
      ['otra llamada de la sesión llega a la nube', (h: ReturnType<typeof setup>) => h.conn.reached(), 20_000],
    ] as const)('Failed to fetch con navigator.onLine en true: ningún intento, nada agotado, sin conexión hasta que %s; entonces la tira se lee', async (_what, recover, at) => {
      const net = { cut: true };
      const h = setup({ reply: () => (net.cut ? new Error(FETCH_FAILED) : VALUES), probe: () => !net.cut });
      await h.clock.run(10_000);
      // Un solo pedido: después el motor no planea más llamadas de nube, ni reclama.
      expect(roles(h.calls)).toEqual([['cloud:boxes_view', M31]]);
      expect(h.store.claims).toHaveLength(1);
      expect(h.store.saves.at(-1)).toMatchObject({ log: {}, exhaustedBoxes: [] });
      expect(statuses(h.states())).toEqual(TYPES.map(() => ['pending', null]));
      expect(h.conn.online()).toBe(false);

      // La sonda de los 15 s todavía no llega.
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

    it('la misma falla con la sonda llegando al servidor (un endpoint bloqueado, CORS): un intento model_error, la sesión sigue con conexión y las fallas seguidas la agotan', async () => {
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

    it('una falla de red en la lectura 2 no anota nada de ella: la lectura 1 queda como estaba', async () => {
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

  it('imágenes que no cargan: ninguna llamada y un solo reclamo hasta que la tira cambia', async () => {
    const h = setup({ images: [null] });
    await h.clock.run(1_000_000);
    expect(h.store.claims).toHaveLength(1);
    expect(h.calls).toHaveLength(0);
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run();
    expect(h.calls.map((c) => c.captureId)).toEqual(['cap-1b', 'cap-1b']);
  });

  it('imágenes que no cargan: un poke vuelve a intentar', async () => {
    const h = setup({ images: [null] });
    await h.clock.run();
    expect(h.calls).toHaveLength(0);
    h.store.images.set(h.id, imagesOf(h.store.slips.get(h.id)!));
    h.engine.poke();
    await h.clock.run();
    expect(h.calls).toHaveLength(2);
  });

  it('reclamo stale: se saltea la tira hasta que cambia, y la misma vuelta sigue con la siguiente', async () => {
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

  it('renueva el reclamo cada 30 s mientras dura la tira y lo suelta al final', async () => {
    // La primera llamada tarda 70 s: el motor renueva a los 30 s y a los 60 s.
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

  it('stop: no hace más llamadas', async () => {
    const h = setup({ slips: [slipDoc(1), slipDoc(2)] });
    h.engine.stop();
    await h.clock.run(10_000);
    expect(h.calls).toHaveLength(0);
  });

  /** Lo que pasó desde que se llamó a stop(). */
  async function stopAt(h: ReturnType<typeof setup>, ms: number): Promise<string[]> {
    await h.clock.run(ms);
    const mark = h.events.length;
    h.engine.stop();
    await h.clock.run(200_000);
    return h.events.slice(mark);
  }

  it.each([
    ['de nube', CLOUD_ROUTING, 'cloud:boxes_view'],
    ['local', LOCAL_ROUTING, 'nano:per_box'],
  ] as const)('stop durante una llamada %s en curso: ni lote ni saveAttempts después, y el reclamo se suelta', async (_what, routing, role) => {
    // La primera llamada tarda 10 s; el motor se para a los 5 s.
    const h = setup({ routing, reply: async (c, ctx) => (c.role === role && ctx.calls.length === 1 ? ctx.clock.sleep(10_000).then(() => VALUES) : VALUES) });
    const after = await stopAt(h, 5_000);
    expect(h.calls).toHaveLength(1);
    expect(after.filter((e) => /^(append|save|call)/.test(e))).toEqual([]);
    expect(after).toContain(`release ${h.id}`);
    expect(h.store.batches).toHaveLength(0);
    expect(h.store.saves).toHaveLength(0);
  });

  it('stop durante la espera del pacer: ni llamada ni saveAttempts, y el reclamo se suelta', async () => {
    // La tira 2 espera 4 s para su primera llamada (el mismo modelo que la tira 1); el motor se para a los 2 s.
    const h = setup({ slips: [slipDoc(1), slipDoc(2)] });
    const after = await stopAt(h, 2_000);
    expect(h.calls.every((c) => c.seat === 1)).toBe(true);
    expect(after.filter((e) => /^(append|save|call)/.test(e))).toEqual([]);
    expect(after).toContain('release TCKT0001-2');
    expect(h.store.saves.map((s) => s.slipId)).toEqual(['TCKT0001-1']);
  });

  it('las lecturas que resuelven la tira llegan entre el plan y el reclamo: ninguna llamada para esa tira', async () => {
    const other = (readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string): ReadingBatchDoc => ({
      ticketId: TICKET,
      seat: 1,
      captureId: 'cap-1',
      deviceId: 'dev-b',
      readings: VALUES.map((raw, i) => ({ box: i + 1, readerId, kind: 'boxes_view', source: 'IN_CLOUD', model, raw, ms: 900, at: T0 - 5000 })),
    });
    const h = setup({
      prepare: (store) => {
        // La cola todavía estaba cargando: los lotes de esta tira llegan mientras el reclamo va al servidor.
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

describe('una tira resuelta no vuelve a un modelo (tarea 18, F3)', () => {
  /** Los lotes de una lectura local que resuelve la tira: las dos lecturas de Nano coinciden en cada casillero. */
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

  /** Lo que el motor hizo con las tiras: llamadas, reclamos, lotes y registros guardados. */
  const work = (h: ReturnType<typeof setup>) => [h.calls.length, h.store.claims.length, h.store.batches.length, h.store.saves.length];

  it.each([
    ['local → nube', LOCAL_ROUTING, CLOUD_ROUTING, NANO_ROLES],
    ['nube → local', CLOUD_ROUTING, LOCAL_ROUTING, CLOUD_ROLES],
  ] as const)('cambia la receta (%s) con la tira resuelta: ninguna llamada, ningún reclamo', async (_what, first, then, firstRoles) => {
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

  it('"leer ahora en la nube" con la tira resuelta en el equipo: ninguna llamada, ningún reclamo', async () => {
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

  it('"leer ahora en la nube" con la tira abierta (una sola lectura local): se lee en la nube, como hasta ahora', async () => {
    const h = setup({ routing: LOCAL_ROUTING, forced: true, prepare: (store) => store.batches.push(...localBatches(1, ['nano:per_box'])) });
    expect(statuses(h.states())).toEqual(TYPES.map(() => ['pending', null]));
    await h.clock.run();
    expect(roles(h.calls)).toEqual(CLOUD_ROLES);
    expect(h.progress[0]).toMatchObject({ slipId: h.id, recipe: 'cloud' });
  });

  it('una captura nueva de una tira resuelta es otra tira: se lee con la receta del momento', async () => {
    const h = setup({ routing: LOCAL_ROUTING });
    await h.clock.run();
    h.state.forced = true;
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run();
    expect(h.calls.slice(NANO_ROLES.length).map((c) => [c.role, c.model, c.captureId])).toEqual(CLOUD_ROLES.map(([role, model]) => [role, model, 'cap-1b']));
    expect(statuses(h.states())).toEqual(accepted);
  });

  // Enmienda del controlador: un casillero a revisión que otra lectura puede resolver (retries_exhausted, same_model)
  // deja la tira abierta; uno que otra lectura no cambia (arbiter_unconfirmed, crop_flagged…), no.
  /** Nano lee cada casillero, pero su vista falla sin reintento: los cinco quedan a revisión con retries_exhausted. */
  const viewFails: ReplyFn = (c) => (c.role === 'nano:boxes_view' ? { text: '{"answers":[]}', source: 'IN_CLOUD' } : VALUES);
  const exhausted = TYPES.map(() => ['needs_review', 'retries_exhausted']);
  const NANO_BOXES = [1, 2, 3, 4, 5].map(() => ['nano:per_box', ON_DEVICE_MODEL]);

  it.each([
    ['"leer ahora en la nube"', (h: ReturnType<typeof setup>) => (h.state.forced = true)],
    ['un cambio de receta (local → nube)', (h: ReturnType<typeof setup>) => (h.state.routing = CLOUD_ROUTING)],
  ])('una tira con casilleros agotados en el equipo (retries_exhausted) se lee en la nube con %s', async (_what, change) => {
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
  it.each(closedCases)('una tira cuyo único casillero a revisión es %s no vuelve a un modelo, ni forzada ni con otra receta', async (reason, o, firstRoles) => {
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

  it('demo: una tira de ejemplo resuelta en el equipo no cuenta ninguna llamada de nube, con la receta de nube o forzada', async () => {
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

describe('"leer ahora en la nube" vuelve a armar las lecturas de nube agotadas, una vez por pedido (M3)', () => {
  const exhaustedStates = TYPES.map(() => ['needs_review', 'retries_exhausted']);
  /** Lo que hace la página al pedirlo: la marca de las claves de nube agotadas de la captura vigente. */
  const press = (h: ReturnType<typeof setup>) => h.store.update(h.id, { cloudRearm: cloudRearmFor(h.store.slips.get(h.id)!) });
  const reversed = (h: ReturnType<typeof setup>) => h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0);

  it('una tira con la lectura 2 agotada recibe una ronda nueva por cada pedido, y solo una; las fallas anteriores siguen contadas', async () => {
    let fixed = false;
    const h = setup({ reply: (c) => (c.role === 'cloud:boxes_view_reversed' && !fixed ? new Error('internal') : VALUES) });
    await h.clock.run(1_200_000);
    expect(reversed(h)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(statuses(h.states())).toEqual(exhaustedStates);
    // Sin pedido, nada la reabre.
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

  /** La tira de la captura `cap-1` con la lectura 1 hecha y la lectura 2 agotada (cuatro fallas, la última en T0 − 1 s). */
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

  it('la marca queda guardada en la tira: otra carga de la página (un motor nuevo) la aplica', async () => {
    const h = setup(exhaustedSlip({ captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }));
    expect(statuses(h.states())).toEqual(exhaustedStates);
    await h.clock.run();
    expect(roles(h.calls)).toEqual([['cloud:boxes_view_reversed', M35]]);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it.each([
    ['una marca ya usada (la clave se agotó otra vez después)', { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 9000 } } }],
    ['la marca de otra captura', { captureId: 'cap-0', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }],
    ['ninguna marca', null],
  ] as const)('%s no rearma nada', async (_what, rearm) => {
    const h = setup(exhaustedSlip(rearm));
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(0);
    expect(statuses(h.states())).toEqual(exhaustedStates);
  });

  it('cloudRearmFor: las claves de nube agotadas de la captura vigente, con su cuenta y su hora; sin ninguna, null', () => {
    const [slip] = exhaustedSlip(null).slips;
    expect(cloudRearmFor(slip)).toEqual({ captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } });
    expect(cloudRearmFor(slipDoc(1))).toBeNull();
    // Un registro de otra captura no cuenta.
    expect(cloudRearmFor({ ...slip, captureId: 'cap-2' })).toBeNull();
    // Las claves locales agotadas no son de la nube.
    const local: AttemptLog = { 'nano:per_box#1': { count: 1, failures: 1, nextAt: T0, exhausted: true, lastFailure: 'route_violation', models: [ON_DEVICE_MODEL] } };
    expect(cloudRearmFor(slipDoc(1, { attempts: { captureId: 'cap-1', log: local, exhaustedBoxes: [] } }))).toBeNull();
  });
});

describe('el reclamo tiene un plazo (M5)', () => {
  const leaseEvents = (h: ReturnType<typeof setup>) => h.events.filter((e) => /^(claim|renew|release)/.test(e));
  /** Las seis llamadas de la receta local con la lectura 2 de Nano (5 nano:per_box y nano:boxes_view), a la hora `at`. */
  const nanoPlanAt = (at: number) => Array.from({ length: 6 }, () => at);

  it('una transacción de reclamo que nunca termina: a los 20 s el motor lee sin reclamo una tira de solo Nano, como sin conexión, y sigue con la tira siguiente', async () => {
    const h = setup({ routing: LOCAL_ROUTING, slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.claimHold = new Promise(() => {})) });
    await h.clock.run(CLAIM_TIMEOUT_MS - 1);
    expect(h.calls).toHaveLength(0);
    await h.clock.run(1);
    expect(h.calls.filter((c) => c.seat === 1).map((c) => c.at - T0)).toEqual(nanoPlanAt(20_000));
    await h.clock.run(CLAIM_TIMEOUT_MS + 10_000);
    expect(h.calls.filter((c) => c.seat === 2).map((c) => c.at - T0)).toEqual(nanoPlanAt(40_000));
    // Sin reclamo tomado no hay nada que renovar ni soltar.
    expect(leaseEvents(h)).toEqual([`claim ${h.ids[0]}`, `claim ${h.ids[1]}`]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[1]))).toEqual(accepted);
    expect(CLAIM_TIMEOUT_MS).toBe(20_000);
  });

  it('una transacción de reclamo que nunca termina, con llamadas de nube: a los 20 s el motor no lee, sondea, y la reclama de nuevo a los UNCLAIMED_RETRY_MS', async () => {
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

  it('un reclamo que se toma tarde queda a su plazo: vence a LEASE_MS del pedido, el motor no lo renueva ni lo suelta, y este equipo lo vuelve a tomar', async () => {
    let settle = () => {};
    const h = setup({ routing: LOCAL_ROUTING, prepare: (s) => (s.claimHold = new Promise<void>((resolve) => (settle = resolve))) });
    void h.clock.sleep(25_000).then(() => settle());
    await h.clock.run(30_000);
    expect(h.calls.map((c) => c.at - T0)).toEqual(nanoPlanAt(20_000));
    expect(h.store.claims.map((c) => [c.result, c.at - T0])).toEqual([['claimed', 0]]);
    expect(h.store.slips.get(h.id)!.claim).toEqual({ deviceId: DEVICE, until: T0 + LEASE_MS });
    await h.clock.run(200_000);
    expect(leaseEvents(h)).toEqual([`claim ${h.id}`]);

    // Una captura nueva de la tira: este equipo la reclama aunque el reclamo tardío siguiera vigente.
    h.store.claimHold = null;
    h.store.update(h.id, { claim: { deviceId: DEVICE, until: h.clock.now() + LEASE_MS } });
    h.store.recapture(h.id, 'cap-1b');
    await h.clock.run(10_000);
    expect(h.store.claims.at(-1)!.result).toBe('claimed');
  });
});

describe('con conexión y sin reclamo, una tira con llamadas de nube no se lee (D2)', () => {
  it('en línea, el reclamo da offline y la tira tiene llamadas de nube; la sonda llega: no lee, y la reclama de nuevo a los UNCLAIMED_RETRY_MS', async () => {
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

    // Cuando el reclamo se toma, la tira se lee con él.
    h.store.forcedClaim = null;
    await h.clock.run(UNCLAIMED_RETRY_MS);
    expect(h.store.claims.at(-1)!.result).toBe('claimed');
    expect(roles(h.calls)).toEqual([
      ['cloud:boxes_view', M31],
      ['cloud:boxes_view_reversed', M35],
    ]);
    expect(UNCLAIMED_RETRY_MS).toBe(5_000);
  });

  it('en línea, el reclamo da offline y la sonda no llega: no lee, y la sesión queda sin conexión', async () => {
    const h = setup({ prepare: (s) => (s.forcedClaim = () => 'offline'), probe: () => false });
    await h.clock.run(60_000);
    expect(h.calls).toHaveLength(0);
    expect(h.conn.online()).toBe(false);
    expect(h.store.claims.map((c) => c.result)).toEqual(['offline']);
  });

  it('en línea, el reclamo da offline y el plan es solo de Nano: lee sin reclamo, como hoy', async () => {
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
    // Sin reclamo tomado no hay nada que renovar ni soltar.
    expect(h.events.filter((e) => /^(renew|release)/.test(e))).toEqual([]);
    expect(statuses(h.states())).toEqual(accepted);
  });
});

describe('dos lectores de una captura no se pisan los intentos (D3)', () => {
  it('saveAttempts recibe solo las claves que anotó esta lectura', async () => {
    // Otro equipo ya anotó una clave de nube de esta captura, y llegó con la cola antes de que este equipo la leyera.
    const other: AttemptLog = { 'cloud:boxes_view': { count: 1, failures: 0, nextAt: T0 + 60_000, exhausted: false, lastFailure: null, models: [M31] } };
    const h = setup({ routing: LOCAL_ROUTING, slips: [slipDoc(1, { attempts: { captureId: 'cap-1', log: other, exhaustedBoxes: [] } })] });
    await h.clock.run();
    expect(h.store.saves).toHaveLength(1);
    const [saved] = h.store.saves;
    expect(saved.touched).toEqual([...[1, 2, 3, 4, 5].map((n) => `nano:per_box#${n}`), 'nano:boxes_view']);
    // El registro va entero, con la clave del otro equipo: lo que cambia es qué claves se escriben.
    expect(saved.log['cloud:boxes_view']).toEqual(other['cloud:boxes_view']);
  });
});

describe('la demo ante caídas: lectura grabada y una cuenta que falla (D4, D5)', () => {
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

  it('demo, tira de ejemplo: la segunda falla model_error de una clave de nube trae la lectura grabada y ninguna llamada de nube más a esa tira', async () => {
    const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: true, recorded, reply: cloudFails });
    await h.clock.run();
    // Una falla de cada lectura: todavía no.
    expect(h.store.batches).toHaveLength(0);
    await h.clock.run(60_000);
    expect(h.calls.map((c) => [c.role, c.at - T0])).toEqual([
      ['cloud:boxes_view', 0],
      ['cloud:boxes_view_reversed', 0],
      ['cloud:boxes_view', 60_000],
    ]);
    // El lote grabado llega después del segundo intento fallido, y la lectura 2 ya no sale.
    const second = h.events.lastIndexOf(h.events.filter((e) => e.startsWith('call cloud:boxes_view ')).at(-1)!);
    expect(h.events.slice(second + 1).filter((e) => /^(call|append)/.test(e))).toEqual(['append 1 cloud:boxes_view,cloud:boxes_view_reversed']);
    expect(recordedSeats(h)).toEqual([1]);
    expect(h.store.batches).toHaveLength(1);
    expect(statuses(h.states())).toEqual(accepted);
    // La lectura grabada no es un intento: el registro solo tiene lo que salió al modelo.
    const last = h.store.saves.at(-1)!;
    expect(last.touched).toEqual(['cloud:boxes_view']);
    expect(last.log['cloud:boxes_view']).toMatchObject({ count: 2, failures: 2, lastFailure: 'model_error' });
    expect(last.log['cloud:boxes_view_reversed']).toMatchObject({ count: 1, failures: 1 });
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(3);
    expect(h.store.batches).toHaveLength(1);
  });

  it.each([
    ['la lectura 2 agotada y la lectura 1 sin intentos', { 'cloud:boxes_view_reversed': attempts({ count: 4, failures: 4, exhausted: true, models: [M35, M31, M35, M31] }) }],
    ['las dos agotadas (ningún llamado de nube en el plan)', {
      'cloud:boxes_view': attempts({ count: 4, failures: 4, exhausted: true, models: [M31, M31, M31, M35] }),
      'cloud:boxes_view_reversed': attempts({ count: 1, failures: 1, exhausted: true, lastFailure: 'bad_shape', models: [M35] }),
    }],
    ['la lectura 1 con dos fallas model_error (de una sesión anterior)', { 'cloud:boxes_view': attempts({ count: 2, failures: 2, nextAt: T0 + 200_000, models: [M31, M35] }) }],
  ] as const)('demo, tira de ejemplo con una clave agotada en el registro guardado: recibe la grabada sin llamar (%s)', async (_what, log) => {
    const h = setup({ slips: [slipDoc(1, { sample: true, ...withLog(log) })], isDemo: true, recorded });
    await h.clock.run(2_000_000);
    expect(h.calls).toHaveLength(0);
    expect(h.store.countTries).toBe(0);
    expect(recordedSeats(h)).toEqual([1]);
    expect(h.store.batches).toHaveLength(1);
    expect(statuses(h.states())).toEqual(accepted);
    expect(h.store.saves.at(-1)!.touched).toEqual([]);
  });

  it('demo, foto propia: dos fallas no traen lectura grabada; sigue con los reintentos y, al agotarse, va a revisión (retries_exhausted)', async () => {
    const h = setup({ isDemo: true, recorded, reply: reversedFails });
    await h.clock.run(1_200_000);
    expect(h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(h.store.saves.at(-1)!.log['cloud:boxes_view_reversed']).toMatchObject({ count: 4, failures: 4, exhausted: true });
    expect(statuses(h.states())).toEqual(exhaustedStates);
  });

  it('fuera de la demo, una tira con sample: true: nunca recibe lectura grabada', async () => {
    const h = setup({ slips: [slipDoc(1, { sample: true })], isDemo: false, recorded, reply: reversedFails });
    await h.clock.run(1_200_000);
    expect(h.calls.filter((c) => c.role === 'cloud:boxes_view_reversed').map((c) => c.at - T0)).toEqual([0, 60_000, 300_000, 1_200_000]);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(statuses(h.states())).toEqual(exhaustedStates);
    await h.clock.run(10_000_000);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
  });

  it('una falla de red confirmada por la sonda no cuenta para la caída', async () => {
    const FETCH_FAILED = 'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/models/m:generateContent: Failed to fetch (AI/fetch-error)';
    const net = { cut: true };
    // La lectura 1 ya falló una vez con model_error: una falla más anotada traería la lectura grabada.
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

    // Con la red de vuelta, la tira sigue como cualquier otra (su par del mismo modelo se relee al minuto).
    net.cut = false;
    await h.clock.run(200_000);
    expect(h.conn.online()).toBe(true);
    expect(allReadings(h.store).some((r) => r.source === 'RECORDED')).toBe(false);
    expect(statuses(h.states())).toEqual(accepted);
  });

  it('demo: tres cuentas seguidas que fallan sin ser la red dejan la nube en pausa uncountable 10 minutos; las tiras de ejemplo reciben la grabada y las propias esperan; progress.demoUncountable es true', async () => {
    expect([UNCOUNTABLE_AFTER, UNCOUNTABLE_PAUSE_MS]).toEqual([3, 600_000]);
    const own = slipDoc(3);
    const h = setup({
      slips: [slipDoc(1, { sample: true }), own, slipDoc(2, { sample: true })],
      isDemo: true,
      recorded: { ...recorded, slips: { ...recorded.slips, '2': recorded.slips['1'] } },
      prepare: (s) => (s.countFails = denied),
    });
    // Las dos primeras fallas pausan la nube un minuto cada una, como hoy.
    await h.clock.run(119_999);
    expect(h.store.countTries).toBe(2);
    expect(h.progress.at(-1)).toMatchObject({ demoLimit: false, demoUncountable: false });
    expect(h.store.batches).toHaveLength(0);

    await h.clock.run(1);
    expect(h.store.countTries).toBe(3);
    expect(recordedSeats(h)).toEqual([1]);
    expect(warn).toHaveBeenCalledWith('motor de lectura: la cuenta de la demo falló 3 veces seguidas; la nube espera 10 minutos', denied);
    // En la pausa, cada tira de ejemplo recibe la lectura grabada sin volver a contar (la segunda, tras el turno del
    // modelo en el pacer); la propia espera sin llamadas.
    await h.clock.run(10_000);
    expect(h.store.countTries).toBe(3);
    expect(h.calls).toHaveLength(0);
    expect(recordedSeats(h)).toEqual([1, 2]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[2]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[1]))).toEqual(TYPES.map(() => ['pending', null]));
    expect(h.progress.at(-1)).toMatchObject({ slipId: null, demoLimit: false, demoUncountable: true });
    expect(transparencyCounts([], h.store.batches, h.ids.map((id) => h.store.slip(id).slip.attempts.log)).calls.failed).toBe(0);

    // Diez minutos sin contar; al vencer la pausa, la cuenta se vuelve a intentar.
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

  it('demo: una cuenta que sale bien vuelve a cero las fallas seguidas', async () => {
    const ref: { store?: MemoryStore } = {};
    const h = setup({
      slips: [slipDoc(1), slipDoc(2)],
      isDemo: true,
      prepare: (s) => {
        ref.store = s;
        s.countFails = denied;
      },
      // Mientras se lee la tira 1, la cuenta vuelve a fallar: la tira 2 la encuentra fallando.
      reply: (c) => {
        if (c.seat === 1 && c.role === 'cloud:boxes_view_reversed') ref.store!.countFails = denied;
        return VALUES;
      },
    });
    await h.clock.run(60_000);
    expect(h.store.countTries).toBe(2);
    // Una cuenta que sale bien (la tira 1 se lee), y después dos fallas más.
    h.store.countFails = null;
    await h.clock.run(60_000 + 4_000 + 60_000);
    expect(h.calls.filter((c) => c.seat === 1)).toHaveLength(2);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(h.store.countTries).toBe(2 + 2 + 2);
    // Son dos seguidas, no cuatro: la nube espera un minuto, no diez.
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: false });
    await h.clock.run(60_000);
    expect(h.store.countTries).toBe(7);
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: true });
  });

  it('demo: un UsageTimeoutError cuenta como una falla de la cuenta que no es de red', async () => {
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
    expect(warn).toHaveBeenCalledWith('motor de lectura: no se pudo contar una llamada de la demo; la nube espera un minuto', timeout);
    await h.clock.run(60_001);
    expect(h.store.countTries).toBe(3);
    expect(h.progress.at(-1)).toMatchObject({ demoUncountable: true });
    // Ni una sonda: no es un corte de la red, y la sesión sigue con conexión.
    expect(probes).toBe(0);
    expect(h.conn.online()).toBe(true);
    expect(h.calls).toHaveLength(0);
  });

  // Tarea 2b: la cuenta anónima de la demo vive solo en este navegador y el motor corre en una pestaña a la vez (el lock
  // `tiza-reading-engine`), así que la razón del reclamo (D2: dos equipos que leen la misma captura y gastan la cuota de
  // nube dos veces) no aplica. Con Firestore caído y Hosting arriba, el reclamo daba `offline`, el motor salteaba la
  // tira antes de admit() y la cuenta que falla (D5) nunca llegaba.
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
        // Firestore caído: el reclamo da offline y la cuenta de la demo falla sin ser la red (D7: el plazo de 10 s).
        s.forcedClaim = () => 'offline';
        s.countFails = timeout;
        claim = vi.spyOn(s, 'claim');
      },
      // Hosting sigue arriba: la sonda llega al origen.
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
    // Un lote grabado por cada tira de ejemplo; la foto propia, sin él, espera.
    expect(recordedSeats(h).sort()).toEqual([1, 2]);
    expect(statuses(h.states(h.ids[0]))).toEqual(accepted);
    expect(statuses(h.states(h.ids[2]))).toEqual(accepted);
    expect(h.store.slip(h.ids[1]).readings).toEqual([]);
    expect(statuses(h.states(h.ids[1]))).toEqual(TYPES.map(() => ['pending', null]));
  });

  it('outside the demo, the claim rules of Task 1 are unchanged', async () => {
    // Lo mismo fuera de la demo: con conexión y sin reclamo, la tira con llamadas de nube no se lee (D2). Se sondea, se
    // reclama de nuevo cada UNCLAIMED_RETRY_MS, y la cuenta de la demo no llega a pedirse.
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

    // Con el reclamo tomado, se lee con él: se renueva mientras dura y se suelta al final.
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

describe('el reclamo se suelta en segundo plano (tarea 18, enmienda F4)', () => {
  it('la tira siguiente empieza aunque el reclamo de la anterior todavía se esté soltando', async () => {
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

  it('mientras su reclamo se suelta, la misma tira no se vuelve a reclamar; al soltarse, sigue con el resto de su plan', async () => {
    let free = () => {};
    const h = setup({
      routing: LOCAL_ROUTING,
      reply: (c, { calls }) => (c.role === 'nano:per_box' && c.box === 1 && calls.length === 1 ? new Error('session destroyed') : VALUES),
      prepare: (s) => (s.releaseHold = new Promise<void>((resolve) => (free = resolve))),
    });
    await h.clock.run(10_000);
    // Una falla local devuelve la tira a la cola con el resto de su plan listo: espera a que se suelte el reclamo.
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

  it('una falla al soltar el reclamo va a la consola y el motor sigue con la tira siguiente', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const h = setup({ slips: [slipDoc(1), slipDoc(2)], prepare: (s) => (s.releaseError = new Error('permission-denied')) });
      await h.clock.run(10_000);
      expect(h.calls.filter((c) => c.seat === 2)).toHaveLength(2);
      expect(consoleError).toHaveBeenCalledWith('motor de lectura: no se pudo soltar TCKT0001-1', h.store.releaseError);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('queueSlip', () => {
  it('lleva solo las lecturas de la captura vigente, con su casillero, y los tipos en el orden de las preguntas', () => {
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

  it('null con otro ticket, con una tira que no es de ejemplo o sin lecturas para ese número de lista', () => {
    expect(recordedBatch(rec, slipDoc(1, { sample: true, ticketId: 'OTRO0001' }), DEVICE, T0)).toBeNull();
    expect(recordedBatch(rec, slipDoc(1, { sample: false }), DEVICE, T0)).toBeNull();
    expect(recordedBatch(rec, slipDoc(2, { sample: true }), DEVICE, T0)).toBeNull();
    expect(recordedBatch({ ...rec, slips: { '1': [] } }, slipDoc(1, { sample: true }), DEVICE, T0)).toBeNull();
  });

  it('las lecturas grabadas como RECORDED, con la captura vigente, `at` desde now en el mismo orden, y el mismo rol, modelo y raw', () => {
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

  it('una clave agotada, o con OUTAGE_FAILED_ATTEMPTS fallas y la última model_error', () => {
    expect(OUTAGE_FAILED_ATTEMPTS).toBe(2);
    expect(outageSeen(undefined)).toBe(false);
    expect(outageSeen(entry({}))).toBe(false);
    expect(outageSeen(entry({ count: 2, failures: 2, lastFailure: 'bad_json' }))).toBe(false);
    expect(outageSeen(entry({ count: 2, failures: 2, lastFailure: 'model_error' }))).toBe(true);
    expect(outageSeen(entry({ count: 1, failures: 1, exhausted: true, lastFailure: 'bad_shape' }))).toBe(true);
  });
});

describe('isDailyQuotaError', () => {
  it('reconoce la cuota diaria: contiene "429" y "PerDay"', () => {
    expect(isDailyQuotaError(QUOTA_429)).toBe(true);
    expect(isDailyQuotaError('[429 Too Many Requests] GenerateRequestsPerMinutePerProjectPerModel')).toBe(false);
    expect(isDailyQuotaError('[500] PerDay')).toBe(false);
    expect(DEMO_LIMIT_DETAIL).toBe('tiza demo daily limit (429 PerDay)');
  });
});

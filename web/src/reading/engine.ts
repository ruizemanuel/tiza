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
 * El motor de lectura de un equipo (spec §6.4): una tira a la vez, de la cola de tiras de los tickets aprobados.
 *
 * Cada vuelta mira la última foto de la cola, planea cada tira (chooseRecipe y planSlip) y lee la de captura más
 * temprana que tiene llamadas por hacer (o, en la demo, la lectura grabada por recibir) y no está salteada: la reclama
 * (con conexión y fuera de la demo; sin el reclamo, la lee solo si todo su plan es de Nano), carga sus imágenes y hace
 * las llamadas del plan en orden. Cada éxito deja un lote de lecturas; cada intento, bien o mal, queda en el registro,
 * que se guarda al terminar la tira. Sin nada que hacer, duerme hasta el próximo reintento o el fin de un salteo, un
 * `poke()` o una foto nueva de la cola.
 *
 * "Leer ahora en la nube" deja en la tira una marca que vuelve a armar, una vez, sus claves de nube agotadas: el motor
 * la aplica antes de planear (rearm.ts).
 *
 * En la demo, una tira de ejemplo recibe la lectura grabada en lugar de la nube (spec §6.4 y §9) con el 429 de la cuota
 * del día, pasado el tope del visitante, ante una caída (D4: outageSeen en alguna de sus claves de nube) y mientras la
 * demo no puede contar sus llamadas (D5: la pausa `uncountable`). Las fotos propias nunca: siguen con los reintentos o
 * esperan.
 *
 * La cola puede tardar en mostrar lo que este equipo acaba de escribir. Por eso el motor recuerda las lecturas y el
 * registro que escribió de cada captura y los suma a la foto de la cola: así nunca vuelve a planear una llamada que ya
 * hizo.
 */

export interface EngineProgress {
  slipId: string | null; // la tira recién leída; null cuando el motor queda sin nada que hacer
  done: number; // tiras de la cola a las que este equipo ya no les puede agregar nada
  total: number; // tiras de la cola
  recipe: RecipeDecision['recipe'] | null; // la receta con que se leyó `slipId`
  demoLimit: boolean; // la nube está en pausa por el tope diario del visitante de la demo, hasta el día local siguiente
  demoUncountable: boolean; // la nube está en pausa porque la demo no pudo contar sus llamadas (UNCOUNTABLE_PAUSE_MS)
}

export interface EngineDeps {
  store: ReadingStore;
  client: ModelClient;
  clock: { now(): number; sleep(ms: number): Promise<void> };
  config(): TizaConfig;
  routing(): Omit<RoutingInput, 'forceCloud'>; // `online`, la conexión de la sesión: pasa a false si confirmUnreachable da true
  forceCloud(slipId: string): boolean;
  deviceId: string;
  isDemo: boolean; // la cuenta anónima de la demo: lee sin reclamo, y sus tiras de ejemplo pueden recibir la lectura grabada
  recorded: RecordedReadings | null;
  onProgress(p: EngineProgress): void;
  onLocalFailure(): void;
  onLocalSuccess(): void; // una llamada local que agregó lecturas: la sesión reinicia su cuenta de fallas seguidas
  /**
   * Una llamada de nube (o la cuenta de la demo) falló con lo que parece un error de red, o el reclamo de una tira con
   * llamadas de nube dio `offline` con conexión: la sesión sondea el origen. true si no llega (la sesión queda sin
   * conexión); false si llega, y entonces la falla es una más.
   */
  confirmUnreachable(): Promise<boolean>;
  onReached(): void; // una llamada de nube respondió: hay conexión
}

// Viven en ai/modelClient (sin dependencias) para que las páginas las usen sin cargar el motor.
export { DEMO_LIMIT_DETAIL, isDailyQuotaError };

type BoxReading = Reading & { box: number };
/** `network`: la falla es de la red (no llegó al servidor), no del modelo. */
type Outcome = { ok: true; readings: BoxReading[] } | { ok: false; failure: string; detail: string; network: boolean };

/** Lo que este equipo escribió de una captura: la cola puede todavía no mostrarlo. */
interface Written {
  captureId: string;
  readings: BoxReading[];
  log: AttemptLog;
}

/** Una tira de la última foto, planeada. */
interface Slot {
  source: QueueSlip; // el objeto de la cola
  q: QueueSlip; // con lo que este equipo escribió y la cola todavía no muestra
  decision: RecipeDecision;
  calls: PlannedCall[]; // sin las de nube si la tira ya tiene la lectura grabada o la recibe ahora
  recordNow: boolean; // demo: una tira de ejemplo después de una caída (D4) recibe la lectura grabada, sin llamar
  wakeAt: number | null;
  done: boolean;
}

/** Un salteo: hasta una hora, o mientras la tira no cambie (sin contar su reclamo, que cambia este mismo equipo). */
type Skip = { until: number } | { unchanged: string };

/**
 * La nube en pausa para todo el motor, porque una llamada no pudo salir: `limit`, la demo llegó a su tope diario (hasta
 * el día local siguiente, cuando la cuenta vuelve a cero); `uncounted`, la cuenta falló por otra cosa que la red;
 * `uncountable`, falló así UNCOUNTABLE_AFTER veces seguidas (D5).
 */
type CloudPause = { why: 'limit' | 'uncounted' | 'uncountable'; until: number };

/** Cuánto espera la nube tras una cuenta de la demo que falló por otra cosa que la red: lo mismo que un primer reintento. */
const UNCOUNTED_PAUSE_MS = RETRY_WAITS_MS[0];

/** Las cuentas seguidas que fallan sin ser la red tras las que la demo da la nube por incontable un rato (D5). */
export const UNCOUNTABLE_AFTER = 3;
/** Cuánto dura esa pausa: después, la cuenta se vuelve a intentar. */
export const UNCOUNTABLE_PAUSE_MS = 600_000;

/** Las fallas de una clave de nube que, con la última del modelo, cuentan como una caída (D4). */
export const OUTAGE_FAILED_ATTEMPTS = 2;

/**
 * Si el registro de una clave de nube muestra una caída (D4): la clave está agotada, o lleva OUTAGE_FAILED_ATTEMPTS
 * fallas con la última `model_error` (al menos RETRY_WAITS_MS[0] fallando). Una falla suelta no alcanza, y una de red
 * confirmada por la sonda no se anota, así que no cuenta.
 */
export function outageSeen(entry: RoleAttempts | undefined): boolean {
  if (!entry) return false;
  return entry.exhausted || (entry.failures >= OUTAGE_FAILED_ATTEMPTS && entry.lastFailure === 'model_error');
}

/** Si alguna clave de nube del registro muestra una caída. */
function cloudOutage(log: AttemptLog): boolean {
  return Object.entries(log).some(([key, entry]) => key.startsWith('cloud:') && outageSeen(entry));
}

/** El comienzo del día local siguiente a `now`. */
function nextLocalDay(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

const isCloud = (role: PlannedCall['role']) => role.startsWith('cloud:');

/** Lo que cuenta como un cambio de la tira para un salteo: todo menos el reclamo. */
function changeKey(q: QueueSlip): string {
  return JSON.stringify([{ ...q.slip, claim: null }, q.readings.length]);
}

function readingKey(r: BoxReading): string {
  return JSON.stringify([r.box, r.readerId, r.model, r.source, r.at, r.raw, r.mark ?? null]);
}

/** Por clave, el intento con más llamadas (empatados, el de este equipo). */
function mergeLogs(stored: AttemptLog, mine: AttemptLog): AttemptLog {
  const out: AttemptLog = { ...stored };
  for (const [key, entry] of Object.entries(mine)) if (!out[key] || entry.count >= out[key].count) out[key] = entry;
  return out;
}

/** La tira con otras lecturas y otro registro de su captura vigente. */
function withState(q: QueueSlip, readings: BoxReading[], log: AttemptLog): QueueSlip {
  const { exhaustedBoxes } = storedAttempts(q.slip);
  return { ...q, readings, slip: { ...q.slip, attempts: { captureId: q.slip.captureId, log, exhaustedBoxes } } };
}

/** Las llamadas que hace el motor: `nano:per_box` de a un casillero. */
function units(calls: PlannedCall[]): PlannedCall[] {
  return calls.flatMap((c) => (c.role === 'nano:per_box' ? c.boxes.map((n) => ({ ...c, boxes: [n] })) : [c]));
}

/** Si la tira tiene algo que hacer ahora: llamadas, o la lectura grabada después de una caída. */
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
  const releasing = new Set<string>(); // tiras cuyo reclamo se está soltando en segundo plano
  let pause: CloudPause | null = null;
  let uncountedInARow = 0; // cuentas de la demo seguidas que fallaron sin ser la red; un `go` o un `limit` la vuelven a cero
  let latest: QueueSlip[] = [];
  let stopped = false;
  let version = 0; // sube con cada foto de la cola y cada poke
  let waiting: (() => void) | null = null;
  let lastProgress: EngineProgress | null = null;

  function wake(): void {
    version++;
    const resolve = waiting;
    waiting = null;
    resolve?.();
  }

  const current = (id: string) => latest.find((s) => s.id === id);

  /** La receta y el plan miran lo mismo: el interruptor del proyecto también apaga la nube de `routing()`. */
  function routingNow(): Omit<RoutingInput, 'forceCloud'> {
    const r = deps.routing();
    return { ...r, cloudImagesEnabled: r.cloudImagesEnabled && deps.config().cloudImagesEnabled };
  }

  /** Si ahora puede salir una imagen a la nube: con conexión, la preferencia y la configuración del momento. */
  function cloudAllowed(): boolean {
    const r = routingNow();
    return r.online && imagesToCloud(r);
  }

  /** La pausa de la nube, si sigue vigente. */
  function cloudPause(now: number): CloudPause | null {
    if (pause && pause.until <= now) pause = null;
    return pause;
  }

  /** Demo: si la tira puede recibir la lectura grabada (una tira de ejemplo del ticket grabado que todavía no la tiene). */
  function recordable(q: QueueSlip, now: number): boolean {
    if (!deps.isDemo || deps.recorded === null || q.readings.some((r) => r.source === 'RECORDED')) return false;
    return recordedBatch(deps.recorded, q.slip, deps.deviceId, now) !== null;
  }

  /**
   * La tira con lo que este equipo escribió de su captura vigente y la marca de "leer ahora en la nube" aplicada
   * (rearm.ts). La marca va a cada registro antes de juntarlos: si no, el intento agotado de uno ganaría por su cuenta.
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
   * El plan de una tira de la cola, con la configuración y la conexión del momento. Una tira resuelta (readingOpen
   * false: cada casillero aceptado, en blanco, desempatado, revisado, o a revisión por algo que otra lectura no
   * cambia) no tiene llamadas con ninguna receta ni con "leer ahora en la nube": planSlip pediría las lecturas de los
   * roles de la receta nueva, que no cambian nada (tarea 18, F3). Una captura nueva no tiene lecturas, así que se lee.
   */
  function planOne(source: QueueSlip, now: number): Slot {
    const cfg = deps.config();
    const routing = routingNow();
    const q = withWritten(source);
    const decision = chooseRecipe({ ...routing, forceCloud: deps.forceCloud(source.id) });
    if (!readingOpen(q)) return { source, q, decision, calls: [], recordNow: false, wakeAt: null, done: true };
    const { states, plan } = slipStates(q, decision, cfg.models, { arbiterAutoAccept: cfg.arbiterAutoAccept }, routing.online, now);
    // Demo: con la lectura grabada ya agregada, la tira no vuelve a la nube. Una tira de ejemplo cuyo registro muestra
    // una caída en alguna clave de nube (D4; de esta sesión o de otra) la recibe antes de cualquier llamada de nube, sin
    // llamar, aunque su plan de nube esté vacío porque esas claves se agotaron. Con la nube en pausa, sus llamadas no se
    // planean y la tira espera sin gastar intentos; pasado el tope, o mientras la demo no puede contar sus llamadas, una
    // tira de ejemplo igual va a readNow, que le da la lectura grabada sin volver a contar.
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
        console.error(`motor de lectura: no se pudo planear la tira ${source.id}`, error);
      }
    }
    // Se olvida lo de las tiras que ya no están en la cola o que tienen otra captura; las imágenes, también al terminar.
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
      console.error('motor de lectura: falló onProgress', error);
    }
  }

  /** Avisa a la sesión cómo salió una llamada; una falla de quien escucha no corta la tira. */
  function notify(hook: 'onLocalFailure' | 'onLocalSuccess' | 'onReached'): void {
    try {
      deps[hook]();
    } catch (error) {
      console.error(`motor de lectura: falló ${hook}`, error);
    }
  }

  /**
   * El reclamo, u `offline` si la transacción no termina en CLAIM_TIMEOUT_MS: el motor no la espera más, y attempt hace
   * con ese `offline` lo mismo que con el de la transacción. Un reclamo que la transacción toma después queda a su
   * plazo, sin soltarlo: vence a LEASE_MS del pedido (su `until` sale de `now`), este equipo lo vuelve a tomar cuando
   * quiera (claimDecision deja tomar un reclamo propio) y otro equipo espera como mucho eso. Soltarlo podría soltar uno
   * nuevo de este mismo equipo.
   */
  function claimWithin(id: string, captureId: string): Promise<Awaited<ReturnType<ReadingStore['claim']>>> {
    const deadline = clock.sleep(CLAIM_TIMEOUT_MS).then(() => 'offline' as const);
    return Promise.race([store.claim(id, captureId, clock.now()), deadline]);
  }

  /** Si la sesión confirma que no llega al origen (ver EngineDeps.confirmUnreachable); una falla de quien sondea es false. */
  async function cut(): Promise<boolean> {
    try {
      return await deps.confirmUnreachable();
    } catch (error) {
      console.error('motor de lectura: falló confirmUnreachable', error);
      return false;
    }
  }

  /** Renueva el reclamo cada RENEW_MS hasta `stop()`. */
  function keepClaim(id: string): { stop(): void } {
    let on = true;
    void (async () => {
      for (;;) {
        await clock.sleep(RENEW_MS);
        if (!on || stopped) return;
        try {
          await store.renew(id, clock.now());
        } catch (error) {
          console.error(`motor de lectura: no se pudo renovar el reclamo de ${id}`, error);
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
   * Suelta el reclamo sin que el motor lo espere: la tira siguiente empieza enseguida (tarea 18, F4). Mientras tanto
   * esta tira no se vuelve a reclamar, porque un reclamo nuevo de este equipo podría quedar soltado por este. Al
   * terminar, bien o mal, el motor vuelve a mirar la cola; una falla va a la consola.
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
      .catch((error: unknown) => console.error(`motor de lectura: no se pudo soltar ${id}`, error))
      .finally(() => {
        releasing.delete(id);
        wake();
      });
  }

  /** Las imágenes de la captura, con caché por captura; null si no cargan. */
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
      if (!box) throw new Error(`la tira no tiene la imagen del casillero ${call.boxes[0]}`);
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
   * Si una llamada de nube puede salir: `go`, contada (fuera de la demo, siempre). Si no, no sale y no es un intento
   * (no se anota, no gasta reintentos ni cuenta como fallida en el panel de transparencia):
   * - `limit`: la demo llegó a su tope, ahora o antes; la nube queda en pausa hasta el día local siguiente, sin volver
   *   a contar. Una tira de ejemplo recibe la lectura grabada.
   * - `uncountable`: la cuenta falló sin ser la red UNCOUNTABLE_AFTER veces seguidas, ahora o antes (D5); la nube queda
   *   en pausa UNCOUNTABLE_PAUSE_MS, sin volver a contar, y al vencer la cuenta se vuelve a intentar. Una tira de
   *   ejemplo recibe la lectura grabada; las propias esperan.
   * - `stop`: la cuenta falló. Por la red (Firestore `unavailable` y la sonda que no llega al origen), la sesión queda
   *   sin conexión; por otra cosa (también un UsageTimeoutError, D7), la nube queda en pausa UNCOUNTED_PAUSE_MS.
   * Una cuenta que responde, `go` o `limit`, vuelve a cero las fallas seguidas; un corte confirmado no las toca.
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
      // Un corte confirmado ya dejó la sesión sin conexión; cualquier otra falla de la cuenta pausa la nube.
      if (isNetworkError(error) && (await cut())) return 'stop';
      uncountedInARow++;
      if (uncountedInARow >= UNCOUNTABLE_AFTER) {
        const minutes = UNCOUNTABLE_PAUSE_MS / 60_000;
        console.warn(`motor de lectura: la cuenta de la demo falló ${uncountedInARow} veces seguidas; la nube espera ${minutes} minutos`, error);
        pause = { why: 'uncountable', until: clock.now() + UNCOUNTABLE_PAUSE_MS };
        return 'uncountable';
      }
      console.warn('motor de lectura: no se pudo contar una llamada de la demo; la nube espera un minuto', error);
      pause = { why: 'uncounted', until: clock.now() + UNCOUNTED_PAUSE_MS };
      return 'stop';
    }
  }

  /**
   * Hace las llamadas del plan de la tira y guarda el registro. Con otra captura en la cola, o con el motor parado,
   * abandona sin escribir nada más: después de stop() la cola ya no avisa, así que no se sabría si la captura cambió.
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
    // Las claves que anota esta lectura: saveAttempts escribe solo esas y no pisa las que otro lector anotó mientras.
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
     * Demo: agrega la lectura grabada si la tira es de ejemplo y todavía no la tiene. true si la tira la tiene. No es
     * una llamada a un modelo: no anota nada en el registro.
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

    // Demo: una tira de ejemplo cuyo registro ya muestra una caída (D4) recibe la lectura grabada sin llamar a la nube.
    if (slot.recordNow) {
      if (abandoned()) return;
      await addRecorded();
    }

    for (const call of units(slot.calls)) {
      const cloud = isCloud(call.role);
      if (cloud && recorded) continue;
      if (abandoned()) return;
      if (cloud) {
        // El docente pudo pasar a "Solo mis dispositivos", o el interruptor se apagó: se deja la tira sin registrar.
        if (!cloudAllowed()) break;
        await pace(call.model);
        if (abandoned()) return;
        if (!cloudAllowed()) break;
      }
      if (cloud) {
        const admitted = await admit();
        if (abandoned()) return;
        if (admitted !== 'go') {
          // Pasado el tope, o sin poder contar (D5), una tira de ejemplo sigue con la lectura grabada (y sin más nube);
          // si no, la tira espera.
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
        // Parece de la red: si la sonda tampoco llega al origen, no llegó al servidor. No es un intento, no gasta
        // reintentos ni cuenta como una llamada fallida, y la sesión queda sin conexión (routing().online pasa a false):
        // el motor deja de planear la nube hasta que vuelva. Si la sonda llega, es una falla más (un endpoint bloqueado,
        // CORS, un chunk que falta) y se anota: así llega a agotarse.
        const offline = await cut();
        if (abandoned()) return;
        if (offline) break;
      }
      note(key, { ok: false, failure: outcome.failure }, call.model);
      if (!cloud) {
        // Una llamada local que falla devuelve la tira a la cola: el resto de su plan espera a la próxima vuelta.
        notify('onLocalFailure');
        break;
      }
      // La llamada salió y falló, así que se anota. Una tira de ejemplo de la demo recibe la lectura grabada, y ya no
      // vuelve a la nube, con la cuota diaria de la nube (un 429 real) o ante una caída (D4): con esta falla, la clave
      // quedó agotada o lleva OUTAGE_FAILED_ATTEMPTS fallas con la última del modelo.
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
   * Reclama, carga y lee la tira. false si se salteó (reclamo ajeno, captura vieja, imágenes que no cargan, error).
   * En la demo no reclama (tarea 2b): su cuenta anónima vive solo en este navegador y el motor corre en una pestaña a la
   * vez (el lock de useEngine), así que ningún otro equipo puede leer la misma captura ni gastar la cuota dos veces, que
   * es la razón del reclamo (D2). Así, con Firestore caído y el origen que responde, la tira llega a admit() y la cuenta
   * que falla lleva a la pausa `uncountable` (D5) en lugar de un salteo tras otro.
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
        if (result === 'offline' && slot.calls.some((c) => isCloud(c.role))) {
          // Con conexión y sin reclamo, una tira con llamadas de nube no se lee (D2): gastaría la cuota de nube dos
          // veces, y otro equipo podría reclamar y leer la misma captura. La transacción no llegó al servidor, no
          // terminó en CLAIM_TIMEOUT_MS, o la captura propia no llegó a tiempo: como una falla que parece de la red, se
          // sondea el origen. Si no llega, la sesión ya quedó sin conexión; si llega, se reclama de nuevo en
          // UNCLAIMED_RETRY_MS. Una tira de solo Nano sigue leyéndose sin reclamo: no gasta cuota (spec §6.4).
          if (!(await cut())) skips.set(id, { until: clock.now() + UNCLAIMED_RETRY_MS });
          return false;
        }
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
      // Mientras el reclamo iba al servidor pudo llegar más de la tira (sus lecturas, si la cola estaba cargando):
      // se lee con el plan de la cola de ahora. Con otra captura o sin nada pendiente, se suelta y se sigue.
      const source = current(id);
      if (!source || source.slip.captureId !== captureId) return false;
      const fresh = planOne(source, clock.now());
      if (!hasWork(fresh)) return false;
      await readNow(fresh, toRead);
      return true;
    } catch (error) {
      console.error(`motor de lectura: falló la tira ${id}`, error);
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
        console.error('motor de lectura: falló una vuelta', error);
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
    /** Vuelve a mirar la cola. Algo de afuera cambió (conexión, ajustes): las tiras salteadas por imágenes o captura se reintentan. */
    poke() {
      for (const [id, skip] of skips) if ('unchanged' in skip) skips.delete(id);
      wake();
    },
  };
}

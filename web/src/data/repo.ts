import { FieldPath, collection, deleteField, doc, getDoc, getDocs, onSnapshot, query, runTransaction, setDoc } from 'firebase/firestore';
import { updateDoc, where, writeBatch } from 'firebase/firestore';
import type { CollectionReference, DocumentData, DocumentReference, DocumentSnapshot, FirestoreError, QuerySnapshot, SnapshotListenOptions } from 'firebase/firestore';
import type { AttemptKey, AttemptLog, GroupKey, Misconception } from '@tiza/shared';
import { getTizaDb } from '../firebase';
import { captureDocs, classFromData, classToData, nextUsage, noteFromData, noteToData, slipImagesFromData } from './codec';
import { slipImagesToData, toBytes, withNewMisconception } from './codec';
import type { CaptureImages, CaptureSlip } from './codec';
import { claimDecision, parseReadingBatch, slipId } from './schema';
import type { ClassDoc, CloudRearm, DeviceDoc, NoteDoc, PlanDoc, ReadingBatchDoc, SettingsDoc, SlipDoc } from './schema';
import type { SlipImagesDoc, SuggestionDoc, TicketDoc, UsageDoc } from './schema';
import { NeedsConnectionError, cachedSnapshot, docWritesReachedServer, isOffline, isUnavailable, localWritesReachedServer, writtenLocally } from './writes';

/*
 * El repositorio: todo acceso a Firestore pasa por acá, bajo `users/{uid}/` (las rutas, en schema.ts). Las funciones
 * puras sobre los documentos están en codec.ts y la forma de escribir, en writes.ts. Este módulo vuelve a exportar lo
 * público de los dos: el resto de la app importa todo de `data/repo`.
 *
 * - Bytes: el SDK acepta bytes solo como `Bytes`. codec.ts convierte Uint8Array ↔ Bytes al escribir y al leer; el
 *   resto de la app solo ve Uint8Array.
 * - Escrituras simples (set, update, lotes): la promesa se cumple cuando la escritura quedó en la caché local, sin
 *   esperar el acuse del servidor, que sin conexión no llega. Una falla en el equipo se lanza. Una falla posterior del
 *   servidor (permisos, App Check, un update sobre un documento que no existe) llega a `subscribeWriteErrors`, o a
 *   console.error si nadie escucha, y Firestore deshace el cambio local. `subscribeSlips` expone `hasPendingWrites`
 *   para mostrar lo que falta subir.
 * - Transacciones (reclamos, errores conceptuales, uso de la demo, retención): leen el servidor, no la caché, así que
 *   no ven lo que este equipo escribió y el servidor todavía no confirmó (una captura recién hecha, un ticket recién
 *   guardado). Regla: antes de una transacción, mirar la caché local. Si la caché ya muestra la captura pedida, con
 *   escrituras pendientes, y el servidor muestra otra o ninguna (la caché adelantada), `claimSlip` espera a que lleguen
 *   las escrituras de la tira (docWritesReachedServer) como mucho `ownCaptureWaitMs` y reintenta la transacción una
 *   vez. Si no llegan, o en `renewClaim`, que no espera, los reclamos devuelven `offline`, y también si la caché muestra
 *   la captura sin pendientes y el servidor otra: nunca un `stale` falso. Otras escrituras pendientes de la tira (un
 *   saveAttempts sin confirmar) no impiden reclamar ni renovar. Sin reclamo, dos equipos pueden leer la misma captura
 *   (sin conexión, o una tira de solo Nano): `saveAttempts` escribe el registro por clave, así no pisa las claves que
 *   anotó el otro. Si su documento tiene escrituras pendientes,
 *   `addMisconception`, `setImagesDeleteAfter` y `scheduleImagesDeletion` esperan a que lleguen todas las escrituras
 *   pendientes del equipo (localWritesReachedServer, con waitForPendingWrites); `releaseClaim` espera solo las de su
 *   tira (docWritesReachedServer, con un oyente del documento). Las dos esperas tienen un tope, y sin conexión fallan
 *   enseguida con el resultado que documenta cada función. `deleteExpiredImages` saltea las imágenes con escrituras
 *   pendientes. `incrementUsage` no lo necesita: `meta/usage` solo se escribe por transacción; su transacción tiene un
 *   plazo (USAGE_TIMEOUT_MS), porque una que no termina frenaría la demo.
 * - Consultas: filtran por un solo campo, sin orderBy (alcanzan los índices automáticos), y se ordenan acá. Las
 *   lecturas de una vez (get*) traen lo del servidor o, sin conexión, lo de la caché, y fallan si no está ahí.
 * - Cada subscribe* devuelve la función para cancelar. Sus errores van a console.error y a `onError`, si se pasa.
 */

export { MAX_MISCONCEPTIONS, SLIP_IMAGES_MAX_BYTES, captureDocs, classFromData, classToData, fromBytes, localDay, nextUsage } from './codec';
export { noteFromData, noteToData, slipImagesByteSize, slipImagesFromData, slipImagesToData, toBytes, withNewMisconception } from './codec';
export type { CaptureImages, CaptureSlip } from './codec';
export { NeedsConnectionError, PENDING_WRITES_TIMEOUT_MS, subscribeWriteErrors } from './writes';
export type { WriteError } from './writes';

/** Un documento leído, con su id. */
export interface Entry<T> {
  id: string;
  doc: T;
}

/** Una tira, con `hasPendingWrites`: tiene cambios locales que todavía no llegaron al servidor. */
export interface SlipEntry extends Entry<SlipDoc> {
  hasPendingWrites: boolean;
}

export type ClaimResult = 'claimed' | 'taken' | 'stale' | 'offline';

type OnError = (error: FirestoreError) => void;

// ---------------------------------------------------------------------------------------------------------------
// Ayudantes de Firestore

function userDoc(uid: string, ...path: string[]): DocumentReference {
  return doc(getTizaDb(), 'users', uid, ...path);
}

function userCollection(uid: string, name: string): CollectionReference {
  return collection(getTizaDb(), 'users', uid, name);
}

function reportTo(what: string, onError: OnError | undefined): OnError {
  return (error) => {
    console.error(`${what}:`, error);
    onError?.(error);
  };
}

function entries<T>(snap: QuerySnapshot, read: (data: DocumentData) => T | null): Entry<T>[] {
  const list: Entry<T>[] = [];
  for (const d of snap.docs) {
    const value = read(d.data());
    if (value !== null) list.push({ id: d.id, doc: value });
  }
  return list;
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function newestFirst(a: Entry<{ createdAt: number }>, b: Entry<{ createdAt: number }>): number {
  return b.doc.createdAt - a.doc.createdAt || byId(a, b);
}

function bySeat(a: Entry<{ seat: number }>, b: Entry<{ seat: number }>): number {
  return a.doc.seat - b.doc.seat || byId(a, b);
}

const asIs = <T>(data: DocumentData) => data as T;

/**
 * Un documento, o null si no existe; `fromCache` dice si la foto viene de la caché local y no del servidor. Sin
 * `includeMetadataChanges` en `options`, el SDK no avisa una foto que solo cambia `fromCache`.
 */
function subscribeDoc<T>(
  ref: DocumentReference,
  read: (data: DocumentData) => T | null,
  cb: (value: T | null, fromCache: boolean) => void,
  what: string,
  onError?: OnError,
  options?: SnapshotListenOptions,
): () => void {
  const next = (snap: DocumentSnapshot) => cb(snap.exists() ? read(snap.data()) : null, snap.metadata.fromCache);
  return options ? onSnapshot(ref, options, next, reportTo(what, onError)) : onSnapshot(ref, next, reportTo(what, onError));
}

// ---------------------------------------------------------------------------------------------------------------
// Cursos

/**
 * Un id automático para un curso nuevo, generado en este equipo (sirve sin conexión). Existe antes que el curso porque
 * el sobre de la lista va atado al id.
 */
export function newClassId(uid: string): string {
  return doc(userCollection(uid, 'classes')).id;
}

/** Crea el curso con el id dado (de newClassId) o, sin id, con uno automático, y devuelve el id. */
export async function createClass(uid: string, c: ClassDoc, id?: string): Promise<string> {
  const ref = id ? userDoc(uid, 'classes', id) : doc(userCollection(uid, 'classes'));
  await writtenLocally(setDoc(ref, classToData(c)), ref, 'createClass');
  return ref.id;
}

/** Los cursos, el más nuevo primero. */
export function subscribeClasses(uid: string, cb: (classes: Entry<ClassDoc>[]) => void, onError?: OnError): () => void {
  return onSnapshot(userCollection(uid, 'classes'), (snap) => cb(entries(snap, classFromData).sort(newestFirst)), reportTo('subscribeClasses', onError));
}

/** El curso, una vez; null si no existe. */
export async function getClass(uid: string, classId: string): Promise<ClassDoc | null> {
  const snap = await getDoc(userDoc(uid, 'classes', classId));
  return snap.exists() ? classFromData(snap.data()) : null;
}

export async function updateClassRoster(uid: string, classId: string, roster: Uint8Array | null): Promise<void> {
  const ref = userDoc(uid, 'classes', classId);
  await writtenLocally(updateDoc(ref, { roster: roster ? toBytes(roster) : null }), ref, 'updateClassRoster');
}

// ---------------------------------------------------------------------------------------------------------------
// Tickets

/** Escribe el ticket completo bajo el id de 8 caracteres del QR. */
export async function saveTicket(uid: string, ticketId: string, ticket: TicketDoc): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  await writtenLocally(setDoc(ref, ticket), ref, 'saveTicket');
}

/** Los tickets del curso, el más nuevo primero. */
export function subscribeTickets(uid: string, classId: string, cb: (tickets: Entry<TicketDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'tickets'), where('classId', '==', classId));
  return onSnapshot(q, (snap) => cb(entries(snap, asIs<TicketDoc>).sort(newestFirst)), reportTo('subscribeTickets', onError));
}

export function subscribeTicket(uid: string, ticketId: string, cb: (ticket: TicketDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'tickets', ticketId), asIs<TicketDoc>, cb, 'subscribeTicket', onError);
}

/** El ticket, una vez; null si no existe. */
export async function getTicket(uid: string, ticketId: string): Promise<TicketDoc | null> {
  const snap = await getDoc(userDoc(uid, 'tickets', ticketId));
  return snap.exists() ? (snap.data() as TicketDoc) : null;
}

export async function approveTicket(uid: string, ticketId: string, now: number = Date.now()): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  await writtenLocally(updateDoc(ref, { status: 'approved', approvedAt: now }), ref, 'approveTicket');
}

/** Mueve al alumno a otro grupo; con null, deshace el traslado. */
export async function setGroupOverride(uid: string, ticketId: string, seat: number, group: GroupKey | null): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  const field = new FieldPath('groupOverrides', String(seat));
  await writtenLocally(updateDoc(ref, field, group ?? deleteField()), ref, 'setGroupOverride');
}

/**
 * Agrega un error conceptual al ticket, en una transacción, y devuelve su id (`m<k>`, ver withNewMisconception). Si
 * el ticket ya tiene MAX_MISCONCEPTIONS, lanza y no escribe nada. Primero espera a que lleguen al servidor las
 * escrituras pendientes del ticket (un saveTicket recién hecho). Sin conexión, o si esas escrituras no llegan a
 * tiempo, lanza NeedsConnectionError sin escribir nada.
 */
export async function addMisconception(uid: string, ticketId: string, m: Omit<Misconception, 'id'>): Promise<string> {
  const ref = userDoc(uid, 'tickets', ticketId);
  if (!(await localWritesReachedServer(ref))) throw new NeedsConnectionError('addMisconception');
  try {
    return await runTransaction(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error(`No existe el ticket ${ticketId}`);
      const current: unknown = snap.get('misconceptions');
      const { id, misconceptions } = withNewMisconception(Array.isArray(current) ? current : [], m);
      tx.update(ref, { misconceptions });
      return id;
    });
  } catch (error) {
    if (isUnavailable(error)) throw new NeedsConnectionError('addMisconception');
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tiras

/**
 * Guarda una captura en un solo lote: la tira completa (sin reclamo, con el registro de intentos vacío de esta
 * captura) y sus imágenes (sin fecha de borrado), bajo `slipId(ticketId, seat)`. Reemplaza la captura anterior; las
 * lecturas viejas quedan en `readings/` y `currentReadings` las descarta. Sirve sin conexión: se cumple cuando el lote
 * está en la caché local.
 */
export async function putCapture(uid: string, slip: CaptureSlip, images: CaptureImages): Promise<void> {
  const docs = captureDocs(slip, images);
  const slipRef = userDoc(uid, 'slips', docs.id);
  const batch = writeBatch(getTizaDb());
  batch.set(slipRef, docs.slip);
  batch.set(userDoc(uid, 'slipImages', docs.id), slipImagesToData(docs.images));
  await writtenLocally(batch.commit(), slipRef, 'putCapture');
}

/** Las tiras del ticket, por número de lista. Avisa también los cambios de `hasPendingWrites`. */
export function subscribeSlips(uid: string, ticketId: string, cb: (slips: SlipEntry[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'slips'), where('ticketId', '==', ticketId));
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snap) => {
      const slips = snap.docs.map((d) => ({ id: d.id, doc: d.data() as SlipDoc, hasPendingWrites: d.metadata.hasPendingWrites }));
      cb(slips.sort(bySeat));
    },
    reportTo('subscribeSlips', onError),
  );
}

/** Las tiras del ticket, una vez, por número de lista. */
export async function getSlips(uid: string, ticketId: string): Promise<Entry<SlipDoc>[]> {
  const snap = await getDocs(query(userCollection(uid, 'slips'), where('ticketId', '==', ticketId)));
  return entries(snap, asIs<SlipDoc>).sort(bySeat);
}

/** Todas las tiras del usuario, una vez, por id: solo los metadatos (las imágenes van en otro documento). */
export async function getAllSlips(uid: string): Promise<Entry<SlipDoc>[]> {
  return entries(await getDocs(userCollection(uid, 'slips')), asIs<SlipDoc>).sort(byId);
}

/** Las imágenes de la tira, del servidor o, sin conexión, de la caché; null si no existen o están rotas. */
export async function getSlipImages(uid: string, slipId: string): Promise<SlipImagesDoc | null> {
  const snap = await getDoc(userDoc(uid, 'slipImages', slipId));
  return snap.exists() ? slipImagesFromData(snap.data()) : null;
}

export function subscribeSlipImages(uid: string, slipId: string, cb: (images: SlipImagesDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'slipImages', slipId), slipImagesFromData, cb, 'subscribeSlipImages', onError);
}

// ---------------------------------------------------------------------------------------------------------------
// Lecturas

/** Agrega un lote de lecturas con un id automático; nunca pisa otro. Lanza si el lote no cumple parseReadingBatch. */
export async function appendReadings(uid: string, batch: ReadingBatchDoc): Promise<void> {
  const parsed = parseReadingBatch(batch);
  if (!parsed || parsed.dropped > 0) throw new Error('appendReadings: el lote no cumple el contrato de lecturas');
  const ref = doc(userCollection(uid, 'readings'));
  await writtenLocally(setDoc(ref, parsed.batch), ref, 'appendReadings');
}

function firstAt(batch: ReadingBatchDoc): number {
  return batch.readings.reduce((min, r) => Math.min(min, r.at), Number.POSITIVE_INFINITY);
}

/**
 * Los lotes de la consulta, ordenados por su lectura más temprana. `dropped` cuenta las lecturas descartadas por
 * parseReadingBatch; un lote mal formado entero cuenta como una.
 */
function readingBatches(snap: QuerySnapshot): { batches: ReadingBatchDoc[]; dropped: number } {
  let dropped = 0;
  const kept: { id: string; batch: ReadingBatchDoc; at: number }[] = [];
  for (const d of snap.docs) {
    const parsed = parseReadingBatch(d.data());
    if (!parsed) {
      dropped++;
      continue;
    }
    dropped += parsed.dropped;
    kept.push({ id: d.id, batch: parsed.batch, at: firstAt(parsed.batch) });
  }
  kept.sort((a, b) => (a.at === b.at ? byId(a, b) : a.at < b.at ? -1 : 1));
  return { batches: kept.map((k) => k.batch), dropped };
}

function ticketReadings(uid: string, ticketId: string) {
  return query(userCollection(uid, 'readings'), where('ticketId', '==', ticketId));
}

/** Los lotes de lecturas del ticket, de todas las capturas, como los arma readingBatches. */
export function subscribeReadings(uid: string, ticketId: string, cb: (batches: ReadingBatchDoc[], dropped: number) => void, onError?: OnError): () => void {
  return onSnapshot(
    ticketReadings(uid, ticketId),
    (snap) => {
      const { batches, dropped } = readingBatches(snap);
      cb(batches, dropped);
    },
    reportTo('subscribeReadings', onError),
  );
}

/** Los lotes de lecturas del ticket, una vez, en el mismo orden que subscribeReadings. */
export async function getReadings(uid: string, ticketId: string): Promise<ReadingBatchDoc[]> {
  return readingBatches(await getDocs(ticketReadings(uid, ticketId))).batches;
}

// ---------------------------------------------------------------------------------------------------------------
// Cola de lectura

/** Lo que dejó una transacción de reclamo. `behind`: la caché está adelantada (ver leaseOnce); nunca sale de lease. */
type LeaseStep = ClaimResult | 'behind';

/**
 * Una transacción de reclamo, con las reglas de claimDecision. La transacción lee el servidor, que no tiene lo que este
 * equipo escribió sin confirmación (la captura recién guardada con putCapture), así que antes mira la caché. Si la
 * caché ya muestra la captura `captureId` y el servidor muestra otra o ninguna, no hay un `stale` falso: con escrituras
 * pendientes en la caché, la captura de este equipo todavía no llegó (`behind`, la caché adelantada); sin ellas,
 * `offline`. Otras escrituras pendientes de la tira (un saveAttempts sin confirmar) no cambian la captura, así que no
 * impiden reclamar ni renovar.
 */
async function leaseOnce(ref: DocumentReference, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<LeaseStep> {
  const cached = await cachedSnapshot(ref);
  const cachedIsCurrent = cached !== null && cached.exists() && cached.get('captureId') === captureId;
  const ownCapturePending = cachedIsCurrent && cached.metadata.hasPendingWrites;
  try {
    return await runTransaction<LeaseStep>(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      const server = snap.exists() ? (snap.data() as SlipDoc) : null;
      if (cachedIsCurrent && server?.captureId !== captureId) return ownCapturePending ? 'behind' : 'offline';
      if (!server) return 'stale';
      const decision = claimDecision(server, captureId, deviceId, now);
      if (decision !== 'claim') return decision;
      tx.update(ref, { claim: { deviceId, until: now + leaseMs } });
      return 'claimed';
    });
  } catch (error) {
    if (isUnavailable(error)) return 'offline';
    throw error;
  }
}

/**
 * Toma o extiende el reclamo (leaseOnce). Con la caché adelantada (una captura de este equipo que el servidor todavía
 * no tiene) y `ownCaptureWaitMs` > 0, espera a que lleguen las escrituras de la tira (docWritesReachedServer) hasta
 * `ownCaptureWaitMs` desde que empezó, y corre la transacción una vez más: así un reclamo pedido enseguida de capturar
 * se toma apenas llega el lote, en lugar de dar `offline` y dejar que otro equipo lea la misma captura (D2). Si no
 * llegan, o el servidor sigue sin la captura, `offline`. La transacción no puede esperar adentro: la espera va afuera.
 */
async function lease(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number, ownCaptureWaitMs: number): Promise<ClaimResult> {
  if (isOffline()) return 'offline';
  const started = Date.now();
  const ref = userDoc(uid, 'slips', slipId);
  const first = await leaseOnce(ref, captureId, deviceId, now, leaseMs);
  if (first !== 'behind') return first;
  const left = ownCaptureWaitMs - (Date.now() - started);
  if (left <= 0 || !(await docWritesReachedServer(ref, left))) return 'offline';
  const second = await leaseOnce(ref, captureId, deviceId, now, leaseMs);
  return second === 'behind' ? 'offline' : second;
}

/**
 * Reclama la tira por `leaseMs` para no duplicar trabajo con otro equipo. `stale` si la captura ya no es la vigente
 * (o la tira no existe); `taken` si otro equipo la tiene; `offline` sin conexión, si la transacción falla por
 * `unavailable` o si el servidor todavía no tiene lo que la caché de este equipo muestra de la tira, también después
 * de esperar su captura como mucho `ownCaptureWaitMs` (ver lease). Con `offline` y conexión, el motor lee sin reclamo
 * solo una tira cuyo plan es todo de Nano; una con llamadas de nube la vuelve a reclamar más tarde (D2).
 */
export function claimSlip(
  uid: string,
  slipId: string,
  captureId: string,
  deviceId: string,
  now: number,
  leaseMs: number,
  ownCaptureWaitMs: number,
): Promise<ClaimResult> {
  return lease(uid, slipId, captureId, deviceId, now, leaseMs, ownCaptureWaitMs);
}

/**
 * Extiende el reclamo propio hasta `now + leaseMs`. Mismas reglas y resultados que claimSlip, pero sin esperar: con la
 * caché adelantada, `offline` enseguida.
 */
export function renewClaim(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<ClaimResult> {
  return lease(uid, slipId, captureId, deviceId, now, leaseMs, 0);
}

/**
 * Suelta el reclamo solo si es de este equipo. La transacción lee el servidor, así que antes espera a que llegue el
 * saveAttempts que el motor acaba de escribir en la misma tira, y solo las escrituras de esa tira
 * (docWritesReachedServer): si ese saveAttempts llegaba después de la lectura, el commit fallaba con
 * failed-precondition, un 400 en la consola por cada tira leída, y el SDK lo reintentaba (tarea 18, F4). Sin conexión,
 * o si esas escrituras no llegan a tiempo, no hace nada: el plazo vence solo. El motor no la espera (la corre en
 * segundo plano).
 */
export async function releaseClaim(uid: string, slipId: string, deviceId: string): Promise<void> {
  const ref = userDoc(uid, 'slips', slipId);
  if (!(await docWritesReachedServer(ref))) return;
  try {
    await runTransaction(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      const claim = snap.exists() ? (snap.data() as SlipDoc).claim : null;
      if (claim?.deviceId === deviceId) tx.update(ref, { claim: null });
    });
  } catch (error) {
    if (!isUnavailable(error)) throw error;
  }
}

/**
 * Guarda el registro de intentos de la captura y los casilleros agotados que calculó el motor. Quien lo lea descarta
 * un registro de otra captura. Sirve sin conexión.
 *
 * Dos equipos pueden leer la misma captura (sin conexión, o una tira de solo Nano sin reclamo), y cada uno guarda el
 * registro que vio al empezar más lo suyo (D3). Si la caché de la tira tiene el registro de esta captura, o ninguno,
 * escribe por clave: `attempts.captureId`, `attempts.exhaustedBoxes` entero (gana el último que guarda) y
 * `attempts.log.<clave>` solo para las claves de `touched`, las que anotó esta lectura; así no pisa las que anotó el
 * otro. Las claves llevan `:` y `#`, así que van como FieldPath, nunca como rutas con puntos. Con el registro de otra
 * captura, o sin la tira en la caché, reemplaza el campo entero: un registro viejo no se mezcla con el nuevo.
 */
export async function saveAttempts(
  uid: string,
  slipId: string,
  captureId: string,
  log: AttemptLog,
  exhaustedBoxes: number[],
  touched: readonly AttemptKey[],
): Promise<void> {
  const ref = userDoc(uid, 'slips', slipId);
  const cached = await cachedSnapshot(ref);
  const inCache = cached?.exists() === true;
  const stored: unknown = inCache ? cached?.get('attempts') : undefined;
  const perKey = inCache && (stored == null || (stored as { captureId?: unknown }).captureId === captureId);
  if (!perKey) {
    await writtenLocally(updateDoc(ref, { attempts: { captureId, log, exhaustedBoxes } }), ref, 'saveAttempts');
    return;
  }
  const more: unknown[] = [new FieldPath('attempts', 'exhaustedBoxes'), exhaustedBoxes];
  for (const key of touched) if (log[key]) more.push(new FieldPath('attempts', 'log', key), log[key]);
  await writtenLocally(updateDoc(ref, new FieldPath('attempts', 'captureId'), captureId, ...more), ref, 'saveAttempts');
}

/**
 * Guarda en la tira la marca de un "Leer ahora en la nube" (reading/rearm.ts); reemplaza la anterior. Sirve sin
 * conexión. Una captura nueva (putCapture) la borra con el resto de la tira.
 */
export async function rearmCloudReads(uid: string, slipId: string, rearm: CloudRearm): Promise<void> {
  const ref = userDoc(uid, 'slips', slipId);
  await writtenLocally(updateDoc(ref, { cloudRearm: rearm }), ref, 'rearmCloudReads');
}

// ---------------------------------------------------------------------------------------------------------------
// Equipos y ajustes

export async function upsertDevice(uid: string, deviceId: string, device: DeviceDoc): Promise<void> {
  const ref = userDoc(uid, 'devices', deviceId);
  await writtenLocally(setDoc(ref, device), ref, 'upsertDevice');
}

/** Los equipos del docente, el activo más recientemente primero. */
export function subscribeDevices(uid: string, cb: (devices: Entry<DeviceDoc>[]) => void, onError?: OnError): () => void {
  return onSnapshot(
    userCollection(uid, 'devices'),
    (snap) => cb(entries(snap, asIs<DeviceDoc>).sort((a, b) => b.doc.lastActiveAt - a.doc.lastActiveAt || byId(a, b))),
    reportTo('subscribeDevices', onError),
  );
}

/**
 * Los ajustes; null si el docente todavía no guardó ninguno. Puede faltar un campo: `saveSettings` guarda solo los que
 * el docente cambió. Quien los usa completa los que faltan con sus valores por defecto. `fromCache`: la foto viene de
 * la caché local; un null de la caché no dice que no haya ajustes en el servidor (al arrancar sin conexión, la caché
 * puede no tenerlos). Escucha también los cambios de metadatos: así llega la foto del servidor que solo confirma lo que
 * la caché ya mostró (el SDK no la avisa sin `includeMetadataChanges`).
 */
export function subscribeSettings(uid: string, cb: (settings: Partial<SettingsDoc> | null, fromCache: boolean) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'meta', 'settings'), asIs<Partial<SettingsDoc>>, cb, 'subscribeSettings', onError, { includeMetadataChanges: true });
}

/**
 * Guarda solo los campos de `patch`, con merge: los demás quedan como estén en el servidor, aunque este equipo todavía
 * no los haya leído.
 */
export async function saveSettings(uid: string, patch: Partial<SettingsDoc>): Promise<void> {
  const ref = userDoc(uid, 'meta', 'settings');
  await writtenLocally(setDoc(ref, patch, { merge: true }), ref, 'saveSettings');
}

// ---------------------------------------------------------------------------------------------------------------
// Sugerencias, planes y notas

/** Agrega las sugerencias en un lote, con ids automáticos, y devuelve los ids en el mismo orden. */
export async function addSuggestions(uid: string, suggestions: SuggestionDoc[]): Promise<string[]> {
  if (suggestions.length === 0) return [];
  const batch = writeBatch(getTizaDb());
  const refs = suggestions.map((suggestion) => {
    const ref = doc(userCollection(uid, 'suggestions'));
    batch.set(ref, suggestion);
    return ref;
  });
  await writtenLocally(batch.commit(), refs[0], 'addSuggestions');
  return refs.map((ref) => ref.id);
}

/** Cambia el estado de una sugerencia y, si se pasa, el error conceptual al que apunta. */
export async function setSuggestionStatus(
  uid: string,
  id: string,
  status: SuggestionDoc['status'],
  misconceptionId?: string | null,
): Promise<void> {
  const ref = userDoc(uid, 'suggestions', id);
  const fields = misconceptionId === undefined ? { status } : { status, misconceptionId };
  await writtenLocally(updateDoc(ref, fields), ref, 'setSuggestionStatus');
}

/** Las sugerencias del ticket, por pregunta y respuesta. */
export function subscribeSuggestions(uid: string, ticketId: string, cb: (suggestions: Entry<SuggestionDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'suggestions'), where('ticketId', '==', ticketId));
  const order = (a: Entry<SuggestionDoc>, b: Entry<SuggestionDoc>) =>
    a.doc.question - b.doc.question || (a.doc.answer < b.doc.answer ? -1 : a.doc.answer > b.doc.answer ? 1 : byId(a, b));
  return onSnapshot(q, (snap) => cb(entries(snap, asIs<SuggestionDoc>).sort(order)), reportTo('subscribeSuggestions', onError));
}

/** Escribe el plan del ticket en `plans/{plan.ticketId}`, reemplazando el anterior. */
export async function savePlan(uid: string, plan: PlanDoc): Promise<void> {
  const ref = userDoc(uid, 'plans', plan.ticketId);
  await writtenLocally(setDoc(ref, plan), ref, 'savePlan');
}

export function subscribePlan(uid: string, ticketId: string, cb: (plan: PlanDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'plans', ticketId), asIs<PlanDoc>, cb, 'subscribePlan', onError);
}

/** Escribe la nota (ya cifrada) en `notes/{ticketId}-{seat}`, reemplazando la anterior. */
export async function saveNote(uid: string, note: NoteDoc): Promise<void> {
  const ref = userDoc(uid, 'notes', slipId(note.ticketId, note.seat));
  await writtenLocally(setDoc(ref, noteToData(note)), ref, 'saveNote');
}

/** Las notas del ticket, por número de lista. Una nota sin bytes en `sealed` se omite. */
export function subscribeNotes(uid: string, ticketId: string, cb: (notes: Entry<NoteDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'notes'), where('ticketId', '==', ticketId));
  return onSnapshot(q, (snap) => cb(entries(snap, noteFromData).sort(bySeat)), reportTo('subscribeNotes', onError));
}

// ---------------------------------------------------------------------------------------------------------------
// Demo y retención

/** Cuánto espera incrementUsage a que termine su transacción (D7). */
export const USAGE_TIMEOUT_MS = 10_000;

/** La transacción de la cuenta de la demo no terminó en el plazo: para quien cuenta, una falla que no es de la red. */
export class UsageTimeoutError extends Error {
  constructor(ms: number) {
    super(`la cuenta de la demo no terminó en ${ms} ms`);
    this.name = 'UsageTimeoutError';
  }
}

/**
 * Cuenta una llamada de la demo en `day`, en una transacción, y devuelve las llamadas del día. Necesita conexión. Si
 * la transacción no termina en `timeoutMs`, rechaza con UsageTimeoutError y deja de esperarla; si termina después, la
 * llamada quedó contada sin salir, lo mismo que con una llamada que falla.
 */
export async function incrementUsage(uid: string, day: string, timeoutMs: number = USAGE_TIMEOUT_MS): Promise<number> {
  const ref = userDoc(uid, 'meta', 'usage');
  const counted = runTransaction(getTizaDb(), async (tx) => {
    const snap = await tx.get(ref);
    const next = nextUsage(snap.exists() ? (snap.data() as UsageDoc) : null, day);
    tx.set(ref, next);
    return next.calls;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UsageTimeoutError(timeoutMs)), timeoutMs);
  });
  try {
    return await Promise.race([counted, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fija (o con null, quita) la fecha desde la que se pueden borrar las imágenes de la tira, solo si son de la captura
 * `captureId`. Devuelve true si las cambió. Primero espera a que lleguen al servidor las escrituras pendientes del
 * documento (la captura recién guardada). Devuelve false, sin escribir, si las imágenes no existen o son de otra
 * captura, y también sin conexión o si esas escrituras no llegan a tiempo: en ese caso hay que volver a llamarla más
 * tarde (por ejemplo, la próxima vez que se calcula la retención), porque la fecha quedó sin fijar.
 */
export async function setImagesDeleteAfter(uid: string, slipId: string, captureId: string, when: number | null): Promise<boolean> {
  const ref = userDoc(uid, 'slipImages', slipId);
  if (!(await localWritesReachedServer(ref))) return false;
  try {
    return await runTransaction(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists() || snap.get('captureId') !== captureId) return false;
      tx.update(ref, { deleteAfter: when });
      return true;
    });
  } catch (error) {
    if (isUnavailable(error)) return false;
    throw error;
  }
}

/**
 * Lo que hizo scheduleImagesDeletion. `scheduled`: fijó la fecha. `already_scheduled`: ya tenía una (de este equipo o
 * de otro) y no la tocó. `missing`: las imágenes ya no están. `other_capture`: son de otra captura. `not_now`: sin
 * conexión, o el servidor no respondió a tiempo; no escribió nada y hay que volver a intentar más tarde.
 */
export type ScheduleResult = 'scheduled' | 'already_scheduled' | 'missing' | 'other_capture' | 'not_now';

/**
 * Fija la fecha desde la que se pueden borrar las imágenes de la tira en `when`, solo si son de la captura `captureId`
 * y todavía no tienen una: nunca corre una fecha que ya fijó otro equipo. Espera las escrituras pendientes del
 * documento y se porta sin conexión como setImagesDeleteAfter. La transacción baja el documento entero (hasta 1 MiB):
 * quien la llama recuerda lo ya resuelto para no volver a pedirlo.
 */
export async function scheduleImagesDeletion(uid: string, slipId: string, captureId: string, when: number): Promise<ScheduleResult> {
  const ref = userDoc(uid, 'slipImages', slipId);
  if (!(await localWritesReachedServer(ref))) return 'not_now';
  try {
    return await runTransaction<ScheduleResult>(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return 'missing';
      if (snap.get('captureId') !== captureId) return 'other_capture';
      if (typeof snap.get('deleteAfter') === 'number') return 'already_scheduled';
      tx.update(ref, { deleteAfter: when });
      return 'scheduled';
    });
  } catch (error) {
    if (isUnavailable(error)) return 'not_now';
    throw error;
  }
}

/**
 * Borra las imágenes cuya fecha de borrado ya llegó (`deleteAfter` ≤ `now`) y devuelve cuántas borró. Saltea las que
 * tienen escrituras pendientes en este equipo (una captura nueva que el servidor todavía no tiene), y cada borrado
 * vuelve a mirar la fecha en una transacción, por si una captura nueva reemplazó el documento. Sin conexión no borra.
 */
export async function deleteExpiredImages(uid: string, now: number): Promise<number> {
  if (isOffline()) return 0;
  const db = getTizaDb();
  const expired = await getDocs(query(userCollection(uid, 'slipImages'), where('deleteAfter', '<=', now)));
  let deleted = 0;
  for (const d of expired.docs) {
    if ((await cachedSnapshot(d.ref))?.metadata.hasPendingWrites) continue;
    try {
      const done = await runTransaction(db, async (tx) => {
        const snap = await tx.get(d.ref);
        const deleteAfter: unknown = snap.exists() ? snap.get('deleteAfter') : null;
        if (typeof deleteAfter !== 'number' || deleteAfter > now) return false;
        tx.delete(d.ref);
        return true;
      });
      if (done) deleted++;
    } catch (error) {
      console.error(`deleteExpiredImages: no se pudieron borrar las imágenes de ${d.id}`, error);
    }
  }
  return deleted;
}

import { Bytes, FieldPath, FirestoreError, collection, deleteField, doc, getDoc, getDocFromCache, getDocs } from 'firebase/firestore';
import { onSnapshot, query, runTransaction, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import type { CollectionReference, DocumentData, DocumentReference, QuerySnapshot } from 'firebase/firestore';
import type { AttemptLog, GroupKey, Misconception } from '@tiza/shared';
import { getTizaDb } from '../firebase';
import { claimDecision, parseReadingBatch, slipId } from './schema';
import type { ClassDoc, DeviceDoc, NoteDoc, PlanDoc, ReadingBatchDoc, SettingsDoc, SlipDoc } from './schema';
import type { SlipImagesDoc, SuggestionDoc, TicketDoc, UsageDoc } from './schema';

/*
 * El repositorio: todo acceso a Firestore pasa por acá, bajo `users/{uid}/` (las rutas, en schema.ts).
 *
 * - Bytes: el SDK acepta bytes solo como `Bytes`. Las funciones de abajo convierten Uint8Array ↔ Bytes al escribir y
 *   al leer; el resto de la app solo ve Uint8Array.
 * - Escrituras simples (set, update, lotes): la promesa se cumple cuando la escritura quedó en la caché local, sin
 *   esperar el acuse del servidor, que sin conexión no llega. Una falla posterior del servidor va a console.error, y
 *   Firestore deshace el cambio local; `subscribeSlips` expone `hasPendingWrites` para mostrar lo que falta subir.
 * - Transacciones (reclamos, errores conceptuales, uso de la demo, retención): necesitan conexión. `claimSlip`,
 *   `renewClaim` y `releaseClaim` la toleran; las demás lanzan.
 * - Consultas: filtran por un solo campo, sin orderBy (alcanzan los índices automáticos), y se ordenan acá.
 * - Cada subscribe* devuelve la función para cancelar. Sus errores van a console.error y a `onError`, si se pasa.
 */

/** Errores conceptuales por ticket, como mucho (el mismo tope que valida parseTicketContent). */
export const MAX_MISCONCEPTIONS = 8;
/**
 * Bytes de imagen por documento de `slipImages`, como mucho. Firestore admite documentos de hasta 1 MiB; el resto
 * queda para los nombres de los campos y los metadatos.
 */
export const SLIP_IMAGES_MAX_BYTES = 1_000_000;

/** Un documento leído, con su id. */
export interface Entry<T> {
  id: string;
  doc: T;
}

/** Una tira, con `hasPendingWrites`: tiene cambios locales que todavía no llegaron al servidor. */
export interface SlipEntry extends Entry<SlipDoc> {
  hasPendingWrites: boolean;
}

/** Lo que trae una captura; `putCapture` agrega el reclamo vacío y el registro de intentos de esta captura. */
export type CaptureSlip = Omit<SlipDoc, 'claim' | 'attempts'>;
/** Las imágenes de una captura; el ticket, el alumno y la captura salen de la tira. */
export type CaptureImages = Pick<SlipImagesDoc, 'boxesView' | 'boxesViewReversed' | 'boxes'>;

export type ClaimResult = 'claimed' | 'taken' | 'stale' | 'offline';

type OnError = (error: FirestoreError) => void;

// ---------------------------------------------------------------------------------------------------------------
// Funciones puras: conversiones y reglas de los documentos

export function toBytes(data: Uint8Array): Bytes {
  return Bytes.fromUint8Array(data);
}

/** Los bytes de un campo leído, o null si el campo no es `Bytes`. */
export function fromBytes(value: unknown): Uint8Array | null {
  return value instanceof Bytes ? value.toUint8Array() : null;
}

export function classToData(c: ClassDoc): DocumentData {
  return { ...c, roster: c.roster ? toBytes(c.roster) : null };
}

export function classFromData(data: DocumentData): ClassDoc {
  return { ...(data as ClassDoc), roster: fromBytes(data.roster) };
}

export function slipImagesToData(images: SlipImagesDoc): DocumentData {
  return {
    ...images,
    boxesView: toBytes(images.boxesView),
    boxesViewReversed: toBytes(images.boxesViewReversed),
    boxes: images.boxes.map(toBytes),
  };
}

/** Las imágenes de una tira, o null si alguno de sus campos de bytes no lo es. */
export function slipImagesFromData(data: DocumentData): SlipImagesDoc | null {
  const boxesView = fromBytes(data.boxesView);
  const boxesViewReversed = fromBytes(data.boxesViewReversed);
  const boxes = Array.isArray(data.boxes) ? data.boxes.map(fromBytes) : null;
  if (!boxesView || !boxesViewReversed || !boxes || boxes.some((box) => box === null)) return null;
  return {
    ...(data as SlipImagesDoc),
    boxesView,
    boxesViewReversed,
    boxes: boxes as Uint8Array[],
    deleteAfter: typeof data.deleteAfter === 'number' ? data.deleteAfter : null,
  };
}

export function noteToData(note: NoteDoc): DocumentData {
  return { ...note, sealed: toBytes(note.sealed) };
}

/** Una nota, o null si `sealed` no es `Bytes`. */
export function noteFromData(data: DocumentData): NoteDoc | null {
  const sealed = fromBytes(data.sealed);
  return sealed ? { ...(data as NoteDoc), sealed } : null;
}

export function slipImagesByteSize(images: CaptureImages): number {
  return images.boxesView.byteLength + images.boxesViewReversed.byteLength + images.boxes.reduce((sum, box) => sum + box.byteLength, 0);
}

/**
 * Los dos documentos de una captura: la tira sin reclamo y con un registro de intentos vacío de esta captura, y sus
 * imágenes sin fecha de borrado. Lanza si no hay una imagen por casillero o si las imágenes no entran en un documento.
 */
export function captureDocs(slip: CaptureSlip, images: CaptureImages): { id: string; slip: SlipDoc; images: SlipImagesDoc } {
  if (images.boxes.length !== slip.boxCount) {
    throw new Error(`La captura trae ${images.boxes.length} imágenes de casilleros y la tira tiene ${slip.boxCount} casilleros`);
  }
  const size = slipImagesByteSize(images);
  if (size > SLIP_IMAGES_MAX_BYTES) {
    throw new Error(`Las imágenes de la tira pesan ${size} bytes; el tope por documento es ${SLIP_IMAGES_MAX_BYTES} bytes`);
  }
  return {
    id: slipId(slip.ticketId, slip.seat),
    slip: { ...slip, claim: null, attempts: { captureId: slip.captureId, log: {}, exhaustedBoxes: [] } },
    images: { ticketId: slip.ticketId, seat: slip.seat, captureId: slip.captureId, ...images, deleteAfter: null },
  };
}

/**
 * Agrega un error conceptual al final con el id `m<k>`, el menor k ≥ 1 que no esté usado. Lanza si el ticket ya tiene
 * el tope. Devuelve una lista nueva.
 */
export function withNewMisconception(
  misconceptions: readonly Misconception[],
  m: Omit<Misconception, 'id'>,
): { id: string; misconceptions: Misconception[] } {
  if (misconceptions.length >= MAX_MISCONCEPTIONS) {
    throw new Error(`Un ticket tiene como máximo ${MAX_MISCONCEPTIONS} errores conceptuales`);
  }
  const used = new Set(misconceptions.map((e) => e.id));
  let k = 1;
  while (used.has(`m${k}`)) k++;
  const id = `m${k}`;
  return { id, misconceptions: [...misconceptions, { ...m, id }] };
}

/** El uso de la demo después de una llamada más en `day`: suma si es el mismo día; si no, empieza en 1. */
export function nextUsage(stored: UsageDoc | null, day: string): UsageDoc {
  const sameDay = stored !== null && stored.day === day && Number.isInteger(stored.calls) && stored.calls >= 0;
  return { day, calls: sameDay ? stored.calls + 1 : 1 };
}

// ---------------------------------------------------------------------------------------------------------------
// Ayudantes de Firestore

function userDoc(uid: string, ...path: string[]): DocumentReference {
  return doc(getTizaDb(), 'users', uid, ...path);
}

function userCollection(uid: string, name: string): CollectionReference {
  return collection(getTizaDb(), 'users', uid, name);
}

/**
 * Espera a que `write` quede en la caché local, no el acuse del servidor. Firestore ejecuta sus operaciones locales en
 * orden, así que una lectura de la caché pedida después de la escritura termina cuando la escritura ya se aplicó (o
 * ya falló). Si falló en el equipo, lanza ese error; si falla después en el servidor, lo informa en la consola.
 */
async function writtenLocally(write: Promise<void>, probe: DocumentReference, what: string): Promise<void> {
  const outcome: { failed: boolean; error: unknown } = { failed: false, error: undefined };
  write.catch((error: unknown) => {
    outcome.failed = true;
    outcome.error = error;
    console.error(`${what}: no se pudo guardar`, error);
  });
  await getDocFromCache(probe).catch(() => undefined);
  if (outcome.failed) throw outcome.error;
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isUnavailable(error: unknown): boolean {
  return error instanceof FirestoreError && error.code === 'unavailable';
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

function subscribeDoc<T>(ref: DocumentReference, read: (data: DocumentData) => T | null, cb: (value: T | null) => void, what: string, onError?: OnError): () => void {
  return onSnapshot(ref, (snap) => cb(snap.exists() ? read(snap.data()) : null), reportTo(what, onError));
}

// ---------------------------------------------------------------------------------------------------------------
// Cursos

/** Crea el curso con un id automático y lo devuelve. */
export async function createClass(uid: string, c: ClassDoc): Promise<string> {
  const ref = doc(userCollection(uid, 'classes'));
  await writtenLocally(setDoc(ref, classToData(c)), ref, 'createClass');
  return ref.id;
}

/** Los cursos, el más nuevo primero. */
export function subscribeClasses(uid: string, cb: (classes: Entry<ClassDoc>[]) => void, onError?: OnError): () => void {
  return onSnapshot(userCollection(uid, 'classes'), (snap) => cb(entries(snap, classFromData).sort(newestFirst)), reportTo('subscribeClasses', onError));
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
 * el ticket ya tiene MAX_MISCONCEPTIONS, lanza y no escribe nada. Necesita conexión.
 */
export async function addMisconception(uid: string, ticketId: string, m: Omit<Misconception, 'id'>): Promise<string> {
  const ref = userDoc(uid, 'tickets', ticketId);
  return runTransaction(getTizaDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`No existe el ticket ${ticketId}`);
    const current: unknown = snap.get('misconceptions');
    const { id, misconceptions } = withNewMisconception(Array.isArray(current) ? current : [], m);
    tx.update(ref, { misconceptions });
    return id;
  });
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
 * Los lotes de lecturas del ticket, de todas las capturas, ordenados por su lectura más temprana. `dropped` cuenta
 * las lecturas descartadas por parseReadingBatch; un lote mal formado entero cuenta como una.
 */
export function subscribeReadings(uid: string, ticketId: string, cb: (batches: ReadingBatchDoc[], dropped: number) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'readings'), where('ticketId', '==', ticketId));
  return onSnapshot(
    q,
    (snap) => {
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
      cb(kept.map((k) => k.batch), dropped);
    },
    reportTo('subscribeReadings', onError),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Cola de lectura

/** Toma o extiende el reclamo en una transacción, con las reglas de claimDecision. */
async function lease(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<ClaimResult> {
  if (isOffline()) return 'offline';
  const ref = userDoc(uid, 'slips', slipId);
  try {
    return await runTransaction<ClaimResult>(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return 'stale';
      const decision = claimDecision(snap.data() as SlipDoc, captureId, deviceId, now);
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
 * Reclama la tira por `leaseMs` para no duplicar trabajo con otro equipo. `stale` si la captura ya no es la vigente
 * (o la tira no existe); `taken` si otro equipo la tiene; `offline` sin conexión o si la transacción falla por
 * `unavailable`: el motor lee igual, porque el resultado correcto no depende del reclamo (spec §6.4).
 */
export function claimSlip(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<ClaimResult> {
  return lease(uid, slipId, captureId, deviceId, now, leaseMs);
}

/** Extiende el reclamo propio hasta `now + leaseMs`. Mismas reglas y resultados que claimSlip. */
export function renewClaim(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<ClaimResult> {
  return lease(uid, slipId, captureId, deviceId, now, leaseMs);
}

/** Suelta el reclamo solo si es de este equipo. Sin conexión no hace nada: el plazo vence solo. */
export async function releaseClaim(uid: string, slipId: string, deviceId: string): Promise<void> {
  if (isOffline()) return;
  const ref = userDoc(uid, 'slips', slipId);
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
 */
export async function saveAttempts(uid: string, slipId: string, captureId: string, log: AttemptLog, exhaustedBoxes: number[]): Promise<void> {
  const ref = userDoc(uid, 'slips', slipId);
  await writtenLocally(updateDoc(ref, { attempts: { captureId, log, exhaustedBoxes } }), ref, 'saveAttempts');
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

/** Los ajustes; null si el docente todavía no guardó ninguno. */
export function subscribeSettings(uid: string, cb: (settings: SettingsDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'meta', 'settings'), asIs<SettingsDoc>, cb, 'subscribeSettings', onError);
}

export async function saveSettings(uid: string, settings: SettingsDoc): Promise<void> {
  const ref = userDoc(uid, 'meta', 'settings');
  await writtenLocally(setDoc(ref, settings), ref, 'saveSettings');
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

/** Cuenta una llamada de la demo en `day`, en una transacción, y devuelve las llamadas del día. Necesita conexión. */
export async function incrementUsage(uid: string, day: string): Promise<number> {
  const ref = userDoc(uid, 'meta', 'usage');
  return runTransaction(getTizaDb(), async (tx) => {
    const snap = await tx.get(ref);
    const next = nextUsage(snap.exists() ? (snap.data() as UsageDoc) : null, day);
    tx.set(ref, next);
    return next.calls;
  });
}

/**
 * Fija (o con null, quita) la fecha desde la que se pueden borrar las imágenes de la tira, solo si son de la captura
 * `captureId`. Devuelve si las cambió. Necesita conexión.
 */
export async function setImagesDeleteAfter(uid: string, slipId: string, captureId: string, when: number | null): Promise<boolean> {
  const ref = userDoc(uid, 'slipImages', slipId);
  return runTransaction(getTizaDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || snap.get('captureId') !== captureId) return false;
    tx.update(ref, { deleteAfter: when });
    return true;
  });
}

/**
 * Borra las imágenes cuya fecha de borrado ya llegó (`deleteAfter` ≤ `now`) y devuelve cuántas borró. Cada borrado
 * vuelve a mirar la fecha en una transacción, por si una captura nueva reemplazó el documento. Sin conexión no borra.
 */
export async function deleteExpiredImages(uid: string, now: number): Promise<number> {
  if (isOffline()) return 0;
  const db = getTizaDb();
  const expired = await getDocs(query(userCollection(uid, 'slipImages'), where('deleteAfter', '<=', now)));
  let deleted = 0;
  for (const d of expired.docs) {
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

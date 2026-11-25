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
 * The repository: all access to Firestore goes through here, under `users/{uid}/` (the paths, in schema.ts). The pure
 * functions over the documents are in codec.ts and the way of writing, in writes.ts. This module re-exports what is
 * public from both: the rest of the app imports everything from `data/repo`.
 *
 * - Bytes: the SDK accepts bytes only as `Bytes`. codec.ts converts Uint8Array ↔ Bytes when writing and reading; the
 *   rest of the app only sees Uint8Array.
 * - Simple writes (set, update, batches): the promise is fulfilled when the write is in the local cache, without
 *   waiting for the server's acknowledgement, which does not arrive offline. A failure on the device is thrown. A later
 *   failure from the server (permissions, App Check, an update on a document that does not exist) goes to
 *   `subscribeWriteErrors`, or to console.error if nobody is listening, and Firestore rolls back the local change.
 *   `subscribeSlips` exposes `hasPendingWrites` to show what is left to upload.
 * - Transactions (claims, misconceptions, demo usage, retention): they read the server, not the cache, so they do not
 *   see what this device wrote and the server has not yet confirmed (a capture just made, a ticket just saved). Rule:
 *   before a transaction, look at the local cache. If the cache already shows the requested capture, with pending
 *   writes, and the server shows another one or none (the cache is ahead), `claimSlip` waits for the slip's writes to
 *   arrive (docWritesReachedServer) for at most `ownCaptureWaitMs` and retries the transaction once. If they do not
 *   arrive, or in `renewClaim`, which does not wait, the claims return `offline`, and also if the cache shows the
 *   capture without pending writes and the server another one: never a false `stale`. Other pending writes of the slip
 *   (an unconfirmed saveAttempts) do not prevent claiming or renewing. Without a claim, two devices may read the same
 *   capture (offline, or a Nano-only slip): `saveAttempts` writes the log per key, so it does not overwrite the keys
 *   the other one noted. If the document that their transaction reads has pending writes, `addMisconception`,
 *   `setImagesDeleteAfter` and `scheduleImagesDeletion` wait for all the device's pending writes to arrive
 *   (localWritesReachedServer, with waitForPendingWrites); `releaseClaim` waits only for those of its slip
 *   (docWritesReachedServer, with a listener on the document). Both waits have a cap, and offline they fail at once
 *   with the result that each function documents. `deleteExpiredImages` skips images with pending writes.
 *   `incrementUsage` does not need it: `meta/usage` is only written by transaction; its transaction has a deadline
 *   (USAGE_TIMEOUT_MS), because one that does not finish would stall the demo.
 * - Queries: they filter by a single field, without orderBy (the automatic indexes are enough), and are sorted here.
 *   The one-time reads (get*) bring what is on the server or, offline, what is in the cache, and fail if it is not
 *   there.
 * - Each subscribe* returns the function to cancel. Their errors go to console.error and to `onError`, if passed.
 */

export { MAX_MISCONCEPTIONS, SLIP_IMAGES_MAX_BYTES, captureDocs, classFromData, classToData, fromBytes, localDay, nextUsage } from './codec';
export { noteFromData, noteToData, slipImagesByteSize, slipImagesFromData, slipImagesToData, toBytes, withNewMisconception } from './codec';
export type { CaptureImages, CaptureSlip } from './codec';
export { NeedsConnectionError, PENDING_WRITES_TIMEOUT_MS, subscribeWriteErrors } from './writes';
export type { WriteError } from './writes';

/** A document read, with its id. */
export interface Entry<T> {
  id: string;
  doc: T;
}

/** A slip, with `hasPendingWrites`: it has local changes that have not reached the server yet. */
export interface SlipEntry extends Entry<SlipDoc> {
  hasPendingWrites: boolean;
}

export type ClaimResult = 'claimed' | 'taken' | 'stale' | 'offline';

type OnError = (error: FirestoreError) => void;

// ---------------------------------------------------------------------------------------------------------------
// Firestore helpers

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
 * A document, or null if it does not exist; `fromCache` says whether the snapshot comes from the local cache and not
 * from the server. Without `includeMetadataChanges` in `options`, the SDK does not report a snapshot that only
 * changes `fromCache`.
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
// Classes

/**
 * An automatic id for a new class, generated on this device (works offline). It exists before the class because the
 * roster envelope is bound to the id.
 */
export function newClassId(uid: string): string {
  return doc(userCollection(uid, 'classes')).id;
}

/** Creates the class with the given id (from newClassId) or, without one, an automatic id, and returns the id. */
export async function createClass(uid: string, c: ClassDoc, id?: string): Promise<string> {
  const ref = id ? userDoc(uid, 'classes', id) : doc(userCollection(uid, 'classes'));
  await writtenLocally(setDoc(ref, classToData(c)), ref, 'createClass');
  return ref.id;
}

/** The classes, newest first. */
export function subscribeClasses(uid: string, cb: (classes: Entry<ClassDoc>[]) => void, onError?: OnError): () => void {
  return onSnapshot(userCollection(uid, 'classes'), (snap) => cb(entries(snap, classFromData).sort(newestFirst)), reportTo('subscribeClasses', onError));
}

/** The class, once; null if it does not exist. */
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

/** Writes the whole ticket under the QR's 8-character id. */
export async function saveTicket(uid: string, ticketId: string, ticket: TicketDoc): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  await writtenLocally(setDoc(ref, ticket), ref, 'saveTicket');
}

/** The class's tickets, newest first. */
export function subscribeTickets(uid: string, classId: string, cb: (tickets: Entry<TicketDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'tickets'), where('classId', '==', classId));
  return onSnapshot(q, (snap) => cb(entries(snap, asIs<TicketDoc>).sort(newestFirst)), reportTo('subscribeTickets', onError));
}

export function subscribeTicket(uid: string, ticketId: string, cb: (ticket: TicketDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'tickets', ticketId), asIs<TicketDoc>, cb, 'subscribeTicket', onError);
}

/** The ticket, once; null if it does not exist. */
export async function getTicket(uid: string, ticketId: string): Promise<TicketDoc | null> {
  const snap = await getDoc(userDoc(uid, 'tickets', ticketId));
  return snap.exists() ? (snap.data() as TicketDoc) : null;
}

export async function approveTicket(uid: string, ticketId: string, now: number = Date.now()): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  await writtenLocally(updateDoc(ref, { status: 'approved', approvedAt: now }), ref, 'approveTicket');
}

/** Moves the student to another group; with null, undoes the move. */
export async function setGroupOverride(uid: string, ticketId: string, seat: number, group: GroupKey | null): Promise<void> {
  const ref = userDoc(uid, 'tickets', ticketId);
  const field = new FieldPath('groupOverrides', String(seat));
  await writtenLocally(updateDoc(ref, field, group ?? deleteField()), ref, 'setGroupOverride');
}

/**
 * Adds a misconception to the ticket, in a transaction, and returns its id (`m<k>`, see withNewMisconception). If
 * the ticket already has MAX_MISCONCEPTIONS, it throws and writes nothing. It first waits for the ticket's pending
 * writes to reach the server (a saveTicket just made). Offline, or if those writes do not arrive in time, it throws
 * NeedsConnectionError without writing anything.
 */
export async function addMisconception(uid: string, ticketId: string, m: Omit<Misconception, 'id'>): Promise<string> {
  const ref = userDoc(uid, 'tickets', ticketId);
  if (!(await localWritesReachedServer(ref))) throw new NeedsConnectionError('addMisconception');
  try {
    return await runTransaction(getTizaDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error(`Ticket ${ticketId} does not exist`);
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
// Slips

/**
 * Saves a capture in a single batch: the whole slip (without a claim, with this capture's empty attempt log) and its
 * images (without a deletion date), under `slipId(ticketId, seat)`. It replaces the previous capture; the old readings
 * stay in `readings/` and `currentReadings` discards them. It works offline: it is fulfilled when the batch is in the
 * local cache.
 */
export async function putCapture(uid: string, slip: CaptureSlip, images: CaptureImages): Promise<void> {
  const docs = captureDocs(slip, images);
  const slipRef = userDoc(uid, 'slips', docs.id);
  const batch = writeBatch(getTizaDb());
  batch.set(slipRef, docs.slip);
  batch.set(userDoc(uid, 'slipImages', docs.id), slipImagesToData(docs.images));
  await writtenLocally(batch.commit(), slipRef, 'putCapture');
}

/** The ticket's slips, by seat number. It also reports the `hasPendingWrites` changes. */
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

/** The ticket's slips, once, by seat number. */
export async function getSlips(uid: string, ticketId: string): Promise<Entry<SlipDoc>[]> {
  const snap = await getDocs(query(userCollection(uid, 'slips'), where('ticketId', '==', ticketId)));
  return entries(snap, asIs<SlipDoc>).sort(bySeat);
}

/** All of the user's slips, once, by id: only the metadata (the images go in another document). */
export async function getAllSlips(uid: string): Promise<Entry<SlipDoc>[]> {
  return entries(await getDocs(userCollection(uid, 'slips')), asIs<SlipDoc>).sort(byId);
}

/** The slip's images, from the server or, offline, from the cache; null if they do not exist or are broken. */
export async function getSlipImages(uid: string, slipId: string): Promise<SlipImagesDoc | null> {
  const snap = await getDoc(userDoc(uid, 'slipImages', slipId));
  return snap.exists() ? slipImagesFromData(snap.data()) : null;
}

export function subscribeSlipImages(uid: string, slipId: string, cb: (images: SlipImagesDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'slipImages', slipId), slipImagesFromData, cb, 'subscribeSlipImages', onError);
}

// ---------------------------------------------------------------------------------------------------------------
// Readings

/** Appends a batch of readings with an automatic id; never overwrites another. Throws if it fails parseReadingBatch. */
export async function appendReadings(uid: string, batch: ReadingBatchDoc): Promise<void> {
  const parsed = parseReadingBatch(batch);
  if (!parsed || parsed.dropped > 0) throw new Error('appendReadings: the batch does not meet the readings contract');
  const ref = doc(userCollection(uid, 'readings'));
  await writtenLocally(setDoc(ref, parsed.batch), ref, 'appendReadings');
}

function firstAt(batch: ReadingBatchDoc): number {
  return batch.readings.reduce((min, r) => Math.min(min, r.at), Number.POSITIVE_INFINITY);
}

/**
 * The batches of the query, sorted by their earliest reading. `dropped` counts the readings discarded by
 * parseReadingBatch; a wholly malformed batch counts as one.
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

/** The ticket's reading batches, from all captures, as readingBatches builds them. */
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

/** The ticket's reading batches, once, in the same order as subscribeReadings. */
export async function getReadings(uid: string, ticketId: string): Promise<ReadingBatchDoc[]> {
  return readingBatches(await getDocs(ticketReadings(uid, ticketId))).batches;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading queue

/** What a claim transaction left. `behind`: the cache is ahead (see leaseOnce); it never leaves lease. */
type LeaseStep = ClaimResult | 'behind';

/**
 * A claim transaction, with the rules of claimDecision. The transaction reads the server, which does not have what this
 * device wrote without confirmation (the capture just saved with putCapture), so it looks at the cache first. If the
 * cache already shows the capture `captureId` and the server shows another one or none, there is no false `stale`:
 * with pending writes in the cache, this device's capture has not arrived yet (`behind`, the cache is ahead); without
 * them, `offline`. Other pending writes of the slip (an unconfirmed saveAttempts) do not change the capture, so they
 * do not prevent claiming or renewing.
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
 * Takes or extends the claim (leaseOnce). With the cache ahead (a capture from this device that the server does not
 * have yet) and `ownCaptureWaitMs` > 0, it waits for the slip's writes to arrive (docWritesReachedServer) for up to
 * `ownCaptureWaitMs` from when it started, and runs the transaction once more: that way a claim requested right after
 * capturing is taken as soon as the batch arrives, instead of giving `offline` and letting another device read the
 * same capture (D2). If they do not arrive, or the server still lacks the capture, `offline`. The transaction cannot
 * wait inside: the wait goes outside.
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
 * Claims the slip for `leaseMs` so as not to duplicate work with another device. `stale` if the capture is no longer
 * the current one (or the slip does not exist); `taken` if another device has it; `offline` without a connection, if
 * the transaction fails with `unavailable` or if the server does not yet have what this device's cache shows of the
 * slip, also after waiting for its capture for at most `ownCaptureWaitMs` (see lease). With `offline` and a connection,
 * the engine reads without a claim only a slip whose plan is all Nano; one with cloud calls is claimed again later (D2).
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
 * Extends one's own claim to `now + leaseMs`. Same rules and results as claimSlip, but without waiting: with the cache
 * ahead, `offline` at once.
 */
export function renewClaim(uid: string, slipId: string, captureId: string, deviceId: string, now: number, leaseMs: number): Promise<ClaimResult> {
  return lease(uid, slipId, captureId, deviceId, now, leaseMs, 0);
}

/**
 * Releases the claim only if it is this device's. The transaction reads the server, so it first waits for the
 * saveAttempts that the engine just wrote on the same slip to arrive, and only the writes of that slip
 * (docWritesReachedServer): if that saveAttempts arrived after the read, the commit failed with
 * failed-precondition, a 400 in the console for each slip read, and the SDK retried it (task 18, F4). Offline,
 * or if those writes do not arrive in time, it does nothing: the lease expires on its own. The engine does not wait
 * for it (it runs it in the background).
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
 * Saves the capture's attempt log and the exhausted boxes that the engine computed. Whoever reads it discards a log
 * from another capture. It works offline.
 *
 * Two devices may read the same capture (offline, or a Nano-only slip without a claim), and each one saves the log it
 * saw at the start plus its own (D3). If the slip's cache has this capture's log, or none, it writes per key:
 * `attempts.captureId`, the whole `attempts.exhaustedBoxes` (the last one to save wins) and `attempts.log.<key>` only
 * for the keys in `touched`, the ones this reading noted; that way it does not overwrite the ones the other noted. The
 * keys carry `:` and `#`, so they go as FieldPath, never as dotted paths. With another capture's log, or without the
 * slip in the cache, it replaces the whole field: an old log is not mixed with the new one.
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
 * Saves in the slip the mark of a "Read now in the cloud" (reading/rearm.ts); it replaces the previous one. It works
 * offline. A new capture (putCapture) deletes it along with the rest of the slip.
 */
export async function rearmCloudReads(uid: string, slipId: string, rearm: CloudRearm): Promise<void> {
  const ref = userDoc(uid, 'slips', slipId);
  await writtenLocally(updateDoc(ref, { cloudRearm: rearm }), ref, 'rearmCloudReads');
}

// ---------------------------------------------------------------------------------------------------------------
// Devices and settings

export async function upsertDevice(uid: string, deviceId: string, device: DeviceDoc): Promise<void> {
  const ref = userDoc(uid, 'devices', deviceId);
  await writtenLocally(setDoc(ref, device), ref, 'upsertDevice');
}

/** The teacher's devices, the most recently active first. */
export function subscribeDevices(uid: string, cb: (devices: Entry<DeviceDoc>[]) => void, onError?: OnError): () => void {
  return onSnapshot(
    userCollection(uid, 'devices'),
    (snap) => cb(entries(snap, asIs<DeviceDoc>).sort((a, b) => b.doc.lastActiveAt - a.doc.lastActiveAt || byId(a, b))),
    reportTo('subscribeDevices', onError),
  );
}

/**
 * The settings; null if the teacher has not saved any yet. A field may be missing: `saveSettings` saves only the ones
 * the teacher changed. Whoever uses them fills in the missing ones with their default values. `fromCache`: the snapshot
 * comes from the local cache; a null from the cache does not say there are no settings on the server (when starting
 * offline, the cache may not have them). It also listens to metadata changes: that way the server snapshot that only
 * confirms what the cache already showed arrives (the SDK does not report it without `includeMetadataChanges`).
 */
export function subscribeSettings(uid: string, cb: (settings: Partial<SettingsDoc> | null, fromCache: boolean) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'meta', 'settings'), asIs<Partial<SettingsDoc>>, cb, 'subscribeSettings', onError, { includeMetadataChanges: true });
}

/**
 * Saves only the fields of `patch`, with merge: the others stay as they are on the server, even if this device has not
 * read them yet.
 */
export async function saveSettings(uid: string, patch: Partial<SettingsDoc>): Promise<void> {
  const ref = userDoc(uid, 'meta', 'settings');
  await writtenLocally(setDoc(ref, patch, { merge: true }), ref, 'saveSettings');
}

// ---------------------------------------------------------------------------------------------------------------
// Suggestions, plans and notes

/** Adds the suggestions in a batch, with automatic ids, and returns the ids in the same order. */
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

/** Changes a suggestion's status and, if passed, the misconception it points to. */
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

/** The ticket's suggestions, by question and answer. */
export function subscribeSuggestions(uid: string, ticketId: string, cb: (suggestions: Entry<SuggestionDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'suggestions'), where('ticketId', '==', ticketId));
  const order = (a: Entry<SuggestionDoc>, b: Entry<SuggestionDoc>) =>
    a.doc.question - b.doc.question || (a.doc.answer < b.doc.answer ? -1 : a.doc.answer > b.doc.answer ? 1 : byId(a, b));
  return onSnapshot(q, (snap) => cb(entries(snap, asIs<SuggestionDoc>).sort(order)), reportTo('subscribeSuggestions', onError));
}

/** Writes the ticket's plan in `plans/{plan.ticketId}`, replacing the previous one. */
export async function savePlan(uid: string, plan: PlanDoc): Promise<void> {
  const ref = userDoc(uid, 'plans', plan.ticketId);
  await writtenLocally(setDoc(ref, plan), ref, 'savePlan');
}

export function subscribePlan(uid: string, ticketId: string, cb: (plan: PlanDoc | null) => void, onError?: OnError): () => void {
  return subscribeDoc(userDoc(uid, 'plans', ticketId), asIs<PlanDoc>, cb, 'subscribePlan', onError);
}

/** Writes the (already encrypted) note in `notes/{ticketId}-{seat}`, replacing the previous one. */
export async function saveNote(uid: string, note: NoteDoc): Promise<void> {
  const ref = userDoc(uid, 'notes', slipId(note.ticketId, note.seat));
  await writtenLocally(setDoc(ref, noteToData(note)), ref, 'saveNote');
}

/** The ticket's notes, by seat number. A note without bytes in `sealed` is omitted. */
export function subscribeNotes(uid: string, ticketId: string, cb: (notes: Entry<NoteDoc>[]) => void, onError?: OnError): () => void {
  const q = query(userCollection(uid, 'notes'), where('ticketId', '==', ticketId));
  return onSnapshot(q, (snap) => cb(entries(snap, noteFromData).sort(bySeat)), reportTo('subscribeNotes', onError));
}

// ---------------------------------------------------------------------------------------------------------------
// Demo and retention

/** How long incrementUsage waits for its transaction to finish (D7). */
export const USAGE_TIMEOUT_MS = 10_000;

/** The demo count's transaction did not finish in time: for whoever counts, a failure that is not the network's. */
export class UsageTimeoutError extends Error {
  constructor(ms: number) {
    super(`the demo count did not finish in ${ms} ms`);
    this.name = 'UsageTimeoutError';
  }
}

/**
 * Counts a demo call on `day`, in a transaction, and returns the day's calls. It needs a connection. If the
 * transaction does not finish in `timeoutMs`, it rejects with UsageTimeoutError and stops waiting for it; if it finishes
 * later, the call was counted without going out, the same as with a call that fails.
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
 * Sets (or with null, removes) the date from which the slip's images can be deleted, only if they are from capture
 * `captureId`. Returns true if it changed them. It first waits for the document's pending writes to reach the server
 * (the capture just saved). It returns false, without writing, if the images do not exist or are from another
 * capture, and also offline or if those writes do not arrive in time: in that case it must be called again later
 * (for example, the next time retention is computed), because the date was left unset.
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
 * What scheduleImagesDeletion did. `scheduled`: it set the date. `already_scheduled`: it already had one (from this
 * device or another) and it did not touch it. `missing`: the images are no longer there. `other_capture`: they are
 * from another capture. `not_now`: offline, or the server did not respond in time; it wrote nothing and it must be
 * tried again later.
 */
export type ScheduleResult = 'scheduled' | 'already_scheduled' | 'missing' | 'other_capture' | 'not_now';

/**
 * Sets in `when` the date from which the slip's images can be deleted, only if they are from capture `captureId` and
 * do not have one yet: it never moves a date that another device already set. It waits for the document's pending
 * writes and behaves offline like setImagesDeleteAfter. The transaction downloads the whole document (up to 1 MiB):
 * whoever calls it remembers what is already resolved so as not to request it again.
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
 * Deletes the images whose deletion date has arrived (`deleteAfter` ≤ `now`) and returns how many it deleted. It skips
 * those with pending writes on this device (a new capture that the server does not have yet), and each deletion looks
 * at the date again in a transaction, in case a new capture replaced the document. Offline it deletes nothing.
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
      console.error(`deleteExpiredImages: could not delete the images of ${d.id}`, error);
    }
  }
  return deleted;
}

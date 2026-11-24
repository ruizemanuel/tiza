/// <reference types="node" />
// web/test/swiftVectors.test.ts
//
// Builds shared/vectors/web.json (the pure rules of the web app that the Swift port copies) and shared/vectors/demo.json
// (the demo class and ticket) from the TypeScript code, and checks that the files on disk match. The cases are those of
// the web tests of each function. With UPDATE_VECTORS=1 the test writes the files instead: run `npm run vectors:update`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { ON_DEVICE_MODEL, TEACHER_MODEL } from '@tiza/shared';
import type { AnswerType, AttemptLog, BoxState, Diagnosis, Misconception, Reading, RoleAttempts, TicketContent } from '@tiza/shared';
import { forbiddenMatcher } from '../src/ai/runTask';
import { classMessageInput, noteTemplateInput, settledGroups, type SettledKey } from '../src/app/act/actInputs';
import { fillTemplate } from '../src/app/act/fillTemplate';
import { noteFacts, type TicketDiagnosis } from '../src/app/act/noteFacts';
import { transparencyCounts } from '../src/app/results/transparency';
import { checkOther, reviewQueue, teacherReading, type ReviewSlip } from '../src/app/review/reviewQueue';
import { probeDelay } from '../src/data/connectivity';
import { CONFIG_DEFAULTS, configValues, parseConfig, type TizaConfig } from '../src/data/remoteConfig';
import { resolvedForRetention } from '../src/data/retention';
import { claimDecision, currentReadings, parseReadingBatch } from '../src/data/schema';
import type { CloudRearm, ReadingBatchDoc, SlipDoc, SlipImagesDoc } from '../src/data/schema';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../src/demo/demoTicket';
import { displayStatus, readingOpen, slipSources } from '../src/reading/boxStates';
import { applyCloudRearm, cloudRearmFor, cloudWorkLeft } from '../src/reading/rearm';

// remoteConfig.ts and retention.ts import the Firebase module; only their pure functions run here.
vi.mock('../src/firebase', () => ({}));

// ---------------------------------------------------------------------------------------------------------------
// Vector files. The same helpers as in shared/test/swiftVectors.test.ts, but for the path of the vectors and `json`.

/** Orders Map keys: numbers by value, strings by UTF-16 code units. */
function compareKeys(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  throw new Error(`a Map key must be a number or a string, all of one kind: ${String(a)}, ${String(b)}`);
}

/**
 * A JSON copy of `value`: an object key whose value is undefined is left out, and a Map becomes its [key, value] pairs
 * in key order. Anything else JSON cannot carry exactly (NaN, Infinity, undefined in an array, bytes, a class) throws.
 */
function plain(value: unknown, path = '$'): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path}: ${value} is not a JSON number`);
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown, i) => {
      if (item === undefined) throw new Error(`${path}[${i}]: undefined in an array`);
      return plain(item, `${path}[${i}]`);
    });
  }
  if (value instanceof Map) {
    return [...value].sort(([a], [b]) => compareKeys(a, b)).map(([k, v]) => [plain(k, `${path} key`), plain(v, `${path}[${String(k)}]`)]);
  }
  const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as object)) if (v !== undefined) out[k] = plain(v, `${path}.${k}`);
    return out;
  }
  throw new Error(`${path}: ${String(value)} cannot go in a vector file`);
}

/** The cases of one section, checked: each has a name, unique within the section. */
function section<T extends { name: string }>(title: string, cases: T[]): T[] {
  const seen = new Set<string>();
  for (const c of cases) {
    if (c.name === '' || seen.has(c.name)) throw new Error(`${title}: empty or repeated case name ${JSON.stringify(c.name)}`);
    seen.add(c.name);
  }
  return cases;
}

/** Compares `content` with shared/vectors/<fileName>, or writes it there with UPDATE_VECTORS=1. */
function matchesVectorFile(fileName: string, content: unknown): void {
  const file = new URL(`../../shared/vectors/${fileName}`, import.meta.url);
  const text = `${JSON.stringify(plain(content), null, 2)}\n`;
  if (process.env.UPDATE_VECTORS === '1') {
    writeFileSync(file, text);
    return;
  }
  if (!existsSync(file)) expect.fail(`shared/vectors/${fileName} does not exist: run npm run vectors:update`);
  // A checkout with CRLF line endings holds the same vectors.
  const saved = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const hint = `shared/vectors/${fileName} is out of date: run npm run vectors:update`;
  expect(JSON.parse(saved), hint).toEqual(JSON.parse(text));
  expect(saved, hint).toBe(text);
}

/** `input` as JSON, so the function runs on exactly what the vector file holds. */
function json<T>(input: T): T {
  return plain(input) as T;
}

// ---------------------------------------------------------------------------------------------------------------
// Fixtures shared by several sections.

type BoxReading = Reading & { box: number };

const M35 = 'gemini-3.5-flash-lite';
const M31 = 'gemini-3.1-flash-lite';
const policy = { arbiterAutoAccept: false };

function state(status: BoxState['status'], reason: BoxState['reason'] = null, candidates: string[] = []): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates, resolvedBy: null, reason };
}

function attempts(over: Partial<RoleAttempts> = {}): RoleAttempts {
  return { count: 1, failures: 0, nextAt: 0, exhausted: false, lastFailure: null, models: [M35], ...over };
}

/** A slip of the capture `captureId` with no claim and an empty attempt log. */
function slipDoc(ticketId: string, seat: number, captureId: string, boxCount: number, over: Partial<SlipDoc> = {}): SlipDoc {
  return {
    ticketId,
    seat,
    captureId,
    capturedAt: 1000,
    capturedBy: 'dev-a',
    boxCount,
    refined: true,
    cropFlags: Array.from({ length: boxCount }, () => false),
    boxFit: Array.from({ length: boxCount }, () => 'box' as const),
    sample: false,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
    ...over,
  };
}

const nanoBox = (box: number, raw: string, at = 1): BoxReading => ({ box, readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at });
const nanoView = (box: number, raw: string, at = 2): BoxReading => ({ box, readerId: 'nano:boxes_view', kind: 'boxes_view', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at });
const cloudView = (box: number, raw: string, model = M35, at = 3): BoxReading => ({ box, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model, raw, at });
const reversed = (box: number, raw: string, model = M31, at = 4): BoxReading => ({ box, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model, raw, at });
const arbiter = (box: number, raw: string, at = 5, model = M35): BoxReading => ({ box, readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model, raw, at });
const teacherBox = (box: number, raw: string, at = 9): BoxReading => ({ box, readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw, at });
const recorded = (r: BoxReading): BoxReading => ({ ...r, source: 'RECORDED' });

// ---------------------------------------------------------------------------------------------------------------
// config: parseConfig and configValues (web/test/remoteConfig.test.ts). `problemKeys` is the key of each problem, in
// order; the reason after it is Spanish text and is not compared.

function configSection() {
  const listKeys = ['cloud_reader1_models', 'cloud_reader2_models', 'arbiter_models', 'text_models'];
  const parse = (name: string, input: Record<string, string>) => {
    const values = json(input);
    const { config, problems } = parseConfig(values);
    const problemKeys = problems.map((p) => {
      const at = p.indexOf(': ');
      if (at <= 0) throw new Error(`a problem without its key: ${p}`);
      return p.slice(0, at);
    });
    return { name, values, expect: { config, problemKeys } };
  };
  const wellFormed = {
    cloud_images_enabled: 'false',
    arbiter_auto_accept: 'true',
    local_reading2_source: 'cloud',
    cloud_reader1_models: '["gemini-a"]',
    cloud_reader2_models: '["gemini-b","gemini-a"]',
    arbiter_models: '["gemini-c"]',
    text_models: '["gemini-d"]',
    retention_days: '90',
    demo_daily_call_limit: '0',
  };
  const malformed: [string, string][] = [
    ['cloud_images_enabled', 'yes'],
    ['cloud_images_enabled', 'TRUE'],
    ['arbiter_auto_accept', 'yes'],
    ['arbiter_auto_accept', ''],
    ['local_reading2_source', 'gpu'],
    ['retention_days', '0'],
    ['retention_days', '91'],
    ['retention_days', '7.5'],
    ['retention_days', 'siete'],
    ['retention_days', ''],
    ['demo_daily_call_limit', '-1'],
    ['demo_daily_call_limit', '1001'],
    ['demo_daily_call_limit', '1e2'],
    ...listKeys.flatMap((key): [string, string][] =>
      ['[]', 'no es json', '[""]', '["   "]', '[1]', '"gemini-a"', '{"a":"gemini-a"}', '["gemini-a",null]'].map((value) => [key, value]),
    ),
    ...['["Gemini-3.5-flash-lite"]', '["gemini 3"]', '["gemini-nano"]', '["teacher"]'].map((value): [string, string] => ['arbiter_models', value]),
  ];
  const custom: TizaConfig = parseConfig(wellFormed).config;
  return {
    parseConfig: section('config.parseConfig', [
      parse('no keys: the defaults', {}),
      parse('every key well formed', wellFormed),
      ...malformed.map(([key, value]) => parse(`${key} = ${JSON.stringify(value)}: the default and one problem`, { [key]: value })),
      parse('each key on its own', { retention_days: '0', demo_daily_call_limit: '5', arbiter_auto_accept: 'yes' }),
      parse('a list is trimmed and loses its repeats, in its order', { cloud_reader1_models: '[" gemini-b ","gemini-a","gemini-b","gemini-a "]' }),
      parse('the values of the defaults', configValues(CONFIG_DEFAULTS)),
    ]),
    configValues: section('config.configValues', [
      { name: 'the defaults', config: CONFIG_DEFAULTS, expect: configValues(CONFIG_DEFAULTS) },
      { name: 'every key changed', config: custom, expect: configValues(custom) },
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// forbidden: forbiddenMatcher, with the texts and lists of the forbiddenTexts cases of web/test/runTask.test.ts.

function forbiddenSection() {
  const match = (name: string, forbidden: string[], text: string) => ({ name, forbidden, text, expect: forbiddenMatcher(forbidden)(text) });
  const anaAva = ['Ana', 'Ava'];
  const special = ['Ana (B)', 'A.*', 'a+b', '[x]', 'Ben\\'];
  return {
    forbiddenMatcher: section('forbidden.forbiddenMatcher', [
      match('lower case text, accented name', ['Sofía'], 'repaso de sofía'),
      match('upper case name', ['SOFÍA'], 'Repaso de Sofía'),
      match('names hidden inside the fixed instructions do not match a clean topic', ['Ana', 'Ron', 'Lin', 'Nat', 'Number of questions'], 'fracciones equivalentes'),
      match('a one-word name as a whole word', ['Ana'], 'Repaso de Ana'),
      ...['banana', 'available', 'Anaís', 'Ana2', '2Ana', 'Avan'].map((text) => match(`not a whole word: ${text}`, anaAva, text)),
      ...['Ana', '(Ana)', 'ana, Ben y Ava.', 'Ejercicios: ANA'].map((text) => match(`a whole word: ${text}`, anaAva, text)),
      match('regular expression characters do not match more', special, 'Análisis de Ana B, aab y x'),
      match('regular expression characters match literally', special, 'Repaso de ana (b)'),
      match('a box type that matches', ['Word'], 'word'),
      match('a box type that does not match', ['Word'], 'integer'),
      match('a full name in the grade', ['Ava M.'], '5.º de Ava M.'),
      match('texts under 3 characters are ignored, also with spaces around', ['So', ' de ', '', '5'], 'Repaso de Sofía'),
      match('texts under 3 characters are ignored in the grade', ['So', ' de ', '', '5'], '5'),
      match('a full name does not match a word with only its first part', ['Ava M.', 'Ben T.'], 'available benefit'),
      match('no forbidden texts', [], 'Repaso de Sofía'),
      match('a decomposed accent matches the composed one (NFC)', ['Sofía'], 'Repaso de Sofía'),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// schema: parseReadingBatch, currentReadings and claimDecision (web/test/schema.test.ts).

function schemaSection() {
  const cloud = (raw: string, at: number, model = M35): Reading => ({ readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model, raw, at });
  const nano = (raw: string, at: number): Reading => ({ readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, ms: 900, at });
  const slip = (over: Partial<SlipDoc> = {}) => slipDoc('TICKET01', 3, 'c2', 5, over);
  const base = { ticketId: 'TICKET01', seat: 3, captureId: 'c2', deviceId: 'device-pc' };
  const batch = (name: string, input: unknown) => {
    const data = json(input);
    return { name, data, expect: parseReadingBatch(data) };
  };
  const current = (name: string, slipValue: SlipDoc, batches: ReadingBatchDoc[]) => {
    const [s, b] = [json(slipValue), json(batches)];
    return { name, slip: s, batches: b, expect: currentReadings(s, b) };
  };
  const claim = (name: string, slipValue: SlipDoc, captureId: string) => {
    const s = json(slipValue);
    return { name, slip: s, captureId, deviceId: 'me', now: 100_000, expect: claimDecision(s, captureId, 'me', 100_000) };
  };
  return {
    parseReadingBatch: section('schema.parseReadingBatch', [
      batch('no captureId', { ticketId: 'TICKET01', seat: 3, deviceId: 'device-pc', readings: [] }),
      batch('ticketId missing', { ...base, ticketId: undefined, readings: [] }),
      batch('empty ticketId', { ...base, ticketId: '', readings: [] }),
      batch('seat missing', { ...base, seat: undefined, readings: [] }),
      batch('seat 0', { ...base, seat: 0, readings: [] }),
      batch('seat 2.5', { ...base, seat: 2.5, readings: [] }),
      batch('deviceId is a number', { ...base, deviceId: 7, readings: [] }),
      batch('empty captureId', { ...base, captureId: '', readings: [] }),
      batch('null', null),
      batch('a string', 'lote'),
      batch('an array', []),
      batch('no readings list', { ...base }),
      batch('readings is a string', { ...base, readings: 'nada' }),
      batch('drops a box that is not an integer from 1, and a reading that parseReading rejects', {
        ...base,
        readings: [
          { ...nano('1', 10), box: 0 },
          { ...nano('2', 11), box: 1.5 },
          { ...nano('3', 12) },
          { ...nano('4', 13), box: '2' },
          { ...cloud('5', 14, ON_DEVICE_MODEL), box: 2 },
          'no es una lectura',
          { ...nano('6', 15), box: 4 },
        ],
      }),
      batch('keeps only the contract fields', { ...base, extra: 'x', readings: [{ ...cloud('7', 1000), box: 1, extra: 'y' }] }),
    ]),
    currentReadings: section('schema.currentReadings', [
      current('keeps the current capture and groups by box', slip(), [
        { ticketId: 'TICKET01', seat: 3, captureId: 'c1', deviceId: 'device-pc', readings: [{ ...nano('1', 5), box: 1 }] },
        { ticketId: 'TICKET01', seat: 3, captureId: 'c2', deviceId: 'device-pc', readings: [{ ...nano('2', 20), box: 2 }, { ...nano('7', 21), box: 1 }] },
        { ticketId: 'TICKET01', seat: 3, captureId: 'c2', deviceId: 'device-phone', readings: [{ ...cloud('7', 30), box: 1 }] },
        { ticketId: 'TICKET01', seat: 4, captureId: 'c2', deviceId: 'device-pc', readings: [{ ...cloud('9', 40), box: 1 }] },
        { ticketId: 'OTHER001', seat: 3, captureId: 'c2', deviceId: 'device-pc', readings: [{ ...cloud('9', 41), box: 1 }] },
      ]),
      current('no readings of the current capture: empty', slip(), [
        { ticketId: 'TICKET01', seat: 3, captureId: 'c1', deviceId: 'd', readings: [{ ...nano('1', 5), box: 1 }] },
      ]),
    ]),
    claimDecision: section('schema.claimDecision', [
      claim('no claim', slip(), 'c2'),
      claim('own live claim', slip({ claim: { deviceId: 'me', until: 160_000 } }), 'c2'),
      claim("another device's live claim", slip({ claim: { deviceId: 'other', until: 100_001 } }), 'c2'),
      claim("another device's expired claim", slip({ claim: { deviceId: 'other', until: 99_999 } }), 'c2'),
      claim("another device's claim that ends now", slip({ claim: { deviceId: 'other', until: 100_000 } }), 'c2'),
      claim('an old capture, no claim', slip(), 'c1'),
      claim("an old capture, another device's live claim", slip({ claim: { deviceId: 'other', until: 160_000 } }), 'c1'),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// boxStates: displayStatus, readingOpen and slipSources (web/test/boxStates.test.ts; boxSources as slipSources of one box).

function boxStatesSection() {
  const types: AnswerType[] = ['integer', 'integer', 'choice'];
  const failing: AttemptLog = { 'cloud:boxes_view_reversed': attempts({ failures: 1, lastFailure: 'model_error', nextAt: 60_000 }) };
  const status = (name: string, s: BoxState, log: AttemptLog) => {
    const [st, l] = [json(s), json(log)];
    return { name, state: st, log: l, expect: displayStatus(st, l) };
  };
  const open = (name: string, readings: BoxReading[], over: Partial<SlipDoc> = {}, boxTypes = types) => {
    const q = json({ slip: slipDoc('TCKT0001', 1, 'cap-1', boxTypes.length, over), types: boxTypes, readings });
    return { name, ...q, expect: readingOpen(q) };
  };
  const sources = (name: string, readings: BoxReading[]) => {
    const r = json(readings);
    return { name, readings: r, expect: slipSources(r) };
  };
  const pair = (n: number, raw: string) => [cloudView(n, raw), reversed(n, raw)];
  const exhausted3: Partial<SlipDoc> = { attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [3] } };
  return {
    displayStatus: section('boxStates.displayStatus', [
      ...(['accepted', 'blank', 'arbitrated', 'reviewed', 'disputed', 'needs_review'] as const).map((s) =>
        status(`${s} with a failing key`, state(s, s === 'disputed' ? 'disagree' : null), failing),
      ),
      status('pending same_model: pending, retrying', state('pending', 'same_model'), {}),
      status('pending with a failing key that is not exhausted: pending, retrying', state('pending'), failing),
      status('pending, empty log', state('pending'), {}),
      status('pending, a key without failures', state('pending'), { 'cloud:boxes_view': attempts() }),
      status('pending, an exhausted key with failures', state('pending'), {
        'cloud:boxes_view': attempts({ failures: 4, count: 4, exhausted: true, lastFailure: 'model_error' }),
      }),
    ]),
    readingOpen: section('boxStates.readingOpen', [
      open('open: a pending box', [...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B')]),
      open('open: a disputed box without arbiter', [...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C')]),
      open('closed: every box accepted', [...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')]),
      open('closed: a disputed box with an arbiter', [...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C'), arbiter(3, 'B', 9, 'gemini-3.8-flash')]),
      open('open: a box to review with retries_exhausted', [...pair(1, '4'), ...pair(2, '7')], exhausted3),
      open('open: a box to review with same_model', [...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'B', M35)], exhausted3),
      open('closed: a box to review with arbiter_unconfirmed', [
        ...pair(1, '4'),
        ...pair(2, '7'),
        cloudView(3, 'B'),
        reversed(3, 'C'),
        arbiter(3, 'D', 9, 'gemini-3.8-flash'),
      ]),
      open('closed: a box to review with crop_flagged', [...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')], { cropFlags: [false, false, true] }),
      open('closed: a box to review with word_local', [...pair(1, '4'), ...pair(2, '7'), nanoBox(3, 'gato'), nanoView(3, 'gato')], {}, ['integer', 'integer', 'word']),
      open('closed: a box to review with improper_fraction', [...pair(1, '4'), ...pair(2, '7'), ...pair(3, '81/2')], {}, ['integer', 'integer', 'fraction']),
    ]),
    slipSources: section('boxStates.slipSources', [
      sources('a recorded pair: only RECORDED', [recorded(cloudView(1, '4')), recorded(reversed(1, '4'))]),
      sources('nano:per_box and cloud:boxes_view', [cloudView(1, '4'), nanoBox(1, '4')]),
      sources('only the two primaries that back the state and the last arbiter', [
        nanoBox(1, '4', 1),
        cloudView(1, '4', M35, 3),
        reversed(1, '4', 'gemini-4-hydrogen', 4),
        arbiter(1, '4', 5, 'gemini-3.8-flash'),
        arbiter(1, '4', 9, M31),
      ]),
      sources('a third primary role read later is not part of the pair', [cloudView(1, '4'), reversed(1, '4'), recorded(nanoBox(1, '4', 9))]),
      sources('two nano readings: ON_DEVICE only', [nanoBox(1, '4'), nanoView(1, '4')]),
      sources('a teacher reading is not a source', [teacherBox(1, '4')]),
      sources('the union of the boxes, in the order ON_DEVICE, IN_CLOUD, RECORDED', [
        recorded(cloudView(2, '7')),
        recorded(reversed(2, '7')),
        cloudView(1, '4'),
        reversed(1, '4'),
        nanoBox(3, 'B'),
        nanoView(3, 'B'),
      ]),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// rearm: cloudRearmFor, applyCloudRearm and cloudWorkLeft (the "read now in the cloud" cases of web/test/engine.test.ts
// and web/test/Read.test.tsx).

function rearmSection() {
  // engine.test.ts: capture cap-1 with reading 1 done and reading 2 exhausted (four failures, the last at T0 − 1 s).
  const T0 = 1_800_000_000_000;
  const engineLog: AttemptLog = {
    'cloud:boxes_view': { count: 1, failures: 0, nextAt: T0 - 50_000, exhausted: false, lastFailure: null, models: [M31] },
    'cloud:boxes_view_reversed': { count: 4, failures: 4, nextAt: T0 - 1000, exhausted: true, lastFailure: 'model_error', models: [M35, M31, M35, M31] },
  };
  const engineSlip = slipDoc('TCKT0001', 1, 'cap-1', 5, { attempts: { captureId: 'cap-1', log: engineLog, exhaustedBoxes: [1, 2, 3, 4, 5] } });
  const localLog: AttemptLog = { 'nano:per_box#1': { count: 1, failures: 1, nextAt: T0, exhausted: true, lastFailure: 'route_violation', models: [ON_DEVICE_MODEL] } };

  // Read.test.tsx: a 4-question ticket; slip 1 read by cloud reading 1, with reading 2 exhausted.
  const ticketId = 'K7M2Q9XA';
  const types: AnswerType[] = ['integer', 'fraction', 'word', 'choice'];
  const lists = { reader1: [M31, M35], reader2: [M35, M31], arbiter: [M35, M31] };
  const exhausted = { count: 4, failures: 4, nextAt: 500, exhausted: true, lastFailure: 'model_error', models: [M35] };
  const readLog: AttemptLog = { 'cloud:boxes_view': { ...exhausted, count: 1, failures: 0, nextAt: 100, exhausted: false, lastFailure: null }, 'cloud:boxes_view_reversed': exhausted };
  const inCloud = (over: Partial<SlipDoc> = {}) => slipDoc(ticketId, 1, 'cap-1', 4, { attempts: { captureId: 'cap-1', log: readLog, exhaustedBoxes: [1, 2, 3, 4] }, ...over });
  const cloudRead = (box: number, raw: string) => cloudView(box, raw, M31, 50);
  const inCloudReadings = [cloudRead(1, '12'), cloudRead(2, '2/4'), cloudRead(3, 'tres'), cloudRead(4, 'A')];
  const mark: CloudRearm = { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: 500 } } };
  /** The Read.test.tsx nano batch: per box and boxes view, each pair as [per box, view]. */
  const nanoPairs = (pairs: [string, string][]) => pairs.flatMap(([a, b], i) => [nanoBox(i + 1, a, 10 + i), nanoView(i + 1, b, 20 + i)]);

  const rearmFor = (name: string, slip: SlipDoc) => {
    const s = json(slip);
    return { name, slip: s, expect: cloudRearmFor(s) };
  };
  const apply = (name: string, rearm: CloudRearm | null) => {
    const [log, r] = [json(engineLog), json(rearm)];
    return { name, log, rearm: r, captureId: 'cap-1', expect: applyCloudRearm(log, r, 'cap-1') };
  };
  const workLeft = (name: string, slip: SlipDoc, readings: BoxReading[], pending: CloudRearm | null) => {
    const q = json({ slip, types, readings });
    const p = json(pending);
    return { name, ...q, pending: p, lists, policy, expect: cloudWorkLeft(q, p ?? undefined, lists, policy) };
  };
  return {
    cloudRearmFor: section('rearm.cloudRearmFor', [
      rearmFor('the exhausted cloud keys of the current capture, with their count and time', engineSlip),
      rearmFor('no exhausted key: null', slipDoc('TCKT0001', 1, 'cap-1', 5)),
      rearmFor('a log of another capture does not count', { ...engineSlip, captureId: 'cap-2' }),
      rearmFor('an exhausted local key is not a cloud key', slipDoc('TCKT0001', 1, 'cap-1', 5, { attempts: { captureId: 'cap-1', log: localLog, exhaustedBoxes: [] } })),
      rearmFor('the read page: reading 2 exhausted in the cloud', inCloud()),
    ]),
    applyCloudRearm: section('rearm.applyCloudRearm', [
      apply('a mark that matches re-arms the key, keeping its failures', { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }),
      apply('a used mark (the key was exhausted again later) changes nothing', { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 9000 } } }),
      apply("another capture's mark changes nothing", { captureId: 'cap-0', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: T0 - 1000 } } }),
      apply('no mark changes nothing', null),
    ]),
    cloudWorkLeft: section('rearm.cloudWorkLeft', [
      workLeft('reading 2 exhausted, no mark: nothing left', inCloud(), inCloudReadings, null),
      workLeft('reading 2 exhausted, the mark just asked for', inCloud(), inCloudReadings, mark),
      workLeft('reading 2 exhausted, the mark saved on the slip', inCloud({ cloudRearm: mark }), inCloudReadings, null),
      workLeft(
        'every box settled: nothing left',
        slipDoc(ticketId, 1, 'cap-1', 4),
        nanoPairs([
          ['3', '3'],
          ['2/4', '2/4'],
          ['tres', 'tres'],
          ['A', 'A'],
        ]),
        null,
      ),
      workLeft(
        'a disputed box',
        slipDoc(ticketId, 1, 'cap-1', 4),
        nanoPairs([
          ['3', '8'],
          ['2/4', '2/4'],
          ['tres', 'tres'],
          ['A', 'A'],
        ]),
        null,
      ),
      workLeft(
        'an exhausted box without readings',
        slipDoc(ticketId, 1, 'cap-1', 4, { attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [1] } }),
        nanoPairs([
          ['3', '3'],
          ['2/4', '2/4'],
          ['tres', 'tres'],
          ['A', 'A'],
        ]).filter((r) => r.box !== 1),
        null,
      ),
      workLeft('a slip without readings', slipDoc(ticketId, 2, 'cap-2', 4), [], null),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// connectivity: probeDelay (web/test/connectivity.test.ts).

function connectivitySection() {
  return {
    probeDelay: section(
      'connectivity.probeDelay',
      [0, 1, 2, 3, 10].map((attempt) => ({ name: `attempt ${attempt}`, attempt, expect: probeDelay(attempt) })),
    ),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// act: noteFacts, fillTemplate, settledGroups, noteTemplateInput and classMessageInput (web/test/noteFacts.test.ts,
// fillTemplate.test.ts and actInputs.test.ts).

function actSection() {
  /** noteFacts.test.ts: a 4-question ticket with these misconceptions. */
  const fourQuestions = (misconceptions: [string, string][]): TicketContent => ({
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [1, 2, 3, 4].map((n) => ({ n, prompt: `P${n}`, type: 'integer' as const, key: String(n), acceptEquivalentFractions: false })),
    misconceptions: misconceptions.map(([id, name]): Misconception => ({ id, name, explanation: 'e', hint: 'h' })),
    errorMap: [],
  });
  type QuestionSeats = { correct?: number[]; shown?: Record<string, number[]>; suggested?: Record<string, number[]> };
  /** Only what noteFacts reads: per question, who was right and who showed each misconception. */
  const seatsDiagnosis = (t: TicketContent, questions: QuestionSeats[]): Diagnosis => ({
    submitted: [],
    missing: [],
    groups: [],
    groupOf: {},
    questions: t.questions.map((q, i) => ({
      n: q.n,
      correct: questions[i]?.correct ?? [],
      blank: [],
      illegible: [],
      unresolved: [],
      misconceptions: t.misconceptions.map(({ id }) => ({ id, seats: questions[i]?.shown?.[id] ?? [], suggestedSeats: questions[i]?.suggested?.[id] ?? [] })),
      unclassified: [],
    })),
  });
  const now = fourQuestions([
    ['m1', 'Suma partes'],
    ['m2', 'Resta al revés'],
    ['m3', 'No simplifica'],
  ]);
  const current: TicketDiagnosis = {
    ticket: now,
    diagnosis: seatsDiagnosis(now, [
      { correct: [7], shown: { m3: [9] } },
      { shown: { m1: [7, 3] }, correct: [9] },
      { suggested: { m2: [7, 3] }, correct: [9] },
      { correct: [9], shown: { m1: [7] } },
    ]),
  };
  const first = fourQuestions([
    ['a', 'suma PARTES'],
    ['b', 'No simplifica'],
  ]);
  const second = fourQuestions([
    ['x', 'Resta al revés'],
    ['y', 'Ordena mal'],
  ]);
  const previous: TicketDiagnosis[] = [
    { ticket: first, diagnosis: seatsDiagnosis(first, [{ shown: { a: [7] } }, { shown: { b: [7] } }]) },
    { ticket: second, diagnosis: seatsDiagnosis(second, [{ shown: { y: [7], x: [3] } }]) },
  ];

  // actInputs.test.ts
  const ticket: TicketContent = {
    topic: 'Fracciones',
    grade: '5.º',
    language: 'es',
    questions: [
      { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
      { n: 2, prompt: '3 × 4', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 3, prompt: '10 − 4', type: 'integer', key: '6', acceptEquivalentFractions: false },
      { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    ],
    misconceptions: [
      { id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' },
      { id: 'm2', name: 'Resta al revés', explanation: 'Resta el mayor del menor.', hint: 'Recta numérica.' },
    ],
    errorMap: [],
  };
  const diagnosis: Diagnosis = {
    submitted: [1, 2, 3, 4, 5, 6],
    missing: [7],
    questions: [],
    groups: [
      { key: 'ready', seats: [2, 5] },
      { key: 'm:m2', seats: [1, 3, 6] },
      { key: 'close_look', seats: [4] },
      { key: 'to_review', seats: [8] },
      { key: 'not_submitted', seats: [7] },
    ],
    groupOf: {},
  };

  const facts = (name: string, seat: number, prev: TicketDiagnosis[]) => {
    const [c, p] = [json(current), json(prev)];
    return { name, current: c, previous: p, seat, expect: noteFacts(c, p, seat) };
  };
  const fill = (name: string, template: string, studentName: string) => ({ name, template, studentName, expect: fillTemplate(template, studentName) });
  const templateInput = (name: string, t: TicketContent, key: SettledKey) => {
    const tj = json(t);
    return { name, ticket: tj, key, expect: noteTemplateInput(tj, key) };
  };
  const messageInput = (name: string, t: TicketContent) => {
    const [tj, d] = [json(t), json(diagnosis)];
    return { name, ticket: tj, diagnosis: d, seatCount: 30, expect: classMessageInput(tj, d, 30) };
  };
  return {
    noteFacts: section('act.noteFacts', [
      facts('seat 7: shown once each in ticket order, repeated and overcome', 7, previous),
      facts('seat 3: repeated from another ticket, none overcome', 3, previous),
      facts('seat 9: no history', 9, previous),
      facts('seat 7 without earlier tickets', 7, []),
      facts('seat 20 is not on the ticket', 20, previous),
    ]),
    fillTemplate: section('act.fillTemplate', [
      fill('replaces {name}', '{name} avanzó con las fracciones.', 'Ava M.'),
      fill('replaces each {name}', 'Hola, {name}. Esta semana {name} practicó mucho.', 'Bruno'),
      fill('without {name}, puts the name and a colon first', 'La clase avanzó con las fracciones.', 'Ava M.'),
      fill('a name with $ stays as it is', '{name} avanzó.', "A$&B $' $1"),
    ]),
    settledGroups: section('act.settledGroups', [
      { name: 'the groups with a result, in their order', diagnosis: json(diagnosis), expect: settledGroups(json(diagnosis)) },
      { name: 'no groups', diagnosis: json(current.diagnosis), expect: settledGroups(json(current.diagnosis)) },
    ]),
    noteTemplateInput: section('act.noteTemplateInput', [
      templateInput('ready', ticket, 'ready'),
      templateInput('close_look', ticket, 'close_look'),
      templateInput('a misconception of the ticket', ticket, 'm:m1'),
      templateInput('a misconception the ticket no longer has', ticket, 'm:m9'),
    ]),
    classMessageInput: section('act.classMessageInput', [
      messageInput('es: group labels in the class language, the mistake group marked', ticket),
      messageInput('en: group labels in the class language, the mistake group marked', { ...ticket, language: 'en' }),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// results: transparencyCounts (web/test/transparency.test.ts).

function resultsSection() {
  const failures = (n: number): RoleAttempts => attempts({ count: n + 1, failures: n, lastFailure: n > 0 ? 'model_error' : null });
  const batch = (seat: number, readings: BoxReading[]): ReadingBatchDoc => ({ ticketId: 'TCKT0001', seat, captureId: `cap-${seat}`, deviceId: 'dev-a', readings });
  const counts = (name: string, states: BoxState[], batches: ReadingBatchDoc[], logs: AttemptLog[]) => {
    const [s, b, l] = [json(states), json(batches), json(logs)];
    return { name, states: s, batches: b, logs: l, expect: transparencyCounts(s, b, l) };
  };
  const statuses = ['accepted', 'accepted', 'blank', 'arbitrated', 'reviewed', 'reviewed', 'pending', 'disputed', 'needs_review', 'needs_review'] as const;
  return {
    transparencyCounts: section('results.transparencyCounts', [
      counts(
        'boxes by how they were settled, a batch per call by its source, and the failures of the logs',
        statuses.map((s) => state(s)),
        [
          batch(1, [nanoBox(1, '3')]),
          batch(1, [nanoBox(2, '4')]),
          batch(1, [nanoView(1, '3'), nanoView(2, '4')]),
          batch(2, [cloudView(1, '5'), cloudView(2, '6')]),
          batch(3, [recorded(cloudView(1, '7')), recorded(cloudView(2, '8'))]),
          batch(2, [teacherBox(1, '5')]),
          batch(2, [teacherBox(2, '6')]),
        ],
        [{ 'cloud:boxes_view': failures(2), 'cloud:boxes_view_reversed': failures(0) }, {}, { 'nano:per_box#1': failures(1) }],
      ),
      counts('no boxes and no batches: all zero', [], [], []),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// review: reviewQueue, teacherReading and checkOther (web/test/reviewQueue.test.ts). Bytes go as hex, as in
// crypto.json: `boxesViewHex`, `boxesViewReversedHex` and `boxesHex` in an images document, `cropHex` in an item.

function reviewSection() {
  const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const imagesJson = ({ boxesView, boxesViewReversed, boxes, ...rest }: SlipImagesDoc) => ({
    ...rest,
    boxesViewHex: toHex(boxesView),
    boxesViewReversedHex: toHex(boxesViewReversed),
    boxesHex: boxes.map(toHex),
  });
  const slip = (seat: number, states: BoxState[], types: AnswerType[] = states.map(() => 'integer'), captureId = `cap-${seat}`): ReviewSlip => ({
    id: `T-${seat}`,
    seat,
    captureId,
    types,
    states,
  });
  const images = (seat: number, captureId: string, count: number): SlipImagesDoc => ({
    ticketId: 'T',
    seat,
    captureId,
    boxesView: Uint8Array.of(0),
    boxesViewReversed: Uint8Array.of(0),
    boxes: Array.from({ length: count }, (_, i) => Uint8Array.of(seat, i + 1)),
    deleteAfter: null,
  });
  const queue = (name: string, slips: ReviewSlip[], docs: [string, SlipImagesDoc][], includePending: boolean) => {
    const s = json(slips);
    const result = reviewQueue(s, new Map(docs), { includePending });
    return {
      name,
      slips: s,
      images: new Map(docs.map(([id, doc]) => [id, imagesJson(doc)])),
      includePending,
      expect: new Map([...result].map(([question, items]) => [question, items.map(({ crop, ...item }) => ({ ...item, cropHex: crop ? toHex(crop) : null }))])),
    };
  };
  const reading = (name: string, raw: string, mark: 'illegible' | null, now: number) => ({ name, raw, mark, now, expect: teacherReading(raw, mark, now) });
  const other = (name: string, type: AnswerType, text: string) => ({ name, type, text, expect: checkOther(type, text) });
  const pendingSlips = [slip(1, [state('pending'), state('disputed')])];
  return {
    reviewQueue: section('review.reviewQueue', [
      queue(
        'disputed and needs_review go in; accepted, blank, arbitrated and reviewed do not',
        [
          slip(1, [state('disputed', 'disagree', ['3', '8']), state('accepted'), state('needs_review', 'word_local', ['tres']), state('blank')]),
          slip(2, [state('arbitrated'), state('reviewed'), state('accepted'), state('disputed', 'disagree')]),
        ],
        [],
        false,
      ),
      queue('pending stays out without includePending', pendingSlips, [], false),
      queue('pending goes in with includePending', pendingSlips, [], true),
      queue(
        'by question in order, and within a question by seat',
        [
          slip(7, [state('accepted'), state('needs_review'), state('disputed')]),
          slip(2, [state('disputed'), state('accepted'), state('disputed')]),
          slip(4, [state('accepted'), state('disputed'), state('accepted')]),
        ],
        [],
        false,
      ),
      queue(
        'each item has its type, state, current capture and crop, if the images are of that capture',
        [slip(1, [state('accepted'), state('disputed', 'disagree', ['3/4', '3/5'])], ['integer', 'fraction']), slip(2, [state('disputed')], ['integer'], 'cap-new')],
        [
          ['T-1', images(1, 'cap-1', 2)],
          ['T-2', images(2, 'cap-old', 1)],
        ],
        false,
      ),
      queue('nothing to review: empty', [slip(1, [state('accepted'), state('blank')])], [], false),
    ]),
    teacherReading: section('review.teacherReading', [
      reading('the text as it is', '3 cm', null, 1234),
      reading('illegible has the mark', '', 'illegible', 5),
      reading('blank is the empty text, without a mark', '', null, 5),
    ]),
    checkOther: section('review.checkOther', [
      other('integer, a text that is not of the type', 'integer', '3 cm'),
      other('integer, a value with spaces and a leading zero', 'integer', ' 03 '),
      other('fraction', 'fraction', '3/4'),
      other('word with a capital letter', 'word', 'Tres'),
    ]),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// retention: resolvedForRetention (web/test/retention.test.ts).

function retentionSection() {
  const resolved = (name: string, statuses: BoxState['status'][]) => {
    const states = json(statuses.map((s) => state(s)));
    return { name, states, expect: resolvedForRetention(states) };
  };
  return {
    resolvedForRetention: section('retention.resolvedForRetention', [
      ...(['accepted', 'blank', 'arbitrated', 'reviewed'] as const).map((s) => resolved(`${s} alone: resolved`, [s])),
      ...(['pending', 'disputed', 'needs_review'] as const).map((s) => resolved(`${s} alone: not resolved`, [s])),
      resolved('every resolved status', ['accepted', 'blank', 'reviewed', 'arbitrated']),
      resolved('accepted and pending', ['accepted', 'pending']),
      resolved('reviewed and needs_review', ['reviewed', 'needs_review']),
      resolved('a slip without boxes', []),
    ]),
  };
}

it('shared/vectors/web.json is the pure rules of the web app', () => {
  matchesVectorFile('web.json', {
    config: configSection(),
    forbidden: forbiddenSection(),
    schema: schemaSection(),
    boxStates: boxStatesSection(),
    rearm: rearmSection(),
    connectivity: connectivitySection(),
    act: actSection(),
    results: resultsSection(),
    review: reviewSection(),
    retention: retentionSection(),
  });
});

it('shared/vectors/demo.json is the demo class and ticket', () => {
  matchesVectorFile('demo.json', { ticketId: DEMO_TICKET_ID, class: DEMO_CLASS, ticket: DEMO_TICKET });
});

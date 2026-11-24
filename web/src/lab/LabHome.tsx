import { useState } from 'react';
import { Link } from 'react-router';
import type { ReadBoxOutput } from '@tiza/shared';
import { CLOUD_MODELS, runTask } from '../ai/runTask';
import type { TaskResult } from '../ai/runTask';
import { DEMO_PHOTOS } from '../demo/demoAssets';
import { DEMO_TICKET_ID } from '../demo/demoTicket';
import probeBoxUrl from './assets/probe-box.png';
import { recordedFromBatches, recordedSummary } from './recordedExport';
import type { RecordedRow } from './recordedExport';

type Probe =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; result: TaskResult<ReadBoxOutput> }
  | { state: 'error'; message: string };

/** Reads the test crop through the cloud with reader A's model. Firebase is loaded and initialized only when the button is pressed. */
async function probeCloud(): Promise<TaskResult<ReadBoxOutput>> {
  const { createFirebaseModelClient } = await import('../ai/firebaseModelClient');
  const image = await (await fetch(probeBoxUrl)).blob();
  return runTask(
    createFirebaseModelClient(),
    'read_box',
    { type: 'integer', language: 'es' },
    { route: 'cloud', cloudModel: CLOUD_MODELS.readerA, image },
  );
}

type Exported =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'no_demo' }
  | { state: 'done'; rows: RecordedRow[]; missing: number[]; incomplete: number[] }
  | { state: 'error'; message: string };

/** The seat numbers of the sample photos: 1 to 12. */
const SAMPLE_SEATS = DEMO_PHOTOS.map((_, i) => i + 1);

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // With a margin: revoking it right away can cut the download short.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Exports the recorded reading of the demo (task 16): the lab does not go through the app's session, so it waits for
 * the user that Firebase Auth has in this browser, which has to be the anonymous account opened at /demo. From the
 * slips of DEM00001 of that account it takes the current capture and its cloud readings of the two views, and
 * downloads `recorded.json`.
 */
async function exportRecorded(): Promise<Exported> {
  const [{ getTizaAuth }, { getReadings, getSlips }] = await Promise.all([import('../firebase'), import('../data/repo')]);
  const auth = getTizaAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user?.isAnonymous) return { state: 'no_demo' };
  const [slips, batches] = await Promise.all([getSlips(user.uid, DEMO_TICKET_ID), getReadings(user.uid, DEMO_TICKET_ID)]);
  const docs = slips.map((s) => s.doc);
  const rec = recordedFromBatches(DEMO_TICKET_ID, docs, batches);
  download('recorded.json', JSON.stringify(rec, null, 2));
  return { state: 'done', ...recordedSummary(rec, docs, SAMPLE_SEATS) };
}

/** Index of the internal pages. */
export function LabHome() {
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });
  const [exported, setExported] = useState<Exported>({ state: 'idle' });

  async function onProbe() {
    setProbe({ state: 'running' });
    try {
      setProbe({ state: 'done', result: await probeCloud() });
    } catch (e) {
      setProbe({ state: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  async function onExport() {
    setExported({ state: 'running' });
    try {
      setExported(await exportRecorded());
    } catch (e) {
      console.error('Could not export the recorded reading', e);
      setExported({ state: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <main>
      <h1>Tiza · lab</h1>
      <ul>
        <li><Link to="/lab/print">Print slips</Link></li>
        <li><Link to="/lab/slip">Straighten slips</Link></li>
        <li><Link to="/lab/set-a">Set A</Link></li>
        <li><Link to="/lab/set-c">Set C (synthetic, EMNIST)</Link></li>
      </ul>

      <section>
        <h2>Cloud connection</h2>
        <p>
          Reads this crop with <code>read_box</code> (integer) through the cloud route. Expected answer: <strong>48</strong>.
        </p>
        <img src={probeBoxUrl} alt="Test box with 48 written by hand" width={195} />
        <p>
          <button type="button" onClick={onProbe} disabled={probe.state === 'running'}>
            Test cloud
          </button>
        </p>
        {probe.state === 'running' && <p>Calling the model…</p>}
        {probe.state === 'done' && <pre>{JSON.stringify(probe.result, null, 2)}</pre>}
        {probe.state === 'error' && <pre>Error: {probe.message}</pre>}
      </section>

      <section>
        <h2>Recorded demo reading</h2>
        <p>
          With the demo account open in this browser (at <Link to="/demo">/demo</Link>), after capturing the sample
          photos and reading them through the cloud: downloads <code>recorded.json</code> with the cloud readings of
          the two views (<code>cloud:boxes_view</code> and <code>cloud:boxes_view_reversed</code>) of the current
          capture of each slip of {DEMO_TICKET_ID}. It goes in <code>web/public/demo/recorded.json</code> only if all 12
          slips have both readings of every box.
        </p>
        <p>
          <button type="button" onClick={onExport} disabled={exported.state === 'running'}>
            Export recorded reading
          </button>
        </p>
        {exported.state === 'running' && <p>Reading the slips…</p>}
        {exported.state === 'no_demo' && <p>Open /demo first: no demo account is open in this browser.</p>}
        {exported.state === 'error' && <pre>Error: {exported.message}</pre>}
        {exported.state === 'done' && (
          <>
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Boxes with both readings</th>
                  <th>Models</th>
                </tr>
              </thead>
              <tbody>
                {exported.rows.map((r) => (
                  <tr key={r.seat}>
                    <td>{r.seat}</td>
                    <td>
                      {r.complete} of {r.boxCount}
                    </td>
                    <td>{r.models.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              {exported.missing.length === 0 && exported.incomplete.length === 0
                ? 'Complete: all 12 slips have both readings of every box.'
                : `Incomplete. No readings: ${exported.missing.join(', ') || 'none'}. With boxes lacking both: ${exported.incomplete.join(', ') || 'none'}.`}
            </p>
          </>
        )}
      </section>
    </main>
  );
}

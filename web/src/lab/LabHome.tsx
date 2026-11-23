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

/** Lee el recorte de prueba por la nube con el modelo del lector A. Firebase se carga e inicializa recién al pulsar. */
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

/** Los números de lista de las fotos de ejemplo: del 1 al 12. */
const SAMPLE_SEATS = DEMO_PHOTOS.map((_, i) => i + 1);

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Con margen: revocarla enseguida puede cortar la descarga.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Exportar la lectura grabada de la demo (tarea 16): el laboratorio no pasa por la sesión de la app, así que espera al
 * usuario que Firebase Auth tenga en este navegador, que tiene que ser la cuenta anónima abierta en /demo. De las tiras
 * de DEM00001 de esa cuenta toma la captura vigente y sus lecturas de nube de las dos vistas, y baja `recorded.json`.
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

/** Índice de las páginas internas. */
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
      console.error('No se pudo exportar la lectura grabada', e);
      setExported({ state: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <main>
      <h1>Tiza · laboratorio</h1>
      <ul>
        <li><Link to="/lab/print">Imprimir tiras</Link></li>
        <li><Link to="/lab/slip">Enderezar tiras</Link></li>
        <li><Link to="/lab/set-a">Conjunto A</Link></li>
        <li><Link to="/lab/set-c">Conjunto C (sintético, EMNIST)</Link></li>
      </ul>

      <section>
        <h2>Conexión con la nube</h2>
        <p>
          Lee este recorte con <code>read_box</code> (entero) por la ruta de nube. Respuesta esperada: <strong>48</strong>.
        </p>
        <img src={probeBoxUrl} alt="Casillero de prueba con 48 escrito a mano" width={195} />
        <p>
          <button type="button" onClick={onProbe} disabled={probe.state === 'running'}>
            Probar nube
          </button>
        </p>
        {probe.state === 'running' && <p>Llamando al modelo…</p>}
        {probe.state === 'done' && <pre>{JSON.stringify(probe.result, null, 2)}</pre>}
        {probe.state === 'error' && <pre>Error: {probe.message}</pre>}
      </section>

      <section>
        <h2>Lectura grabada de la demo</h2>
        <p>
          Con la cuenta de la demo abierta en este navegador (en <Link to="/demo">/demo</Link>), después de capturar las
          fotos de ejemplo y leerlas por la nube: baja <code>recorded.json</code> con las lecturas de nube de las dos
          vistas (<code>cloud:boxes_view</code> y <code>cloud:boxes_view_reversed</code>) de la captura vigente de cada
          tira de {DEMO_TICKET_ID}. Va en <code>web/public/demo/recorded.json</code> solo si las 12 tiras tienen las dos
          lecturas de cada casillero.
        </p>
        <p>
          <button type="button" onClick={onExport} disabled={exported.state === 'running'}>
            Exportar lectura grabada
          </button>
        </p>
        {exported.state === 'running' && <p>Leyendo las tiras…</p>}
        {exported.state === 'no_demo' && <p>Abrí /demo primero: no hay una cuenta de la demo abierta en este navegador.</p>}
        {exported.state === 'error' && <pre>Error: {exported.message}</pre>}
        {exported.state === 'done' && (
          <>
            <table>
              <thead>
                <tr>
                  <th>N.º</th>
                  <th>Casilleros con las dos lecturas</th>
                  <th>Modelos</th>
                </tr>
              </thead>
              <tbody>
                {exported.rows.map((r) => (
                  <tr key={r.seat}>
                    <td>{r.seat}</td>
                    <td>
                      {r.complete} de {r.boxCount}
                    </td>
                    <td>{r.models.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              {exported.missing.length === 0 && exported.incomplete.length === 0
                ? 'Completa: las 12 tiras tienen las dos lecturas de cada casillero.'
                : `Incompleta. Sin lecturas: ${exported.missing.join(', ') || 'ninguna'}. Con casilleros sin las dos: ${exported.incomplete.join(', ') || 'ninguna'}.`}
            </p>
          </>
        )}
      </section>
    </main>
  );
}

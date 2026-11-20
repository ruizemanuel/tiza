import { useState } from 'react';
import { Link } from 'react-router';
import type { ReadBoxInput, ReadBoxOutput } from '@tiza/shared';
import { CLOUD_MODELS, runTask } from '../ai/runTask';
import type { TaskResult } from '../ai/runTask';
import probeBoxUrl from './assets/probe-box.png';

type Probe =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; result: TaskResult<ReadBoxOutput> }
  | { state: 'error'; message: string };

/** Lee el recorte de prueba por la nube con el modelo del lector A. Firebase se carga e inicializa recién al pulsar. */
async function probeCloud(): Promise<TaskResult<ReadBoxOutput>> {
  const { createFirebaseModelClient } = await import('../ai/firebaseModelClient');
  const image = await (await fetch(probeBoxUrl)).blob();
  return runTask<ReadBoxInput, ReadBoxOutput>(
    createFirebaseModelClient(),
    'read_box',
    { type: 'integer', language: 'es' },
    { route: 'cloud', cloudModel: CLOUD_MODELS.readerA, image },
  );
}

/** Índice de las páginas internas. */
export function LabHome() {
  const [probe, setProbe] = useState<Probe>({ state: 'idle' });

  async function onProbe() {
    setProbe({ state: 'running' });
    try {
      setProbe({ state: 'done', result: await probeCloud() });
    } catch (e) {
      setProbe({ state: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <main>
      <h1>Tiza · laboratorio</h1>
      <ul>
        <li><Link to="/lab/print">Imprimir tiras</Link></li>
        <li><Link to="/lab/slip">Enderezar tiras</Link></li>
        <li><Link to="/lab/set-a">Conjunto A</Link></li>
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
    </main>
  );
}

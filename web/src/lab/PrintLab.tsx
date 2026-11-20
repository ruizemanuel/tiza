import { useMemo, useState } from 'react';
import { LAYOUT_T1, QUESTIONS_PER_TICKET, type SlipContent } from '@tiza/shared';
import setBProtocol from '../../../eval/sets/B/protocol.json';
import demoProtocol from '../../../eval/sets/D/protocol.json';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../demo/demoTicket';
import { demoFillRows, demoSlips, setBSlips, slipPages, type DemoFillRow } from './printPages';
import { qrMatrix } from '../imaging/qrMatrix';
import './PrintLab.css';

// renderSlipSvg acepta de QUESTIONS_PER_TICKET.min a maxBoxes preguntas.
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - QUESTIONS_PER_TICKET.min + 1 }, (_, i) => QUESTIONS_PER_TICKET.min + i);
const SAMPLE = ['3 + 4 =', '12 - 5 =', '6 x 7 =', '1/2 + 1/4 =', '0,5 + 0,25 ='];
const SET_B = setBSlips(setBProtocol);
const DEMO = demoSlips(demoProtocol);
const DEMO_ROWS = demoFillRows(demoProtocol);
/** Los alumnos del curso demo sin tira en el protocolo: no entregan. */
const DEMO_ABSENT = Object.keys(DEMO_CLASS.names).map(Number).filter((seat) => !demoProtocol.slips.some((s) => s.seat === seat));

type Source = 'manual' | 'setB' | 'demo';
interface Sheet { ticketId: string; from: number; to: number; title: string; className: string; questions: string[] }

/** Una tira por número de lista, de `from` a `to`, todas con el mismo contenido. */
function manualSlips(s: Sheet): SlipContent[] {
  const slips: SlipContent[] = [];
  for (let seat = s.from; seat <= s.to; seat++) {
    slips.push({ ticketId: s.ticketId, seat, title: s.title, className: s.className, studentLabel: null, questions: s.questions, language: 'es' });
  }
  return slips;
}

/** La última hoja de "Clase demo": qué escribir en cada tira. Es para Emanuel, en español; las tiras van en inglés. */
function DemoFillSheet({ rows }: { rows: DemoFillRow[] }) {
  const absent = DEMO_ABSENT.map((seat) => `${seat} (${DEMO_CLASS.names[seat]})`).join(' y ');
  return (
    <section className="print-sheet print-fill" aria-label="Hoja de llenado">
      <h2>Clase demo: hoja de llenado</h2>
      <p>
        Ticket <b>{DEMO_TICKET_ID}</b> · {DEMO_TICKET.topic} · {DEMO_CLASS.name}. Llenar las tiras N.º {rows[0]?.seat} a{' '}
        {rows[rows.length - 1]?.seat} con lo que dice su fila: cada valor en su casillero, con el instrumento de la fila.
        «(en blanco)»: dejar el casillero vacío, sin ninguna marca. Los N.º {absent} no entregan: no tienen tira.
      </p>
      <table>
        <thead>
          <tr>
            <th>N.º</th>
            <th>Nombre</th>
            {DEMO_TICKET.questions.map((q) => (
              <th key={q.n}>P{q.n}<small>{q.prompt}</small></th>
            ))}
            <th>Instrumento</th>
            <th>Grupo esperado</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.seat}>
              <td>{r.seat}</td>
              <td>{r.name}</td>
              {r.cells.map((cell, i) => (
                <td key={i} className={cell === '(en blanco)' ? 'print-fill-blank' : 'print-fill-value'}>{cell}</td>
              ))}
              <td>{r.instrument}</td>
              <td>{r.group}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Grupo esperado: el que tiene que dar el diagnóstico si cada casillero se lee como dice la fila. Los errores del ticket:</p>
      <ul>
        {DEMO_TICKET.misconceptions.map((m) => <li key={m.id}><b>{m.id}</b>: {m.name}</li>)}
      </ul>
      <p>Después: fotografiar cada tira con el iPhone y con el Moto, con buena luz.</p>
    </section>
  );
}

export function PrintLab() {
  const [source, setSource] = useState<Source>('manual');
  const [ticketId, setTicketId] = useState('TEST0001');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('6');
  const [title, setTitle] = useState('Prueba de lectura');
  const [className, setClassName] = useState('5.º B');
  const [count, setCount] = useState<number>(LAYOUT_T1.maxBoxes);
  const [questions, setQuestions] = useState(SAMPLE);

  const result = useMemo(() => {
    try {
      const sheet = { ticketId, from: Number(from), to: Number(to), title, className, questions: questions.slice(0, count) };
      const slips = source === 'setB' ? SET_B : source === 'demo' ? DEMO : manualSlips(sheet);
      return { pages: slipPages(slips, qrMatrix), error: null };
    } catch (e) {
      return { pages: [], error: e instanceof Error ? e.message : String(e) };
    }
  }, [source, ticketId, from, to, title, className, count, questions]);
  const fillSheet = source === 'demo' && result.pages.length > 0;

  const setQuestion = (i: number, value: string) => setQuestions((qs) => qs.map((q, j) => (j === i ? value : q)));

  return (
    <>
      <main className="print-screen">
        <h1>Imprimir tiras</h1>
        <form onSubmit={(e) => e.preventDefault()}>
          <label>Tiras
            <select value={source} onChange={(e) => setSource(e.target.value as Source)}>
              <option value="manual">a mano</option>
              <option value="setB">Conjunto B</option>
              <option value="demo">Clase demo</option>
            </select>
          </label>
          {source === 'setB' && (
            <p>
              Conjunto B: {SET_B.length} tiras del ticket <code>{setBProtocol.ticketId}</code>, de{' '}
              <code>eval/sets/B/protocol.json</code>. El encabezado dice instrumento y estilo; cada línea, el tipo y qué
              escribir en su casillero.
            </p>
          )}
          {source === 'demo' && (
            <p>
              Clase demo: {DEMO.length} tiras del ticket <code>{DEMO_TICKET_ID}</code> ({DEMO_CLASS.name}), en inglés, con
              nombre y enunciados, y al final la hoja de llenado de <code>eval/sets/D/protocol.json</code>. Los N.º{' '}
              {DEMO_ABSENT.join(' y ')} no entregan.
            </p>
          )}
          <fieldset hidden={source !== 'manual'} style={{ border: 0, margin: 0, padding: 0 }}>
            <label>Ticket <input value={ticketId} onChange={(e) => setTicketId(e.target.value)} /></label>
            <label>Desde N.º <input type="number" min={1} max={99} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>Hasta N.º <input type="number" min={1} max={99} value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <label>Título <input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label>Curso <input value={className} onChange={(e) => setClassName(e.target.value)} /></label>
            <label>Preguntas
              <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {COUNTS.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            {questions.slice(0, count).map((q, i) => (
              <label key={i}>{i + 1}) <input value={q} onChange={(e) => setQuestion(i, e.target.value)} /></label>
            ))}
          </fieldset>
        </form>
        {result.error && <p role="alert">{result.error}</p>}
        <p>{result.pages.length + (fillSheet ? 1 : 0)} hoja(s). Imprimir en A4, escala 100 %, sin márgenes.</p>
        <button type="button" onClick={() => window.print()} disabled={result.pages.length === 0}>Imprimir</button>
      </main>
      <div className="print-sheets">
        {/* Solo entra la salida de renderPageSvg, que escapa todo el contenido; nada más se inyecta acá. */}
        {result.pages.map((svg, i) => <div key={i} className="print-sheet" dangerouslySetInnerHTML={{ __html: svg }} />)}
        {fillSheet && <DemoFillSheet rows={DEMO_ROWS} />}
      </div>
    </>
  );
}

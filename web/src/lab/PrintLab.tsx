import { useMemo, useState } from 'react';
import { LAYOUT_T1, type SlipContent } from '@tiza/shared';
import setBProtocol from '../../../eval/sets/B/protocol.json';
import { setBSlips, slipPages } from './printPages';
import { qrMatrix } from './qr';
import './PrintLab.css';

// renderSlipSvg acepta de 3 a maxBoxes preguntas.
const MIN_QUESTIONS = 3;
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - MIN_QUESTIONS + 1 }, (_, i) => MIN_QUESTIONS + i);
const SAMPLE = ['3 + 4 =', '12 - 5 =', '6 x 7 =', '1/2 + 1/4 =', '0,5 + 0,25 ='];
const SET_B = setBSlips(setBProtocol);

type Source = 'manual' | 'setB';
interface Sheet { ticketId: string; from: number; to: number; title: string; className: string; questions: string[] }

/** Una tira por número de lista, de `from` a `to`, todas con el mismo contenido. */
function manualSlips(s: Sheet): SlipContent[] {
  const slips: SlipContent[] = [];
  for (let seat = s.from; seat <= s.to; seat++) {
    slips.push({ ticketId: s.ticketId, seat, title: s.title, className: s.className, studentLabel: null, questions: s.questions });
  }
  return slips;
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
      return { pages: slipPages(source === 'setB' ? SET_B : manualSlips(sheet), qrMatrix), error: null };
    } catch (e) {
      return { pages: [], error: e instanceof Error ? e.message : String(e) };
    }
  }, [source, ticketId, from, to, title, className, count, questions]);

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
            </select>
          </label>
          {source === 'setB' && (
            <p>
              Conjunto B: {SET_B.length} tiras del ticket <code>{setBProtocol.ticketId}</code>, de{' '}
              <code>eval/sets/B/protocol.json</code>. El encabezado dice instrumento y estilo; cada línea, el tipo y qué
              escribir en su casillero.
            </p>
          )}
          <fieldset hidden={source === 'setB'} style={{ border: 0, margin: 0, padding: 0 }}>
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
        <p>{result.pages.length} hoja(s). Imprimir en A4, escala 100 %, sin márgenes.</p>
        <button type="button" onClick={() => window.print()} disabled={result.pages.length === 0}>Imprimir</button>
      </main>
      <div className="print-sheets">
        {/* Solo entra la salida de renderPageSvg, que escapa todo el contenido; nada más se inyecta acá. */}
        {result.pages.map((svg, i) => <div key={i} className="print-sheet" dangerouslySetInnerHTML={{ __html: svg }} />)}
      </div>
    </>
  );
}

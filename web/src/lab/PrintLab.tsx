import { useMemo, useState } from 'react';
import { LAYOUT_T1, QUESTIONS_PER_TICKET, type SlipContent } from '@tiza/shared';
import setBProtocol from '../../../eval/sets/B/protocol.json';
import demoProtocol from '../../../eval/sets/D/protocol.json';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../demo/demoTicket';
import { demoFillRows, demoSlips, setBSlips, slipPages, type DemoFillRow } from './printPages';
import { qrMatrix } from '../imaging/qrMatrix';
import './PrintLab.css';

// renderSlipSvg accepts from QUESTIONS_PER_TICKET.min to maxBoxes questions.
const COUNTS = Array.from({ length: LAYOUT_T1.maxBoxes - QUESTIONS_PER_TICKET.min + 1 }, (_, i) => QUESTIONS_PER_TICKET.min + i);
const SAMPLE = ['3 + 4 =', '12 - 5 =', '6 x 7 =', '1/2 + 1/4 =', '0,5 + 0,25 ='];
const SET_B = setBSlips(setBProtocol);
const DEMO = demoSlips(demoProtocol);
const DEMO_ROWS = demoFillRows(demoProtocol);
/** The students of the demo class without a slip in the protocol: they do not hand in. */
const DEMO_ABSENT = Object.keys(DEMO_CLASS.names).map(Number).filter((seat) => !demoProtocol.slips.some((s) => s.seat === seat));

type Source = 'manual' | 'setB' | 'demo';
interface Sheet { ticketId: string; from: number; to: number; title: string; className: string; questions: string[] }

/** One slip per seat number, from `from` to `to`, all with the same content. */
function manualSlips(s: Sheet): SlipContent[] {
  const slips: SlipContent[] = [];
  for (let seat = s.from; seat <= s.to; seat++) {
    slips.push({ ticketId: s.ticketId, seat, title: s.title, className: s.className, studentLabel: null, questions: s.questions, language: 'es' });
  }
  return slips;
}

/** The last sheet of "Demo class": what to write on each slip. It is for Emanuel; like the slips, it is in English. */
function DemoFillSheet({ rows }: { rows: DemoFillRow[] }) {
  const absent = DEMO_ABSENT.map((seat) => `${seat} (${DEMO_CLASS.names[seat]})`).join(' and ');
  return (
    <section className="print-sheet print-fill" aria-label="Fill sheet">
      <h2>Demo class: fill sheet</h2>
      <p>
        Ticket <b>{DEMO_TICKET_ID}</b> · {DEMO_TICKET.topic} · {DEMO_CLASS.name}. Fill slips No. {rows[0]?.seat} to{' '}
        {rows[rows.length - 1]?.seat} with what their row says: each value in its box, with the instrument of the row.
        "(blank)": leave the box empty, without any mark. Seats {absent} do not hand in: they have no slip.
      </p>
      <table>
        <thead>
          <tr>
            <th>No.</th>
            <th>Name</th>
            {DEMO_TICKET.questions.map((q) => (
              <th key={q.n}>P{q.n}<small>{q.prompt}</small></th>
            ))}
            <th>Instrument</th>
            <th>Expected group</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.seat}>
              <td>{r.seat}</td>
              <td>{r.name}</td>
              {r.cells.map((cell, i) => (
                <td key={i} className={cell === '(blank)' ? 'print-fill-blank' : 'print-fill-value'}>{cell}</td>
              ))}
              <td>{r.instrument}</td>
              <td>{r.group}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Expected group: the one the diagnosis has to give if each box is read as its row says. The mistakes of the ticket:</p>
      <ul>
        {DEMO_TICKET.misconceptions.map((m) => <li key={m.id}><b>{m.id}</b>: {m.name}</li>)}
      </ul>
      <p>Afterwards: photograph each slip with the iPhone and with the Moto, in good light.</p>
    </section>
  );
}

export function PrintLab() {
  const [source, setSource] = useState<Source>('manual');
  const [ticketId, setTicketId] = useState('TEST0001');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('6');
  const [title, setTitle] = useState('Reading test');
  const [className, setClassName] = useState('Grade 5 B');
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
        <h1>Print slips</h1>
        <form onSubmit={(e) => e.preventDefault()}>
          <label>Slips
            <select value={source} onChange={(e) => setSource(e.target.value as Source)}>
              <option value="manual">manual</option>
              <option value="setB">Set B</option>
              <option value="demo">Demo class</option>
            </select>
          </label>
          {source === 'setB' && (
            <p>
              Set B: {SET_B.length} slips of ticket <code>{setBProtocol.ticketId}</code>, from{' '}
              <code>eval/sets/B/protocol.json</code>. The header says instrument and style; each line, the type and what
              to write in its box.
            </p>
          )}
          {source === 'demo' && (
            <p>
              Demo class: {DEMO.length} slips of ticket <code>{DEMO_TICKET_ID}</code> ({DEMO_CLASS.name}), in English, with
              name and prompts, and at the end the fill sheet from <code>eval/sets/D/protocol.json</code>. Seats{' '}
              {DEMO_ABSENT.join(' and ')} do not hand in.
            </p>
          )}
          <fieldset hidden={source !== 'manual'} style={{ border: 0, margin: 0, padding: 0 }}>
            <label>Ticket <input value={ticketId} onChange={(e) => setTicketId(e.target.value)} /></label>
            <label>From No. <input type="number" min={1} max={99} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>To No. <input type="number" min={1} max={99} value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <label>Title <input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <label>Class <input value={className} onChange={(e) => setClassName(e.target.value)} /></label>
            <label>Questions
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
        <p>{result.pages.length + (fillSheet ? 1 : 0)} sheet(s). Print on A4, scale 100 %, no margins.</p>
        <button type="button" onClick={() => window.print()} disabled={result.pages.length === 0}>Print</button>
      </main>
      <div className="print-sheets">
        {/* Only the output of renderPageSvg goes in, which escapes all the content; nothing else is injected here. */}
        {result.pages.map((svg, i) => <div key={i} className="print-sheet" dangerouslySetInnerHTML={{ __html: svg }} />)}
        {fillSheet && <DemoFillSheet rows={DEMO_ROWS} />}
      </div>
    </>
  );
}

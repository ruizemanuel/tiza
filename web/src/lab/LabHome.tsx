import { Link } from 'react-router';

/** Índice de las páginas internas. */
export function LabHome() {
  return (
    <main>
      <h1>Tiza · laboratorio</h1>
      <ul>
        <li><Link to="/lab/print">Imprimir tiras</Link></li>
      </ul>
    </main>
  );
}

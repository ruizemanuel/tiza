import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { isChunkLoadError } from './chunkLoadError';
import { Banner } from './components/ui';

/** El aviso que ocupa el lugar de la página: de la versión nueva, o de una falla cualquiera, con Recargar a mano. */
function BoundaryNotice({ chunk }: { chunk: boolean }) {
  const t = useT();
  return (
    <Banner tone={chunk ? 'warning' : 'error'} alert action={{ label: t('shell.updateReload'), onClick: () => window.location.reload() }}>
      {t(chunk ? 'shell.chunkError' : 'shell.pageError')}
    </Banner>
  );
}

interface State {
  failed: boolean;
  chunk: boolean;
}

/**
 * Atrapa lo que falla al cargar o dibujar una página perezosa. Si es la carga de su código, el aviso dice que Tiza se
 * actualizó en otra pestaña; si es otro error, que la página no se pudo mostrar (y el detalle va a la consola). En los
 * dos casos hay un botón Recargar y nada se recarga solo. Solo cambia el lugar de la página: el marco, sus avisos y el
 * motor de lectura siguen montados. Quien la usa le pone `key` (la ruta): al navegar a otra, la falla de una página no
 * sigue en la siguiente.
 */
export class PageBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false, chunk: false };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, chunk: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('No se pudo mostrar la página', error, info.componentStack);
  }

  render() {
    return this.state.failed ? <BoundaryNotice chunk={this.state.chunk} /> : this.props.children;
  }
}

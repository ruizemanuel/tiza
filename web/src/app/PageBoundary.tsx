import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { isChunkLoadError } from './chunkLoadError';
import { Banner } from './components/ui';

/** The notice that takes the page's place: for a new version, or for any other failure, with a manual Reload. */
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
 * Catches what fails when loading or drawing a lazy page. If it is the loading of its code, the notice says Tiza was
 * updated in another tab; if it is another error, that the page could not be shown (and the detail goes to the
 * console). In both cases there is a Reload button and nothing reloads by itself. It only replaces the page's place:
 * the frame, its notices and the reading engine stay mounted. Whoever uses it gives it a `key` (the route): when
 * navigating to another one, one page's failure does not carry over to the next.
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

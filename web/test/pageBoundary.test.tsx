// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { I18nProvider } from '../src/i18n/i18n';
import type { Lang } from '../src/i18n/strings';
import { isChunkLoadError } from '../src/app/chunkLoadError';
import { PageBoundary } from '../src/app/PageBoundary';

/*
 * El aviso que ocupa el lugar de una página perezosa que no llegó o que falló al dibujarse. Con el marco simulado por
 * un hermano de la barrera, para ver que nada más se desmonta.
 */

/** Una página que falla al dibujarse con el error dado. */
function Broken({ error }: { error: unknown }): never {
  throw error;
}

/** Un campo del marco con su propio estado: si se desmontara, perdería lo escrito. */
function Draft() {
  const [text, setText] = useState('');
  return <input aria-label="borrador" value={text} onChange={(e) => setText(e.target.value)} />;
}

function Harness({ error, lang = 'en' }: { error: unknown; lang?: Lang }) {
  const [key, setKey] = useState('/a');
  return (
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <header>marco</header>
      <Draft />
      <button type="button" onClick={() => setKey('/b')}>
        ir a /b
      </button>
      <PageBoundary key={key}>{key === '/a' ? <Broken error={error} /> : <p>página buena</p>}</PageBoundary>
    </I18nProvider>
  );
}

let consoleError: MockInstance<typeof console.error>;
let reload: MockInstance<typeof window.location.reload>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  reload.mockRestore();
});

describe('isChunkLoadError', () => {
  it('reconoce el texto de cada navegador y el de Vite, y nada más', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://tiza.web.app/assets/Read-abc.js',
      'error loading dynamically imported module: https://tiza.web.app/assets/Read-abc.js',
      'Importing a module script failed.',
      'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
      'Unable to preload CSS for /assets/Read-abc.css',
    ]) {
      expect(isChunkLoadError(new TypeError(message)), message).toBe(true);
    }
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(new TypeError('x is not a function'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe('PageBoundary', () => {
  it('una carga de código fallida: "Tiza se actualizó en otra pestaña", con Recargar a mano, y el marco sigue', () => {
    render(<Harness error={new TypeError('Failed to fetch dynamically imported module: /assets/Read-old.js')} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Tiza was updated in another tab. Reload to continue.');
    expect(screen.getByText('marco')).toBeTruthy();
    // Nada se recarga solo.
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    // El detalle va a la consola.
    expect(consoleError.mock.calls.some((call) => String(call[0]).includes('No se pudo mostrar la página'))).toBe(true);
  });

  it('en español', () => {
    render(<Harness lang="es" error={new TypeError('error loading dynamically imported module')} />);
    expect(screen.getByRole('alert').textContent).toContain('Tiza se actualizó en otra pestaña. Recargá para seguir.');
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('cualquier otro error: "No se pudo mostrar esta página" con el mismo botón, y el detalle en la consola', () => {
    const error = new Error('Cannot read properties of undefined');
    render(<Harness error={error} />);
    expect(screen.getByRole('alert').textContent).toContain('This page could not be shown.');
    expect(screen.queryByText(/another tab/)).toBeNull();
    expect(screen.getByText('marco')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls.some((call) => call.includes(error))).toBe(true);
  });

  it('lo que está fuera de la barrera no se desmonta: lo escrito en un campo del marco sigue', () => {
    render(<Harness error={new Error('boom')} />);
    fireEvent.change(screen.getByLabelText('borrador'), { target: { value: 'una captura a medias' } });
    expect((screen.getByLabelText('borrador') as HTMLInputElement).value).toBe('una captura a medias');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('borrador') as HTMLInputElement).value).toBe('una captura a medias');
  });

  it('al navegar a otra ruta, el aviso se va y la página nueva se dibuja', () => {
    render(<Harness error={new Error('boom')} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByText('ir a /b'));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('página buena')).toBeTruthy();
  });
});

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
 * The notice that takes the place of a lazy page that did not arrive or that failed to render. With the shell simulated
 * by a sibling of the boundary, to see that nothing else unmounts.
 */

/** A page that fails to render with the given error. */
function Broken({ error }: { error: unknown }): never {
  throw error;
}

/** A shell field with its own state: if it were unmounted, it would lose what was typed. */
function Draft() {
  const [text, setText] = useState('');
  return <input aria-label="draft" value={text} onChange={(e) => setText(e.target.value)} />;
}

function Harness({ error, lang = 'en' }: { error: unknown; lang?: Lang }) {
  const [key, setKey] = useState('/a');
  return (
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <header>shell</header>
      <Draft />
      <button type="button" onClick={() => setKey('/b')}>
        go to /b
      </button>
      <PageBoundary key={key}>{key === '/a' ? <Broken error={error} /> : <p>good page</p>}</PageBoundary>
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
  it('recognizes the text of each browser and the one from Vite, and nothing else', () => {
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
  it('a failed code load: "Tiza was updated in another tab", with Reload by hand, and the shell stays', () => {
    render(<Harness error={new TypeError('Failed to fetch dynamically imported module: /assets/Read-old.js')} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Tiza was updated in another tab. Reload to continue.');
    expect(screen.getByText('shell')).toBeTruthy();
    // Nothing reloads by itself.
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    // The detail goes to the console.
    expect(consoleError.mock.calls.some((call) => String(call[0]).includes('could not show the page'))).toBe(true);
  });

  it('in Spanish', () => {
    render(<Harness lang="es" error={new TypeError('error loading dynamically imported module')} />);
    expect(screen.getByRole('alert').textContent).toContain('Tiza se actualizó en otra pestaña. Recargá para seguir.');
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('any other error: "This page could not be shown." with the same button, and the detail in the console', () => {
    const error = new Error('Cannot read properties of undefined');
    render(<Harness error={error} />);
    expect(screen.getByRole('alert').textContent).toContain('This page could not be shown.');
    expect(screen.queryByText(/another tab/)).toBeNull();
    expect(screen.getByText('shell')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls.some((call) => call.includes(error))).toBe(true);
  });

  it('what is outside the boundary does not unmount: what was typed in a shell field stays', () => {
    render(<Harness error={new Error('boom')} />);
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'a half-done capture' } });
    expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('a half-done capture');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('a half-done capture');
  });

  it('when navigating to another route, the notice goes away and the new page renders', () => {
    render(<Harness error={new Error('boom')} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByText('go to /b'));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('good page')).toBeTruthy();
  });
});

// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceBadge } from '../src/app/components/SourceBadge';
import { I18nProvider } from '../src/i18n/i18n';
import type { Lang } from '../src/i18n/strings';

afterEach(cleanup);

type Source = 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED';

function renderBadge(lang: Lang, source: Source, model?: string) {
  render(
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <SourceBadge source={source} task="read" model={model} />
    </I18nProvider>,
  );
  return screen.getByRole('button');
}

const LABELS: Record<Lang, Record<Source, string>> = {
  en: { ON_DEVICE: 'On this device', IN_CLOUD: 'In the cloud', RECORDED: 'Recorded reading' },
  es: { ON_DEVICE: 'En este dispositivo', IN_CLOUD: 'En la nube', RECORDED: 'Lectura grabada' },
};

describe('SourceBadge', () => {
  for (const lang of ['en', 'es'] as const) {
    for (const source of ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'] as const) {
      it(`${lang}, ${source}: muestra "${LABELS[lang][source]}"`, () => {
        expect(renderBadge(lang, source).textContent).toContain(LABELS[lang][source]);
      });
    }
  }

  it('la explicación aparece recién al tocarla, y dice qué se envió en una lectura', () => {
    const badge = renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite');
    expect(screen.queryByText(/without questions/)).toBeNull();
    expect(badge.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(badge);

    expect(badge.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/without questions/)).toBeTruthy();
    expect(screen.getByText('gemini-3.5-flash-lite')).toBeTruthy();
  });

  it('en español, al tocarla dice "sin enunciados"', () => {
    fireEvent.click(renderBadge('es', 'ON_DEVICE'));
    expect(screen.getByText(/sin enunciados/)).toBeTruthy();
  });

  it('una lectura grabada no dice que se enviaron casilleros', () => {
    fireEvent.click(renderBadge('en', 'RECORDED'));
    expect(screen.queryByText(/without questions/)).toBeNull();
    expect(screen.getByText(/nothing was sent/)).toBeTruthy();
  });

  it('en el dispositivo no muestra modelo', () => {
    fireEvent.click(renderBadge('en', 'ON_DEVICE', 'gemini-3.5-flash-lite'));
    expect(screen.queryByText('gemini-3.5-flash-lite')).toBeNull();
  });

  it('al tocarla de nuevo se cierra', () => {
    const badge = renderBadge('es', 'IN_CLOUD');
    fireEvent.click(badge);
    fireEvent.click(badge);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/sin enunciados/)).toBeNull();
  });
});

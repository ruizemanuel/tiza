// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceBadge } from '../src/app/components/SourceBadge';
import type { SourceTask } from '../src/app/components/SourceBadge';
import { I18nProvider } from '../src/i18n/i18n';
import type { Lang } from '../src/i18n/strings';

afterEach(cleanup);

type Source = 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED';

function renderBadge(lang: Lang, source: Source, model?: string, task: SourceTask = 'read') {
  render(
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <SourceBadge source={source} task={task} model={model} />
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

  it('un ticket generado da como motivo que escribir un ticket siempre usa la nube, con lo que se envió y el modelo', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'generate'));
    expect(screen.getByText('Writing a ticket always uses a cloud model')).toBeTruthy();
    expect(screen.queryByText(/There is no local model/)).toBeNull();
    expect(screen.getByText('the topic, the grade and the language')).toBeTruthy();
    expect(screen.getByText('gemini-3.5-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'generate'));
    expect(screen.getByText('Escribir un ticket siempre usa un modelo en la nube')).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
  });

  it('una clasificación da como motivo que clasificar siempre usa la nube, con lo que se envió y el modelo', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'classify'));
    expect(screen.getByText('Classifying answers always uses a cloud model')).toBeTruthy();
    expect(screen.queryByText(/There is no local model/)).toBeNull();
    expect(screen.getByText('the questions with their correct answers, the errors of the ticket and the unforeseen answers as text, without numbers or names')).toBeTruthy();
    expect(screen.getByText('gemini-3.1-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'classify'));
    expect(screen.getByText('Clasificar respuestas siempre usa un modelo en la nube')).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
    expect(screen.getByText('las preguntas con su respuesta correcta, los errores del ticket y las respuestas imprevistas como texto, sin números ni nombres')).toBeTruthy();
  });

  it('una lectura en la nube conserva su motivo', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'read'));
    expect(screen.getByText('There is no local model, or you chose the cloud')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('No hay modelo local, o elegiste la nube')).toBeTruthy();
  });

  it('al tocarla de nuevo se cierra', () => {
    const badge = renderBadge('es', 'IN_CLOUD');
    fireEvent.click(badge);
    fireEvent.click(badge);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/sin enunciados/)).toBeNull();
  });
});

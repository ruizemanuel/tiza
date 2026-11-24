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
  en: { ON_DEVICE: 'On a device', IN_CLOUD: 'In the cloud', RECORDED: 'Recorded reading' },
  es: { ON_DEVICE: 'En un dispositivo', IN_CLOUD: 'En la nube', RECORDED: 'Lectura grabada' },
};

describe('SourceBadge', () => {
  for (const lang of ['en', 'es'] as const) {
    for (const source of ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'] as const) {
      it(`${lang}, ${source}: shows "${LABELS[lang][source]}"`, () => {
        expect(renderBadge(lang, source).textContent).toContain(LABELS[lang][source]);
      });
    }
  }

  it('the explanation appears only when tapped, and says what was sent in a reading', () => {
    const badge = renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite');
    expect(screen.queryByText(/without questions/)).toBeNull();
    expect(badge.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(badge);

    expect(badge.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/without questions/)).toBeTruthy();
    expect(screen.getByText('gemini-3.5-flash-lite')).toBeTruthy();
  });

  it('in Spanish, when tapped it says "sin enunciados"', () => {
    fireEvent.click(renderBadge('es', 'IN_CLOUD'));
    expect(screen.getByText(/sin enunciados/)).toBeTruthy();
  });

  it('a cloud reading says that no seat numbers or names were sent', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('only the answer boxes, without questions, QR codes, seat numbers or names')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('solo los casilleros, sin enunciados, QR, números de lista ni nombres')).toBeTruthy();
  });

  it('a reading on the device: true on any device that shows it, and nothing went to a cloud model (M2)', () => {
    const badge = renderBadge('en', 'ON_DEVICE', undefined, 'read');
    expect(badge.textContent).toBe('On a device');
    fireEvent.click(badge);
    expect(screen.getByText('Gemini Nano read it on one of your devices')).toBeTruthy();
    expect(screen.getByText('nothing went to a cloud model: Gemini Nano read the answer boxes on that device')).toBeTruthy();
    expect(screen.queryByText(/in this browser/)).toBeNull();
    expect(screen.queryByText(/this device/)).toBeNull();
    expect(screen.queryByText(/only the answer boxes/)).toBeNull();
    cleanup();
    const insignia = renderBadge('es', 'ON_DEVICE', undefined, 'read');
    expect(insignia.textContent).toBe('En un dispositivo');
    fireEvent.click(insignia);
    expect(screen.getByText('Gemini Nano lo leyó en uno de tus dispositivos')).toBeTruthy();
    expect(screen.getByText('nada fue a un modelo en la nube: Gemini Nano leyó los casilleros en ese dispositivo')).toBeTruthy();
    expect(screen.queryByText(/este dispositivo/)).toBeNull();
  });

  // A saved note shows on all the teacher's devices: the one written on the iPhone shows on the computer, so neither
  // the label nor the detail says "this device" (Emanuel's decision, 23 Nov).
  it('a note written on the device says "On a device" and "on one of your devices", true on any device that shows it', () => {
    const badge = renderBadge('en', 'ON_DEVICE', undefined, 'note');
    expect(badge.textContent).toBe('On a device');
    fireEvent.click(badge);
    expect(screen.getByText('A note with the name of a student is written only on one of your devices, never in the cloud')).toBeTruthy();
    expect(screen.getByText('nothing: it was written on one of your devices')).toBeTruthy();
    expect(screen.queryByText(/this device/)).toBeNull();
    cleanup();
    const insignia = renderBadge('es', 'ON_DEVICE', undefined, 'note');
    expect(insignia.textContent).toBe('En un dispositivo');
    fireEvent.click(insignia);
    expect(screen.getByText('Una nota con el nombre de un alumno se escribe solo en uno de tus dispositivos, nunca en la nube')).toBeTruthy();
    expect(screen.getByText('nada: se escribió en uno de tus dispositivos')).toBeTruthy();
    expect(screen.queryByText(/este dispositivo/)).toBeNull();
  });

  it('a recorded reading does not say that boxes were sent', () => {
    fireEvent.click(renderBadge('en', 'RECORDED'));
    expect(screen.queryByText(/without questions/)).toBeNull();
    expect(screen.getByText(/nothing was sent/)).toBeTruthy();
  });

  it('on the device it shows no model', () => {
    fireEvent.click(renderBadge('en', 'ON_DEVICE', 'gemini-3.5-flash-lite'));
    expect(screen.queryByText('gemini-3.5-flash-lite')).toBeNull();
  });

  it('a generated ticket gives as its reason that writing a ticket always uses the cloud, with what was sent and the model', () => {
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

  it('a classification gives as its reason that classifying always uses the cloud, with what was sent and the model', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'classify'));
    expect(screen.getByText('Classifying answers always uses a cloud model')).toBeTruthy();
    expect(screen.queryByText(/There is no local model/)).toBeNull();
    expect(screen.getByText('the questions with their correct answers, the errors of the ticket and the unforeseen answers as text, without seat numbers or names')).toBeTruthy();
    expect(screen.getByText('gemini-3.1-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'classify'));
    expect(screen.getByText('Clasificar respuestas siempre usa un modelo en la nube')).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
    expect(screen.getByText('las preguntas con su respuesta correcta, los errores del ticket y las respuestas imprevistas como texto, sin números de lista ni nombres')).toBeTruthy();
  });

  it('a cloud reading keeps its reason', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'read'));
    expect(screen.getByText('There is no local model, or you chose the cloud')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('No hay modelo local, o elegiste la nube')).toBeTruthy();
  });

  // None of these tasks can say "There is no local model, or you chose the cloud": that reason belongs to the readings.
  it.each([
    ['plan', 'IN_CLOUD', 'Writing a reteach plan always uses a cloud model', 'Escribir un plan de refuerzo siempre usa un modelo en la nube'],
    [
      'template',
      'IN_CLOUD',
      'Templates are always written by a cloud model, without names; the names are filled in on this device',
      'Las plantillas siempre las escribe un modelo en la nube, sin nombres; los nombres se completan en este dispositivo',
    ],
    [
      'note',
      'ON_DEVICE',
      'A note with the name of a student is written only on one of your devices, never in the cloud',
      'Una nota con el nombre de un alumno se escribe solo en uno de tus dispositivos, nunca en la nube',
    ],
    ['message', 'ON_DEVICE', 'Gemini Nano was available in this browser, so the message was written here', 'Gemini Nano estaba disponible en este navegador, así que el mensaje se escribió acá'],
    [
      'message',
      'IN_CLOUD',
      'Gemini Nano was not available in this browser, so the message was written in the cloud',
      'Gemini Nano no estaba disponible en este navegador, así que el mensaje se escribió en la nube',
    ],
  ] as const)('%s by %s gives a true reason for its task', (task, source, en, es) => {
    fireEvent.click(renderBadge('en', source, 'gemini-3.5-flash-lite', task));
    expect(screen.getByText(en)).toBeTruthy();
    expect(screen.queryByText(/There is no local model/)).toBeNull();
    cleanup();
    fireEvent.click(renderBadge('es', source, 'gemini-3.5-flash-lite', task));
    expect(screen.getByText(es)).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
  });

  it('the class message in the cloud shows its model; written on the device, it does not', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'message'));
    expect(screen.getByText('gemini-3.1-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('en', 'ON_DEVICE', 'gemini-3.1-flash-lite', 'message'));
    expect(screen.queryByText('gemini-3.1-flash-lite')).toBeNull();
  });

  it('the class message written on the device says that nothing left; in the cloud, that a summary without names left', () => {
    fireEvent.click(renderBadge('en', 'ON_DEVICE', undefined, 'message'));
    expect(screen.getByText('nothing left this device: it was written here')).toBeTruthy();
    expect(screen.queryByText('a summary of the class, without names')).toBeNull();
    cleanup();
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'message'));
    expect(screen.getByText('a summary of the class, without names')).toBeTruthy();
    expect(screen.queryByText(/nothing left this device/)).toBeNull();
    cleanup();
    fireEvent.click(renderBadge('es', 'ON_DEVICE', undefined, 'message'));
    expect(screen.getByText('no salió nada de este dispositivo: se escribió acá')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'message'));
    expect(screen.getByText('un resumen del curso, sin nombres')).toBeTruthy();
  });

  it('a template says what was sent: the kind of group, its error and the number of questions, without names', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', undefined, 'template'));
    expect(screen.getByText('the kind of group, its error if it has one, and the number of questions, without names')).toBeTruthy();
  });

  it('tapping it again closes it', () => {
    const badge = renderBadge('es', 'IN_CLOUD');
    fireEvent.click(badge);
    fireEvent.click(badge);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/sin enunciados/)).toBeNull();
  });
});

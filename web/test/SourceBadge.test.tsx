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
    fireEvent.click(renderBadge('es', 'IN_CLOUD'));
    expect(screen.getByText(/sin enunciados/)).toBeTruthy();
  });

  it('una lectura en la nube dice que no se enviaron números de lista ni nombres', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('only the answer boxes, without questions, QR codes, seat numbers or names')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('solo los casilleros, sin enunciados, QR, números de lista ni nombres')).toBeTruthy();
  });

  it('una lectura en el dispositivo: verdadera en cualquier equipo que la muestre, y nada fue a un modelo en la nube (M2)', () => {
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

  // Una nota guardada se ve en todos los equipos del docente: la escrita en el iPhone se ve en la compu, así que ni la
  // etiqueta ni el detalle dicen "este dispositivo" (decisión de Emanuel, 23 nov).
  it('una nota escrita en el dispositivo dice "En un dispositivo" y "en uno de tus dispositivos", verdadero en cualquier equipo que la muestre', () => {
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
    expect(screen.getByText('the questions with their correct answers, the errors of the ticket and the unforeseen answers as text, without seat numbers or names')).toBeTruthy();
    expect(screen.getByText('gemini-3.1-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'classify'));
    expect(screen.getByText('Clasificar respuestas siempre usa un modelo en la nube')).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
    expect(screen.getByText('las preguntas con su respuesta correcta, los errores del ticket y las respuestas imprevistas como texto, sin números de lista ni nombres')).toBeTruthy();
  });

  it('una lectura en la nube conserva su motivo', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.5-flash-lite', 'read'));
    expect(screen.getByText('There is no local model, or you chose the cloud')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('es', 'IN_CLOUD', undefined, 'read'));
    expect(screen.getByText('No hay modelo local, o elegiste la nube')).toBeTruthy();
  });

  // Ninguna de estas tareas puede decir "no hay modelo local, o elegiste la nube": ese motivo es de las lecturas.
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
  ] as const)('%s por %s da un motivo verdadero para su tarea', (task, source, en, es) => {
    fireEvent.click(renderBadge('en', source, 'gemini-3.5-flash-lite', task));
    expect(screen.getByText(en)).toBeTruthy();
    expect(screen.queryByText(/There is no local model/)).toBeNull();
    cleanup();
    fireEvent.click(renderBadge('es', source, 'gemini-3.5-flash-lite', task));
    expect(screen.getByText(es)).toBeTruthy();
    expect(screen.queryByText(/No hay modelo local/)).toBeNull();
  });

  it('el mensaje del curso en la nube muestra su modelo; escrito en el dispositivo, no', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', 'gemini-3.1-flash-lite', 'message'));
    expect(screen.getByText('gemini-3.1-flash-lite')).toBeTruthy();
    cleanup();
    fireEvent.click(renderBadge('en', 'ON_DEVICE', 'gemini-3.1-flash-lite', 'message'));
    expect(screen.queryByText('gemini-3.1-flash-lite')).toBeNull();
  });

  it('el mensaje del curso escrito en el dispositivo dice que no salió nada; en la nube, que salió un resumen sin nombres', () => {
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

  it('una plantilla dice qué se envió: el tipo de grupo, su error y la cantidad de preguntas, sin nombres', () => {
    fireEvent.click(renderBadge('en', 'IN_CLOUD', undefined, 'template'));
    expect(screen.getByText('the kind of group, its error if it has one, and the number of questions, without names')).toBeTruthy();
  });

  it('al tocarla de nuevo se cierra', () => {
    const badge = renderBadge('es', 'IN_CLOUD');
    fireEvent.click(badge);
    fireEvent.click(badge);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/sin enunciados/)).toBeNull();
  });
});

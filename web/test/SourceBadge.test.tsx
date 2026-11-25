// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ON_DEVICE_MODEL } from '@tiza/shared';
import type { Reading } from '@tiza/shared';
import { SourceBadge, SourceBadges } from '../src/app/components/SourceBadge';
import type { SourceTask } from '../src/app/components/SourceBadge';
import { I18nProvider } from '../src/i18n/i18n';
import type { Lang } from '../src/i18n/strings';
import { boxSources, slipSources } from '../src/reading/boxStates';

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

  // The slip of the demo video (25 Nov): read with the local recipe, a disputed box went to the cloud arbiter. Its cloud
  // badge said "There is no local model, or you chose the cloud", false there: a device had read it too.
  describe('a reading with both sources', () => {
    const M35 = 'gemini-3.5-flash-lite';
    const WITH_DEVICE = {
      en: 'One of your devices read it too; a cloud model added a reading of its own',
      es: 'Uno de tus dispositivos también lo leyó; un modelo en la nube agregó una lectura propia',
    };
    const NO_LOCAL = { en: 'There is no local model, or you chose the cloud', es: 'No hay modelo local, o elegiste la nube' };
    const SENT = { en: 'only the answer boxes, without questions, QR codes, seat numbers or names', es: 'solo los casilleros, sin enunciados, QR, números de lista ni nombres' };

    type BoxReading = Reading & { box: number };
    const nano = (box: number, raw: string, role: 'nano:per_box' | 'nano:boxes_view', at: number): BoxReading => ({
      box,
      readerId: role,
      kind: role === 'nano:per_box' ? 'per_box' : 'boxes_view',
      source: 'ON_DEVICE',
      model: ON_DEVICE_MODEL,
      raw,
      at,
    });
    const cloud = (box: number, raw: string, role: 'cloud:boxes_view' | 'cloud:boxes_view_reversed' | 'cloud:arbiter', at: number): BoxReading => ({
      box,
      readerId: role,
      kind: role === 'cloud:arbiter' ? 'arbiter' : 'boxes_view',
      source: 'IN_CLOUD',
      model: M35,
      raw,
      at,
    });

    /** Renders the badges of a summary and opens the cloud one. */
    function openCloud(lang: Lang, readings: BoxReading[], summary = slipSources(readings)) {
      render(
        <I18nProvider lang={lang} onLangChange={() => {}}>
          <SourceBadges readings={readings} summary={summary} />
        </I18nProvider>,
      );
      fireEvent.click(screen.getByText(LABELS[lang].IN_CLOUD));
    }

    // The ways of getting both badges: the local recipe with a cloud arbiter on a disputed box (box 3 here), the local
    // recipe with reading 2 in the cloud, "read now in the cloud" after local readings, a device that lost Nano part-way.
    const CASES: [string, BoxReading[]][] = [
      [
        'a cloud arbiter on a disputed box of the local recipe',
        [nano(1, '4', 'nano:per_box', 1), nano(1, '4', 'nano:boxes_view', 2), nano(3, '5', 'nano:per_box', 1), nano(3, '6', 'nano:boxes_view', 2), cloud(3, '5', 'cloud:arbiter', 3)],
      ],
      ['reading 2 of the local recipe in the cloud', [nano(1, '4', 'nano:per_box', 1), cloud(1, '4', 'cloud:boxes_view', 2)]],
      [
        '"read now in the cloud" after local readings, with the device and the cloud as the pair',
        [nano(1, '4', 'nano:per_box', 1), cloud(1, '4', 'cloud:boxes_view', 2), cloud(1, '4', 'cloud:boxes_view_reversed', 3)],
      ],
      [
        'a device that lost Nano part-way: box 1 by the device, box 2 by the cloud',
        [nano(1, '4', 'nano:per_box', 1), nano(1, '4', 'nano:boxes_view', 2), cloud(2, '7', 'cloud:boxes_view', 3), cloud(2, '7', 'cloud:boxes_view_reversed', 4)],
      ],
    ];

    it.each(CASES)('%s: the cloud badge says that a device read it too, not that there is no local model', (_name, readings) => {
      expect(slipSources(readings).sources).toEqual(['ON_DEVICE', 'IN_CLOUD']);
      for (const lang of ['en', 'es'] as const) {
        openCloud(lang, readings);
        expect(screen.getByText(WITH_DEVICE[lang])).toBeTruthy();
        expect(screen.queryByText(NO_LOCAL[lang])).toBeNull();
        expect(screen.getByText(SENT[lang])).toBeTruthy(); // what was sent does not change
        expect(screen.getByText(M35)).toBeTruthy();
        cleanup();
      }
    });

    it('the same on one box: a box read on the device and by the cloud arbiter', () => {
      const readings = [nano(3, '5', 'nano:per_box', 1), nano(3, '6', 'nano:boxes_view', 2), cloud(3, '5', 'cloud:arbiter', 3)];
      openCloud('en', readings, boxSources(readings));
      expect(screen.getByText(WITH_DEVICE.en)).toBeTruthy();
      expect(screen.queryByText(NO_LOCAL.en)).toBeNull();
    });

    it('with the cloud as the only source it keeps its old reason', () => {
      const readings = [cloud(1, '4', 'cloud:boxes_view', 1), cloud(1, '4', 'cloud:boxes_view_reversed', 2)];
      expect(slipSources(readings).sources).toEqual(['IN_CLOUD']);
      for (const lang of ['en', 'es'] as const) {
        openCloud(lang, readings);
        expect(screen.getByText(NO_LOCAL[lang])).toBeTruthy();
        expect(screen.queryByText(WITH_DEVICE[lang])).toBeNull();
        cleanup();
      }
    });

    it('the badge of the device keeps its reason when the cloud also read it', () => {
      const readings = [nano(1, '4', 'nano:per_box', 1), cloud(1, '4', 'cloud:boxes_view', 2)];
      render(
        <I18nProvider lang="en" onLangChange={() => {}}>
          <SourceBadges readings={readings} summary={slipSources(readings)} />
        </I18nProvider>,
      );
      fireEvent.click(screen.getByText('On a device'));
      expect(screen.getByText('Gemini Nano read it on one of your devices')).toBeTruthy();
      expect(screen.getByText('nothing went to a cloud model: Gemini Nano read the answer boxes on that device')).toBeTruthy();
    });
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

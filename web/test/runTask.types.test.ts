import { expect, it } from 'vitest';
import type { GenerateTicketInput, ReadBoxInput, ReadBoxesViewInput } from '@tiza/shared';
import { runTask } from '../src/ai/runTask';
import type { ModelClient } from '../src/ai/modelClient';

/*
 * Pruebas de tipos: las comprueba `npm run typecheck`. La función no se llama; vitest solo ve que existe.
 * Cada `@ts-expect-error` tiene que encontrar un error: si la firma de runTask dejara pasar la entrada equivocada,
 * la directiva sobraría y typecheck fallaría.
 */
function typeChecks(client: ModelClient, readBoxInput: ReadBoxInput, viewInput: ReadBoxesViewInput, ticketInput: GenerateTicketInput) {
  const cloud = { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' } as const;

  // @ts-expect-error: generate_ticket no acepta la entrada de read_box
  void runTask(client, 'generate_ticket', readBoxInput, cloud);
  // @ts-expect-error: read_boxes_view no acepta la entrada de read_box
  void runTask(client, 'read_boxes_view', readBoxInput, cloud);
  // @ts-expect-error: read_box no acepta la entrada de read_boxes_view
  void runTask(client, 'read_box', viewInput, { route: 'on_device' });

  void runTask(client, 'generate_ticket', ticketInput, { ...cloud, forbiddenTexts: ['Ava M.'] }).then((r) => {
    if (!r.ok) return;
    const prompts: string[] = r.json.questions.map((q) => q.prompt);
    const ids: string[] = r.json.misconceptions.map((m) => m.id);
    void [prompts, ids];
  });
  void runTask(client, 'read_box', readBoxInput, { route: 'on_device' }).then((r) => {
    if (!r.ok) return;
    const text: string = r.json.text;
    // @ts-expect-error: read_box no devuelve preguntas
    void r.json.questions;
    void text;
  });
}

it('las pruebas de tipos de runTask existen (las corre typecheck)', () => {
  expect(typeof typeChecks).toBe('function');
});

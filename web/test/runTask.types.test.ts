import { expect, it } from 'vitest';
import type { ClassMessageInput, GenerateTicketInput, ReadBoxInput, ReadBoxesViewInput, StudentNoteInput } from '@tiza/shared';
import { runTask } from '../src/ai/runTask';
import { runTextTask } from '../src/ai/textTask';
import type { ModelClient } from '../src/ai/modelClient';

/*
 * Type tests: `npm run typecheck` checks them. The function is not called; vitest only sees that it exists.
 * Each `@ts-expect-error` has to find an error: if the signature of runTask let the wrong input through, the
 * directive would be unused and typecheck would fail.
 */
function typeChecks(
  client: ModelClient,
  readBoxInput: ReadBoxInput,
  viewInput: ReadBoxesViewInput,
  ticketInput: GenerateTicketInput,
  noteInput: StudentNoteInput,
  messageInput: ClassMessageInput,
) {
  const cloud = { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite' } as const;

  // @ts-expect-error: generate_ticket does not accept the input of read_box
  void runTask(client, 'generate_ticket', readBoxInput, cloud);
  // @ts-expect-error: read_boxes_view does not accept the input of read_box
  void runTask(client, 'read_boxes_view', readBoxInput, cloud);
  // @ts-expect-error: read_box does not accept the input of read_boxes_view
  void runTask(client, 'read_box', viewInput, { route: 'on_device' });

  // An individual task cannot be requested through the cloud or by preferring the device: the type prevents it
  // (spec §7).
  // @ts-expect-error: student_note only admits the on_device route
  void runTask(client, 'student_note', noteInput, { route: 'cloud', cloudModel: 'x' });
  // @ts-expect-error: student_note only admits the on_device route
  void runTask(client, 'student_note', noteInput, { route: 'prefer_on_device', cloudModel: 'x' });
  void runTask(client, 'student_note', noteInput, { route: 'on_device' });
  // @ts-expect-error: the class message goes only through prefer_on_device
  void runTask(client, 'class_message', messageInput, cloud);
  void runTask(client, 'class_message', messageInput, { route: 'prefer_on_device', cloudModel: 'x' });
  // @ts-expect-error: prefer_on_device names its cloud model, like the cloud
  void runTask(client, 'class_message', messageInput, { route: 'prefer_on_device' });
  // @ts-expect-error: no reading goes through prefer_on_device
  void runTask(client, 'read_box', readBoxInput, { route: 'prefer_on_device', cloudModel: 'x' });
  // @ts-expect-error: an individual task is not run with runTextTask either, which goes through the cloud
  void runTextTask(client, 'student_note', noteInput, ['x'], []);
  // @ts-expect-error: runTextTask carries the class message only if prefer_on_device is requested
  void runTextTask(client, 'class_message', messageInput, ['x'], []);
  void runTextTask(client, 'class_message', messageInput, ['x'], [], 'prefer_on_device');

  void runTask(client, 'generate_ticket', ticketInput, { ...cloud, forbiddenTexts: ['Ava M.'] }).then((r) => {
    if (!r.ok) return;
    const prompts: string[] = r.json.questions.map((q) => q.prompt);
    const ids: string[] = r.json.misconceptions.map((m) => m.id);
    void [prompts, ids];
  });
  void runTask(client, 'read_box', readBoxInput, { route: 'on_device' }).then((r) => {
    if (!r.ok) return;
    const text: string = r.json.text;
    // @ts-expect-error: read_box does not return questions
    void r.json.questions;
    void text;
  });
}

it('the runTask type tests exist (typecheck runs them)', () => {
  expect(typeof typeChecks).toBe('function');
});

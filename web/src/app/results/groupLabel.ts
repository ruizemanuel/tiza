import type { GroupKey, TicketContent } from '@tiza/shared';
import type { StringKey } from '../../i18n/strings';

/**
 * A group's name: the misconception's in the `m:<id>` ones and, in the others, its text in the language of `t` (the
 * interface's on the page, the class's in what is passed to a model).
 */
export function groupLabel(key: GroupKey, ticket: Pick<TicketContent, 'misconceptions'>, t: (key: StringKey) => string): string {
  if (key.startsWith('m:')) return ticket.misconceptions.find((m) => `m:${m.id}` === key)?.name ?? key;
  return t(`results.group.${key as Exclude<GroupKey, `m:${string}`>}`);
}

import type { GroupKey, TicketContent } from '@tiza/shared';
import type { StringKey } from '../../i18n/strings';

/**
 * El nombre de un grupo: el del error conceptual en los `m:<id>` y, en los demás, su texto en el idioma de `t` (el de
 * la interfaz en la página, el del curso en lo que se le pasa a un modelo).
 */
export function groupLabel(key: GroupKey, ticket: Pick<TicketContent, 'misconceptions'>, t: (key: StringKey) => string): string {
  if (key.startsWith('m:')) return ticket.misconceptions.find((m) => `m:${m.id}` === key)?.name ?? key;
  return t(`results.group.${key as Exclude<GroupKey, `m:${string}`>}`);
}

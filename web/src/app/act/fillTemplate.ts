const PLACEHOLDER = '{name}';

/**
 * La nota de un alumno a partir de la plantilla de su grupo, en este equipo: cada `{name}` pasa a ser `name`. Si la
 * plantilla no tiene ninguno, antepone `name + ': '`. El nombre va tal cual, sin leer `$` como patrón de reemplazo.
 */
export function fillTemplate(template: string, name: string): string {
  return template.includes(PLACEHOLDER) ? template.split(PLACEHOLDER).join(name) : `${name}: ${template}`;
}

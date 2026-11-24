const PLACEHOLDER = '{name}';

/**
 * A student's note from their group's template, on this device: each `{name}` becomes `name`. If the template has none,
 * it prepends `name + ': '`. The name goes as is, without reading `$` as a replacement pattern.
 */
export function fillTemplate(template: string, name: string): string {
  return template.includes(PLACEHOLDER) ? template.split(PLACEHOLDER).join(name) : `${name}: ${template}`;
}

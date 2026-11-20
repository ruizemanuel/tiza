import { useId } from 'react';
import { useT } from '../../i18n/i18n';
import { extraLine, parseNamesText } from './roster';

/**
 * Los nombres de la lista, uno por línea, con los problemas a la vista mientras se escribe (las líneas que pasan de
 * `seatCount`; sin una cantidad válida, ninguno). Sin corrector ortográfico: el de Chrome, en su modo mejorado, manda
 * el texto a Google, y los nombres no salen del equipo sin cifrar. Por lo mismo, `translate="no"`: que la traducción
 * de la página no los mande.
 */
export function NamesField({
  id: textareaId,
  value,
  onChange,
  seatCount,
  invalid = false,
  label,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  seatCount: number | null;
  invalid?: boolean;
  label: string;
}) {
  const t = useT();
  const id = useId();
  const fieldId = textareaId ?? `${id}-names`;
  const problems = seatCount === null ? [] : parseNamesText(value, seatCount).problems;
  return (
    <div className="tz-field">
      <label className="tz-label" htmlFor={fieldId}>
        {label}
      </label>
      <p className="tz-hint" id={`${id}-hint`}>
        {t('classNew.namesHint')}
      </p>
      <textarea
        id={fieldId}
        className="tz-input tz-textarea"
        rows={10}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="words"
        translate="no"
        aria-invalid={invalid || problems.length > 0}
        aria-describedby={`${id}-hint ${id}-problems`}
      />
      <ul className="tz-field__problems" id={`${id}-problems`} aria-live="polite">
        {problems.map((problem) => (
          <li key={problem} className="tz-error-text">
            {t('classNew.extraLine', { line: extraLine(problem) ?? '?', count: seatCount ?? 0 })}
          </li>
        ))}
      </ul>
    </div>
  );
}

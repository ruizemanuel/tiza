import { useId } from 'react';
import { useT } from '../../i18n/i18n';
import { extraLine, parseNamesText } from './roster';

/**
 * The names on the list, one per line, with the problems in view while typing (the lines beyond `seatCount`; without a
 * valid count, none). No spellchecker: Chrome's, in its enhanced mode, sends the text to Google, and the names do not
 * leave the device unencrypted. For the same reason, `translate="no"`: so that the page's translation does not send
 * them.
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

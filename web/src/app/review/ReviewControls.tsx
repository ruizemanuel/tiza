import { useId, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import type { AnswerType } from '@tiza/shared';
import { useT } from '../../i18n/i18n';
import { Button } from '../components/ui';
import { checkOther } from './reviewQueue';
import type { ReviewItem } from './reviewQueue';
import { useReviewShortcuts } from './shortcuts';

interface Props {
  item: ReviewItem;
  onSave(raw: string, mark: 'illegible' | null): void;
}

/** El teclado de "Otra…": numérico en los números. La fracción lleva "/", que los teclados numéricos no traen. */
const INPUT_MODE: Record<AnswerType, 'numeric' | 'decimal' | 'text'> = {
  integer: 'numeric',
  decimal: 'decimal',
  percent: 'decimal',
  fraction: 'text',
  choice: 'text',
  word: 'text',
};

/** Las teclas de los candidatos: `1` a `4`. Un quinto candidato, si lo hubiera, va sin atajo. */
const CANDIDATE_KEYS = 4;

/**
 * Las opciones de un casillero por revisar (spec §6.5): los candidatos, en el orden de resolveBox (en un `word` de la
 * receta local, la lectura de Nano primero), "Otra…", "En blanco" e "Ilegible", con sus atajos en toda la página
 * mientras está montado. "Otra…" abre un campo con el teclado del tipo, ya enfocado (se abre con un toque o con `o`,
 * para escribir enseguida): un texto que no es del tipo avisa, y un segundo Enter lo guarda igual, tal cual (Review
 * Focus 4); Escape lo cierra. Cada casillero empieza de cero: "Otra…" cerrada y sin aviso. Lo reusa la grilla de
 * evidencia (tarea 14a).
 */
export function ReviewControls(props: Props): JSX.Element {
  const { item } = props;
  return <Controls key={`${item.slipId}/${item.captureId}/${item.question}`} {...props} />;
}

function Controls({ item, onSave }: Props) {
  const t = useT();
  const id = useId();
  // null: "Otra…" cerrada. `warned`: el texto que ya avisó que no es del tipo; otro Enter con ese texto lo guarda.
  const [other, setOther] = useState<{ text: string; warned: string | null } | null>(null);
  const { candidates } = item.state;

  const openOther = () => setOther((o) => o ?? { text: '', warned: null });

  useReviewShortcuts((action) => {
    switch (action.kind) {
      case 'candidate':
        if (action.index >= candidates.length) return false;
        onSave(candidates[action.index], null);
        return true;
      case 'other':
        openOther();
        return true;
      case 'blank':
        onSave('', null);
        return true;
      case 'illegible':
        onSave('', 'illegible');
        return true;
      default:
        return false;
    }
  });

  function submitOther() {
    if (!other) return;
    const text = other.text.trim();
    if (text === '') return;
    if (checkOther(item.type, text).valid || other.warned === text) onSave(text, null);
    else setOther({ text: other.text, warned: text });
  }

  function onOtherKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitOther();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOther(null);
    }
  }

  const warned = other?.warned ?? null;
  return (
    <div className="tz-review-controls">
      <p className="tz-review-controls__ask" id={`${id}-ask`}>
        {t('review.ask')}
      </p>
      <div className="tz-review-controls__options" role="group" aria-labelledby={`${id}-ask`}>
        {candidates.map((candidate, i) => (
          <Button
            key={candidate}
            variant="secondary"
            className="tz-review-option"
            onClick={() => onSave(candidate, null)}
            aria-keyshortcuts={i < CANDIDATE_KEYS ? String(i + 1) : undefined}
          >
            <span className="tz-review-option__value" translate="no">
              {candidate}
            </span>
            {i < CANDIDATE_KEYS && (
              <kbd className="tz-review-option__key" aria-hidden="true">
                {i + 1}
              </kbd>
            )}
          </Button>
        ))}
        <Button variant="secondary" className="tz-review-option" onClick={openOther} aria-expanded={other !== null} aria-keyshortcuts="o">
          {t('review.other')}
          <kbd className="tz-review-option__key" aria-hidden="true">
            O
          </kbd>
        </Button>
        <Button variant="secondary" className="tz-review-option" onClick={() => onSave('', null)} aria-keyshortcuts="b">
          {t('review.blank')}
          <kbd className="tz-review-option__key" aria-hidden="true">
            B
          </kbd>
        </Button>
        <Button variant="secondary" className="tz-review-option" onClick={() => onSave('', 'illegible')} aria-keyshortcuts="i">
          {t('review.illegible')}
          <kbd className="tz-review-option__key" aria-hidden="true">
            I
          </kbd>
        </Button>
      </div>
      {other && (
        <div className="tz-review-other">
          <label className="tz-label" htmlFor={`${id}-other`}>
            {t('review.other.label')}
          </label>
          <div className="tz-review-other__row">
            <input
              id={`${id}-other`}
              className="tz-input"
              type="text"
              inputMode={INPUT_MODE[item.type]}
              autoCapitalize={item.type === 'choice' ? 'characters' : 'off'}
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={other.text}
              aria-invalid={warned !== null ? true : undefined}
              aria-describedby={`${id}-other-note`}
              onChange={(e) => setOther({ text: e.target.value, warned: null })}
              onKeyDown={onOtherKey}
            />
            <Button onClick={submitOther}>{t('review.other.save')}</Button>
          </div>
          {warned !== null ? (
            <p className="tz-field__error" id={`${id}-other-note`} role="alert">
              {t('review.other.invalid', { text: warned, type: t(`answerType.${item.type}`) })}
            </p>
          ) : (
            <p className="tz-hint" id={`${id}-other-note`}>
              {t('review.other.hint')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

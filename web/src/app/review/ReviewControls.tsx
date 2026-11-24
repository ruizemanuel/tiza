import { useId, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import type { AnswerType } from '@tiza/shared';
import { useT } from '../../i18n/i18n';
import { Button } from '../components/ui';
import { checkOther, reviewItemKey } from './reviewQueue';
import type { ReviewItem } from './reviewQueue';
import { useReviewShortcuts } from './shortcuts';

interface Props {
  item: ReviewItem;
  onSave(raw: string, mark: 'illegible' | null): void;
}

/** The keyboard of "Other…": numeric for numbers. The fraction carries "/", which numeric keyboards do not have. */
const INPUT_MODE: Record<AnswerType, 'numeric' | 'decimal' | 'text'> = {
  integer: 'numeric',
  decimal: 'decimal',
  percent: 'decimal',
  fraction: 'text',
  choice: 'text',
  word: 'text',
};

/** The candidates' keys: `1` to `4`. A fifth candidate, if there were one, goes without a shortcut. */
const CANDIDATE_KEYS = 4;

/**
 * The options of a box to review (spec §6.5): the candidates, in resolveBox's order (in a `word` of the local recipe,
 * Nano's reading first), "Other…", "Blank" and "Illegible", with their shortcuts across the whole page while it is
 * mounted. "Other…" opens a field with the type's keyboard, already focused (it opens with a tap or with `o`, to type
 * right away): a text that is not of the type warns, and a second Enter saves it anyway, as is (Review Focus 4); Escape
 * closes it. Each box starts from zero: "Other…" closed and without a notice. The evidence grid reuses it (task 14a).
 */
export function ReviewControls(props: Props): JSX.Element {
  const { item } = props;
  return <Controls key={reviewItemKey(item)} {...props} />;
}

function Controls({ item, onSave }: Props) {
  const t = useT();
  const id = useId();
  // null: "Other…" closed. `warned`: the text that already warned that it is not of the type; another Enter with that
  // text saves it.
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

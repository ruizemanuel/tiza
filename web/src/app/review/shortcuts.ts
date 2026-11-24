import { useEffect, useRef } from 'react';

/*
 * The review's keyboard shortcuts (spec §6.5): `1` to `4` choose a candidate, `o` opens "Other…", `b` is blank, `i` is
 * illegible, and `→` or `j` and `←` or `k` navigate. They apply across the whole page except while typing in a field,
 * and never with Ctrl, Alt or Meta (so they do not cover the browser's shortcuts) or while holding the key down.
 */

export type ReviewAction =
  | { kind: 'candidate'; index: number } // from 0
  | { kind: 'other' }
  | { kind: 'blank' }
  | { kind: 'illegible' }
  | { kind: 'next' }
  | { kind: 'prev' };

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat'>;

/** The action of a key, or null if it is not a shortcut. Letters also apply in uppercase. */
export function reviewShortcut(e: KeyLike): ReviewAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key >= '1' && key <= '4') return { kind: 'candidate', index: Number(key) - 1 };
  switch (key) {
    case 'o':
      return { kind: 'other' };
    case 'b':
      return { kind: 'blank' };
    case 'i':
      return { kind: 'illegible' };
    case 'j':
    case 'ArrowRight':
      return { kind: 'next' };
    case 'k':
    case 'ArrowLeft':
      return { kind: 'prev' };
    default:
      return null;
  }
}

/** Whether the key goes to a field where one types: there are no shortcuts there. */
export function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * Listens to the shortcuts across the whole page while the component is mounted. `onAction` returns whether it used the
 * action: if it did, the key does nothing else (for example, the arrow does not scroll the page).
 */
export function useReviewShortcuts(onAction: (action: ReviewAction) => boolean): void {
  const latest = useRef(onAction);
  useEffect(() => {
    latest.current = onAction;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingInto(e.target)) return;
      const action = reviewShortcut(e);
      if (action && latest.current(action)) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

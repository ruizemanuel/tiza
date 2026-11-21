import { useEffect, useRef } from 'react';

/*
 * Los atajos de teclado de la revisión (spec §6.5): `1` a `4` eligen un candidato, `o` abre "Otra…", `b` es en
 * blanco, `i` es ilegible, y `→` o `j` y `←` o `k` navegan. Valen en toda la página salvo mientras se escribe en un
 * campo, y nunca con Ctrl, Alt o Meta (así no tapan los atajos del navegador) ni al mantener la tecla apretada.
 */

export type ReviewAction =
  | { kind: 'candidate'; index: number } // desde 0
  | { kind: 'other' }
  | { kind: 'blank' }
  | { kind: 'illegible' }
  | { kind: 'next' }
  | { kind: 'prev' };

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat'>;

/** La acción de una tecla, o null si no es un atajo. Las letras valen también en mayúscula. */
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

/** Si la tecla va a un campo donde se escribe: ahí no hay atajos. */
export function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * Escucha los atajos en toda la página mientras el componente está montado. `onAction` devuelve si usó la acción: si
 * la usó, la tecla no hace nada más (por ejemplo, la flecha no desplaza la página).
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

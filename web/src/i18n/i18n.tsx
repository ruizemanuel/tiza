import { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import type { ReactNode } from 'react';
import { translate } from './strings';
import type { Lang, StringKey } from './strings';

interface LangState {
  lang: Lang;
  setLang: (lang: Lang) => void;
}

const LangContext = createContext<LangState | null>(null);

/**
 * El idioma de la interfaz para todo lo que envuelve. Quien lo usa decide de dónde sale el idioma y qué hace al
 * cambiarlo (la app: los ajustes guardados). Mientras está montado, marca `lang` en <html>.
 */
export function I18nProvider({ lang, onLangChange, children }: { lang: Lang; onLangChange: (lang: Lang) => void; children: ReactNode }) {
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const value = useMemo(() => ({ lang, setLang: onLangChange }), [lang, onLangChange]);
  return <LangContext value={value}>{children}</LangContext>;
}

function useLangState(): LangState {
  const state = useContext(LangContext);
  if (!state) throw new Error('useT y useLang necesitan un I18nProvider más arriba');
  return state;
}

/** La función que traduce una clave al idioma de la interfaz y reemplaza cada `{var}`. */
// oxlint-disable-next-line react/only-export-components -- un hook junto a su proveedor: al editarlo, la página se recarga entera
export function useT(): (key: StringKey, vars?: Record<string, string | number>) => string {
  const { lang } = useLangState();
  return useCallback((key: StringKey, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
}

/** El idioma de la interfaz y la función para cambiarlo. */
// oxlint-disable-next-line react/only-export-components -- un hook junto a su proveedor: al editarlo, la página se recarga entera
export function useLang(): [Lang, (lang: Lang) => void] {
  const { lang, setLang } = useLangState();
  return [lang, setLang];
}

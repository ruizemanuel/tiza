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
 * The interface language for everything it wraps. Whoever uses it decides where the language comes from and what to do
 * when it changes (the app: the saved settings). While mounted, it sets `lang` on <html>.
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
  if (!state) throw new Error('useT and useLang need an I18nProvider above them');
  return state;
}

/** The function that translates a key to the interface language and replaces each `{var}`. */
// oxlint-disable-next-line react/only-export-components -- a hook next to its provider: when edited, the whole page reloads
export function useT(): (key: StringKey, vars?: Record<string, string | number>) => string {
  const { lang } = useLangState();
  return useCallback((key: StringKey, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
}

/** The interface language and the function to change it. */
// oxlint-disable-next-line react/only-export-components -- a hook next to its provider: when edited, the whole page reloads
export function useLang(): [Lang, (lang: Lang) => void] {
  const { lang, setLang } = useLangState();
  return [lang, setLang];
}

import { english, translations } from "./messages.js";
import type { MessageKey, Messages } from "./messages.js";

export const languages = [
  { code: "en", name: "English", dir: "ltr", flag: "gb" },
  { code: "zh-Hans", name: "简体中文", dir: "ltr", flag: "cn" },
  { code: "zh-Hant", name: "繁體中文", dir: "ltr", flag: "tw" },
  { code: "es", name: "Español", dir: "ltr", flag: "es" },
  { code: "ar", name: "العربية", dir: "rtl", flag: "ar" },
  { code: "hi", name: "हिन्दी", dir: "ltr", flag: "in" },
  { code: "bn", name: "বাংলা", dir: "ltr", flag: "bd" },
  { code: "id", name: "Bahasa Indonesia", dir: "ltr", flag: "id" },
  { code: "pt-BR", name: "Português", dir: "ltr", flag: "br" },
  { code: "fr", name: "Français", dir: "ltr", flag: "fr" },
  { code: "ja", name: "日本語", dir: "ltr", flag: "jp" },
  { code: "ru", name: "Русский", dir: "ltr", flag: "ru" },
  { code: "de", name: "Deutsch", dir: "ltr", flag: "de" },
] as const;
export type Language = (typeof languages)[number]["code"];
export const languageStorageKey = "goclick.language.v1";
let language: Language = "en";
const listeners = new Set<() => void>();

export function supportedLanguage(value: string | null): Language | undefined {
  return languages.find((item) => item.code === value)?.code;
}

export function preferredLanguage(saved: string | null, preferences: readonly string[]): Language {
  const explicit = supportedLanguage(saved);
  if (explicit) return explicit;
  for (const preference of preferences) {
    const base = preference.toLowerCase().split("-")[0];
    if (base === "zh") {
      try {
        return new Intl.Locale(preference).maximize().script === "Hant" ? "zh-Hant" : "zh-Hans";
      } catch {
        continue;
      }
    }
    const match = languages.find((item) => item.code.toLowerCase().split("-")[0] === base);
    if (match) return match.code;
  }
  return "en";
}

export function currentLanguage(): Language {
  return language;
}
export function languageDirection(code = language): "ltr" | "rtl" {
  return languages.find((item) => item.code === code)?.dir ?? "ltr";
}
export function messagesFor(code = language): Messages {
  return code === "en" ? english : translations[code];
}
export function message(
  key: MessageKey,
  parameters: Record<string, string | number> = {},
  code = language,
): string {
  const messages = messagesFor(code);
  // Interpolate once: user data that looks like another placeholder stays literal.
  return messages[key].replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(parameters, name) ? String(parameters[name]) : token,
  );
}
// Number formatting is on the click path. Keep the small, supported-locale cache
// instead of constructing formatters repeatedly for every counter and popup.
const numberFormats = new Map<Language, Intl.NumberFormat>();
export function formatNumber(value: number, code = language): string {
  let formatter = numberFormats.get(code);
  if (!formatter) {
    formatter = new Intl.NumberFormat(code);
    numberFormats.set(code, formatter);
  }
  return formatter.format(value);
}
const unitFormats = new Map<string, Intl.NumberFormat>();
export function formatUnit(
  value: number,
  unit: "day" | "week" | "month" | "year" | "hour" | "minute" | "millisecond",
  code = language,
) {
  const key = `${code}:${unit}`;
  let formatter = unitFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(code, {
      style: "unit",
      unit,
      unitDisplay: ["hour", "minute", "millisecond"].includes(unit) ? "short" : "long",
    });
    unitFormats.set(key, formatter);
  }
  return formatter.format(value);
}
const percentFormats = new Map<Language, Intl.NumberFormat>();
export function formatPercent(value: number, code = language): string {
  let formatter = percentFormats.get(code);
  if (!formatter) {
    formatter = new Intl.NumberFormat(code, { style: "percent" });
    percentFormats.set(code, formatter);
  }
  return formatter.format(value);
}
export function onLanguageChange(listener: () => void) {
  listeners.add(listener);
}
export function setLanguage(code: Language) {
  if (language === code) return;
  language = code;
  for (const listener of listeners) listener();
}
export function rememberLanguage(code: Language): boolean {
  setLanguage(code);
  try {
    localStorage.setItem(languageStorageKey, code);
    return true;
  } catch {
    return false;
  }
}
export function readLanguage(): Language {
  let saved = null;
  try {
    saved = localStorage.getItem(languageStorageKey);
  } catch {
    // Browser preference remains usable when storage is unavailable.
  }
  return preferredLanguage(saved, navigator.languages ?? []);
}

// Text and attributes are separate so translating a control never removes its
// SVG, nested counter, event handlers, or focused child. Never insert HTML.
export function translatePage() {
  for (const attribute of ["text", "title", "aria-label"] as const) {
    const selector = attribute === "text" ? "data-i18n" : `data-i18n-${attribute}`;
    for (const element of document.querySelectorAll<HTMLElement>(`[${selector}]`)) {
      const key = element.getAttribute(selector);
      if (!key || !Object.hasOwn(english, key)) continue;
      const text = message(key as MessageKey);
      if (attribute === "text") element.textContent = text;
      else element.setAttribute(attribute, text);
      element.lang = language;
    }
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-game-language]")) {
    element.lang = language;
    element.dir = languageDirection();
  }
}

// The surprise belongs only to the button face. It never changes the UI locale,
// accessible action, persisted preference, click timing, or score.
export function createButtonLanguage(initial: Language) {
  let current = initial;
  let previous: number | null = null;
  let heat = 0;
  return {
    reset(code: Language) {
      current = code;
      previous = null;
      heat = 0;
    },
    click(now: number, selected: Language, random = Math.random): Language {
      if (previous !== null) {
        const gap = Math.max(0, now - previous);
        heat *= Math.exp(-gap / 900);
        if (gap < 350) heat = Math.min(1, heat + 0.12);
      }
      previous = now;
      // A surprise lasts for one click interval. Restore the selected language
      // before allowing another surprise on a later click.
      if (current !== selected) {
        current = selected;
        return current;
      }
      if (random() < 0.02 + 0.06 * heat) {
        const choices = languages.filter((item) => item.code !== current && item.code !== selected);
        current =
          choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))]!.code;
      }
      return current;
    },
  };
}

import type { AppLocale } from './index';

/**
 * Keep browser language detection aligned with the app's built-in locale and
 * prevent page translators from rewriting React-owned DOM nodes.
 */
export function applyDocumentLanguage(
  locale: AppLocale,
  targetDocument: Document = document
): void {
  const root = targetDocument.documentElement;
  root.lang = locale;
  root.setAttribute('translate', 'no');
  root.classList.add('notranslate');
}

import type { Locale } from './messages.ts'

// The build replaces this module: it then loads one finished text (apps/web/texts.mjs).
export const loadTexts = async (locale: Locale) => (await import('./messages.ts')).texts(locale)

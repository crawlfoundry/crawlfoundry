import { fileURLToPath } from 'node:url'

const source = (name) => new URL('src/' + name, import.meta.url)
const path = (name) => fileURLToPath(source(name)).replaceAll('\\', '/')
const languages = new Map(['de', 'en'].map((locale) => [path('texts-' + locale + '.js'), locale]))

// The catalog holds thousands of pairs in 80 files. As source, every page load builds all
// of them in both languages. The build turns each language into one JSON text of its own.
export function texts() {
  return {
    name: 'texts',
    apply: 'build',
    enforce: 'pre',
    resolveId: (id) => (/^\.\/texts-(?:de|en)\.js$/.test(id) ? path(id.slice(2)) : undefined),
    async load(id) {
      if (id === path('texts.ts'))
        return `
          const files = { de: () => import('./texts-de.js'), en: () => import('./texts-en.js') }
          export const loadTexts = async (locale) => (await files[locale]()).default`
      // Only code that writes in a language other than the shown one loads both.
      if (id === path('messages.ts'))
        return `
          import de from './texts-de.js'
          import en from './texts-en.js'
          import { translate } from './translator.ts'
          export const translator = (locale, linked) =>
            translate(locale === 'de' ? de : en, locale, linked)`
      const locale = languages.get(id)
      if (!locale) return undefined
      const { texts } = await import(source('messages.ts').href)
      return 'export default JSON.parse(' + JSON.stringify(JSON.stringify(texts(locale))) + ')'
    },
  }
}

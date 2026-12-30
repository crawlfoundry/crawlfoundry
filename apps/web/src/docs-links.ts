import type { Locale } from './messages.ts'

const root = 'https://github.com/crawlfoundry/crawlfoundry/blob/main/docs/public/'
// Address and headings differ per language. tests/fast/docs-links.test.ts checks them.
export const docsPages = {
  connectData: {
    en: 'market-supplier.md#provider-access-for-connect',
    de: 'de/market-supplier.md#anbieterzugang-für-connect',
  },
  cloudData: {
    en: 'market-supplier.md#dataforseo-in-cloud',
    de: 'de/market-supplier.md#dataforseo-in-der-cloud',
  },
  cloudRanking: {
    en: 'market-supplier.md#se-ranking-keyword-metrics-in-cloud-and-connect',
    de: 'de/market-supplier.md#keyword-kennzahlen-von-se-ranking-in-cloud-und-connect',
  },
  backup: {
    en: 'installation.md#back-up-and-update',
    de: 'de/installation.md#sichern-und-aktualisieren',
  },
  crawls: {
    en: 'installation.md#crawl-public-websites',
    de: 'de/installation.md#öffentliche-websites-crawlen',
  },
  services: {
    en: 'installation.md#start-stop-and-check',
    de: 'de/installation.md#starten-stoppen-und-prüfen',
  },
  preview: {
    en: 'public-https.md#test-static-files-without-the-internet',
    de: 'de/public-https.md#statische-dateien-ohne-internet-prüfen',
  },
  sales: {
    en: 'connect.md#open-sales',
    de: 'de/connect.md#offene-verkäufe',
  },
} as const satisfies Record<string, Record<Locale, string>>
export type DocsPage = keyof typeof docsPages
export const docsLink = (page: DocsPage, locale: Locale) => root + docsPages[page][locale]

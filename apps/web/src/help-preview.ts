import { pageTitles, type Route } from './context.ts'
import type { Translate } from './messages.ts'

export const reportKinds = ['hpQuestion', 'hpBug', 'hpWish'] as const
export type ReportKind = (typeof reportKinds)[number]

// Only a static section label, a selected category and a public numeric version
// belong here. No location, account, page contents, logs or generated IDs.
export function reportPreview(path: Route, kind: ReportKind, release: string, t: Translate) {
  const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(release) ? ' ' + release : ''
  return [
    'Crawl Foundry' + version,
    t('hpSection') + ' · ' + t(pageTitles[path]),
    t('hpIssueType') + ' · ' + t(kind),
  ].join('\n')
}

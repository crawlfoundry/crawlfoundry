import type { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { RequestError } from './api.ts'
import { pathOf } from './competitor-study-words.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import type { Locale, Translate } from './messages.ts'

export function useDataWork() {
  const { client, site } = usePage()
  return useSiteQuery(['data-work'], async (signal) => {
    const result = await client.dataWork(signal)
    if (
      result.workspaceId !== site.workspaceId ||
      result.packages.some((task) => task.workspaceId !== site.workspaceId)
    )
      throw new RequestError('proxy')
    return result.packages
  })
}

// The latest stored reading of a data work package in one line.
export function dataReading(t: Translate, locale: Locale, task: DataWorkPackage) {
  if (task.state === 'expired') return null
  const item =
    task.after?.state === 'retained' ? task.after : task.before.state === 'retained' ? task.before : null
  if (!item) return null
  const value = item.snapshot
  if (value.source === 'answer_lab') return t(`alGap_${value.gap}`) + ' · ' + value.search
  if (value.source === 'comparison')
    return value.url ? t('acComparisonPage', { page: pathOf(value.url) }) : null
  if (value.source === 'study') return t('acStudyRival', { host: value.rival })
  const reading =
    value.source === 'link'
      ? t('acDataStatus', { status: value.status, links: value.links.toLocaleString(locale) })
      : value.source === 'spam'
        ? value.spam === null || value.links === 0
          ? t('acDataSpamGone')
          : t('acDataSpam', { spam: value.spam, links: value.links.toLocaleString(locale) })
        : value.position === null
          ? t('acDataGone')
          : value.source === 'gap'
            ? t('acDataRival', { rival: value.rival, position: value.position })
            : value.source === 'market'
              ? marketReading(value, value.position)
              : t('acDataPosition', { position: value.position })
  function marketReading(
    signal: Extract<DataWorkPackage['before'], { state: 'retained' }>['snapshot'] & {
      source: 'market'
    },
    position: number,
  ) {
    switch (signal.signal) {
      case 'striking':
        return t('acSignalStriking', { position })
      case 'pageTwo':
        return t('acSignalPageTwo', { position })
      case 'feature':
        return t('acSignalFeature', {
          count: signal.features?.length ?? 0,
        })
      case 'authority':
        return t('acSignalAuthority', {
          own: (signal.own ?? 0).toLocaleString(locale),
          average: (signal.average ?? 0).toLocaleString(locale),
        })
    }
  }
  return reading
}

import { calendarDay, periodWindow } from '@crawlfoundry/contracts/monitoring'
import {
  reportSources,
  sourceLabels,
  type BuiltChapter,
  type ReportSource as SourceKey,
} from '@crawlfoundry/contracts/shared-reports'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage, type Page } from './context.ts'
import { useBrowse } from './documents.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { useOverviewData } from './overview-sources.ts'
import { rankingsApi } from './rankings-api.ts'
import { usePackages } from './use-packages.ts'

export const day = 86_400_000
export type SourceState = { key: SourceKey; at: number | null; enabled: boolean }
export const sourceIcons = {
  googleSearch: 'search',
  rankings: 'trend',
  visitors: 'team',
  audit: 'audit',
  domains: 'globe',
  visibility: 'bot',
  local: 'place',
  work: 'list',
} as const satisfies Record<SourceKey, SymbolName>
type Target = Parameters<Page['openSite']>[1]
export const sourceTargets: Record<SourceKey, [Target, Record<string, string>?]> = {
  googleSearch: ['/uebersicht', { tab: 'google' }],
  rankings: ['/rankings'],
  visitors: ['/uebersicht', { tab: 'besucher' }],
  audit: ['/audit'],
  domains: ['/domains'],
  visibility: ['/ki/tracking'],
  local: ['/gebiet'],
  work: ['/action'],
}
const latest = (...values: (number | null | undefined)[]) => {
  const known = values.filter((v): v is number => typeof v === 'number' && v > 0)
  return known.length ? Math.max(...known) : null
}

// The date of the latest stored measurement per source. Reads only stored data.
export function useSourceStates() {
  const { site } = usePage()
  const overview = useOverviewData()
  const modules = site.modules ?? []
  const work = usePackages()
  const local = useBrowse({ kind: 'areaMeasurement', page: 1 }, modules.includes('keywords'))
  const links = overview.links ? Date.parse(overview.links.date) : null
  const states: SourceState[] = [
    {
      key: 'googleSearch',
      at: overview.search?.fetchedAt ?? null,
      enabled: modules.includes('googleSearch'),
    },
    {
      key: 'rankings',
      at: overview.rankings?.positionPeriod?.to ?? null,
      enabled: modules.includes('keywords'),
    },
    {
      key: 'visitors',
      at: overview.traffic?.fetchedAt ?? null,
      enabled: modules.includes('monitoring'),
    },
    {
      key: 'audit',
      at: site.latest && site.latest.source !== 'sample' ? site.latest.checkedAt : null,
      enabled: true,
    },
    {
      key: 'domains',
      at: latest(links, ...(overview.rivals?.items.map((r) => r.updatedAt) ?? [])),
      enabled: modules.includes('competition') || modules.includes('backlinks'),
    },
    {
      key: 'visibility',
      at: latest(...(overview.visibility?.observations.map((o) => o.observedAt) ?? [])),
      enabled: modules.includes('visibility'),
    },
    {
      key: 'local',
      at: latest(...(local.data?.items.map((r) => r.createdAt) ?? [])),
      enabled: modules.includes('keywords'),
    },
    {
      key: 'work',
      at: latest(...(work.data?.map((p) => p.decidedAt) ?? [])),
      enabled: true,
    },
  ]
  return {
    loading: overview.loading || work.isLoading || local.isLoading,
    states: reportSources.map((key) => states.find((s) => s.key === key)!).filter((s) => s.enabled),
  }
}

// The one data status of a source for the board and the create dialog: the newest stored
// measurement and how many chapters the current period gives it.
export type SourceStatus = SourceState & { chapters: number }
export function sourceStatus(states: SourceState[], chapters: BuiltChapter[]): SourceStatus[] {
  return states.map((state) => {
    const own = chapters.filter((c) => c.source === state.key)
    const dated = own.map((c) => Date.parse(c.section.date)).filter((v) => !Number.isNaN(v))
    return { ...state, at: latest(state.at, ...dated), chapters: own.length }
  })
}

// Reading and own analyses cost nothing. Rankings show the free price preview of all
// tracked keywords. Other paid tools name their price in the tool before anything runs.
const free = new Set<SourceKey>(['googleSearch', 'visitors', 'audit', 'work'])
export function useSourcePrices() {
  const { site, data, locale, t } = usePage()
  const api = rankingsApi(data.identity.session, site)
  const window = periodWindow(30, Date.now()).current
  const keywords = (site.modules?.includes('keywords') ?? false) && site.canStart
  const ranking = useSiteQuery(
    ['report-measure-price'],
    async () => {
      const answer = await api.measurePrice({
        depth: 100,
        selection: { query: { period: window, filter: { tracked: true } } },
      })
      if (answer.workspaceId !== site.workspaceId) throw new Error('scope')
      return answer
    },
    keywords,
  )
  return (key: SourceKey) => {
    if (free.has(key)) return t('rsFree')
    if (key === 'rankings' && ranking.data) {
      const { operatorCost, maximumCents, keywords: count } = ranking.data
      if (!count) return t('rsPriceInTool')
      return (
        (operatorCost ? '≈ ' + euro(operatorCost.cents, locale) : euro(maximumCents, locale)) +
        ' · ' +
        t('rsKeywordCount', { count })
      )
    }
    return t('rsPriceInTool')
  }
}

export function freshness(at: number | null, now = Date.now()) {
  if (at === null) return 'open'
  return now - at > 30 * day ? 'old' : 'current'
}

// Data board: one flat row per source with state, date and at most one action.
export function SourceBoard({ states }: { states: SourceStatus[] }) {
  const { t, locale, site, openSite } = usePage()
  const price = useSourcePrices()
  return (
    <ul className="rs-board" aria-label={t('rsBoard')}>
      {states.map(({ key, at }) => {
        const state = freshness(at)
        const [path, query] = sourceTargets[key]
        return (
          <li key={key} className={'rs-source rs-' + state}>
            <span className="rs-source-icon">
              <Icon name={sourceIcons[key]} />
            </span>
            <span className="rs-source-name">{t(sourceLabels[key])}</span>
            <span
              className="rs-source-state"
              title={at ? new Date(at).toLocaleString(locale) : undefined}
            >
              <i aria-hidden="true" />
              <span>
                {state === 'open'
                  ? t('rsOpen')
                  : (state === 'old' ? t('rsOld') : t('rsCurrent')) +
                    ' · ' +
                    formatDay(calendarDay(at!), locale)}
              </span>
            </span>
            {state !== 'current' && site.canStart && (
              <Button variant="link" title={price(key)} onClick={() => openSite(site, path, query)}>
                {t(state !== 'open' ? 'rsMeasure' : key === 'googleSearch' ? 'gcConfirm' : 'rsSetUp')}
              </Button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

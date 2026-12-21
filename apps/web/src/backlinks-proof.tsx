import { useState } from 'react'
import { Badge, Button } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { useSessionPage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { Pages } from './documents.tsx'
import type { Locale, Translate } from './messages.ts'
import type { affectedTargets } from './backlinks-audit.ts'
import type { LinkInventory } from './backlinks-data.ts'
import { longDay } from './backlinks-state.ts'
import { globalLinks } from './market-data.ts'
import { useMarketExport } from './market-export.tsx'

export type LinkSource = { list: LinkInventory; checks?: MarketExport[] | undefined }
export type LinkRecord = LinkSource & { title: string }

export const linkDate = (value: string | null, locale: Locale) => (value ? longDay(value, locale) : '–')

// A purchased list needs its document check even for one copied URL.
// A comparison may additionally require approval of the previous snapshot.
export function useLinkExport({ list, checks = [] }: LinkSource, scope: unknown) {
  const output = useMarketExport([checks, scope])
  const blocked =
    output.pending || (list.kind === 'marketLinks' && list.delivery === 'purchase' && !checks.length)
  return {
    blocked,
    problem: output.problem,
    run: (write: () => void) => {
      if (!blocked) output.run({ checks, write })
    },
  }
}

export function marketLabel(market: Market, locale: Locale, t: Translate) {
  const region = new Intl.DisplayNames(locale, { type: 'region' }).of(market.market)
  const language = new Intl.DisplayNames(locale, { type: 'language' }).of(market.language)
  const device = t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')
  return [region, language, device, market.location].filter(Boolean).join(' · ')
}

function reportedTotal(list: LinkInventory) {
  if (!list.partial) return list.links.length
  return list.kind === 'marketLinks' ? list.total : undefined
}

// Keep the full input size separate from a filtered result or a CSV selection.
export function recordColumns({ list, title }: LinkRecord, t: Translate) {
  const columns: [string, string | number | null][] = [
    [t('blEvidenceSource'), title],
    [t('blObserved'), list.date],
    [t('blPartial'), String(list.partial)],
    [t('blListRows'), list.links.length],
    [t('blListTotal'), reportedTotal(list) ?? null],
  ]
  if (list.kind === 'marketLinks' && globalLinks(list)) {
    columns.push([t('mlCoverageArea'), t('mlWorldwide')])
  } else if (list.kind === 'marketLinks') {
    const { market, language, device, location } = list.market
    columns.push(
      [t('kwMarket'), market],
      [t('kwLanguage'), language],
      [t('kwDevice'), device],
      [t('kwPlace'), location],
    )
  }
  return columns
}

export function RecordFacts({ record }: { record: LinkRecord }) {
  const { t, locale } = useSessionPage()
  const { list, title } = record
  const count = list.links.length
  const total = reportedTotal(list)
  const market =
    list.kind === 'marketLinks' &&
    (globalLinks(list) ? t('mlWorldwide') : marketLabel(list.market, locale, t))
  return (
    <>
      <dt>{t('blEvidenceSource')}</dt>
      <dd>
        <bdi>{title}</bdi> · {formatDay(list.date, locale)}
        {market && <div className="sub">{market}</div>}
        <div className="feature-row">
          {list.partial && <Badge tone="amber">{t('blPartial')}</Badge>}
          {list.partial && total !== undefined
            ? t('blExcerpt', { count, total })
            : t('blRecords', { count })}
          {total === undefined && <span className="sub">{t('blMissingTotal')}</span>}
        </div>
      </dd>
    </>
  )
}

const limit = 5
export function TargetReview({
  targets,
  open,
}: {
  targets: ReturnType<typeof affectedTargets>
  open: (url: string) => void
}) {
  const { t } = useSessionPage()
  const [page, change] = useState(1)
  return (
    <details className="bl-review">
      <summary>{t('blAffected', { count: targets.length })}</summary>
      <p className="sub">{t('blTargetScope')}</p>
      <div className="feature-list">
        {targets
          .slice((page - 1) * limit, page * limit)
          .map(({ url, affected, total, sources, mixed }) => (
            <Button key={url} variant="row" icon="right" onClick={() => open(url)}>
              <span>
                <bdi>{url}</bdi>
                <span className="sub">
                  {t('blAffectedLinks', { count: affected, total })} ·{' '}
                  {t('blSourcePages', { count: sources })}
                </span>
                {mixed && <Badge tone="amber">{t('blMixed')}</Badge>}
              </span>
            </Button>
          ))}
      </div>
      {targets.length > limit && (
        <Pages page={page} total={targets.length} limit={limit} change={change} />
      )}
    </details>
  )
}

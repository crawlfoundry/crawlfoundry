import { useState } from 'react'
import { Dialog, Notice, Select } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { intentLabels } from './domain-overview-table.tsx'
import {
  comparisonMatches,
  searchIntent,
  type DomainSample,
  type IntentFilter,
  type MatchGroup,
} from './domains-data.ts'
import { readingLabel } from './keyword-library-data.ts'
import { Paged } from './paged.tsx'
import type { Channel } from './domain-overview-snapshot-data.ts'

const intents = { all: 'doAllIntents', ...intentLabels, unknown: 'doUnknownIntent' } as const

export function ComparisonProof({
  data,
  index,
  anchor,
  initial,
  imported,
  close,
}: {
  data: DomainSample
  index: number
  anchor: number
  initial: MatchGroup
  imported: { source: string; channel: Channel } | undefined
  close: () => void
}) {
  const { t, locale } = usePage()
  const [group, select] = useState(initial)
  const [intent, filter] = useState<IntentFilter>('all')
  const options: MatchGroup[] = ['dmFound', 'dmExclusive']
  if (anchor !== index) options.push('dmShared', 'dmGaps')
  const matches = comparisonMatches(data, index, anchor, group)
  const counts = new Map<IntentFilter, number>([['all', matches.length]])
  for (const row of matches) {
    const key = searchIntent(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const rows = matches.filter((row) => intent === 'all' || searchIntent(row) === intent)
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    ...(!imported && { timeStyle: 'medium' }),
    timeZone: 'UTC',
  })
  return (
    <Dialog
      title={t('dmPages') + ' · ' + data.domains[index]}
      close={close}
      closeLabel={t('close')}
      settled
    >
      <div className="stack dm-evidence">
        <div className="feature-row">
          <Select<MatchGroup>
            label={t('dmProofGroup')}
            value={group}
            options={options.map((value) => ({ value, label: t(value) }))}
            change={(value) => {
              select(value)
              filter('all')
            }}
          />
          <Select<IntentFilter>
            label={t('kwIntent')}
            value={intent}
            options={[...counts].map(([value, n]) => ({
              value,
              label: t(intents[value]) + ' · ' + n.toLocaleString(locale),
            }))}
            change={filter}
          />
        </div>
        <div className="sub">
          {group === 'dmExclusive'
            ? t('dmProofExclusive')
            : group !== 'dmFound' && t('dmProofBase', { domain: data.domains[anchor] ?? '' })}
          <div>{t(imported ? 'dmSampleNote' : 'dmCoverage')}</div>
        </div>
        <span role="status">{t('doMatches', { n: rows.length, total: matches.length })}</span>
        {!rows.length && <Notice title={t('dmNoProof')} icon="search" />}
        <Paged items={rows} most={10} of={group + intent}>
          {(shown) => (
            <ul className="feature-plain dm-pages">
              {shown.map((row) => {
                const { latest, phrase } = row
                return (
                  <li key={phrase}>
                    <strong>
                      <bdi>{phrase}</bdi> · {t(intents[searchIntent(row)])}
                    </strong>
                    <div className="sub">
                      {t(imported?.channel === 'paid' ? 'dmPaid' : 'kwOrganic')} ·{' '}
                      {imported?.source ?? t(readingLabel(latest.source))} ·{' '}
                      {date.format(latest.observedAt)} UTC · {t('kwDepth')} {latest.depth}
                    </div>
                    {data.domains.map((domain, i) => {
                      const rank = latest.ranks[i]
                      const url = latest.urls?.[i]
                      return (
                        <div key={domain} className="dm-market-hit">
                          <span>
                            <bdi>{domain}</bdi> ·{' '}
                            {latest.observed?.[i] === false
                              ? t('dmUncertain')
                              : rank == null
                                ? t('doMiss')
                                : '#' + rank}
                          </span>
                          {rank != null && url && (
                            <a target="_blank" rel="noopener noreferrer" href={url} title={url}>
                              <bdi>{url}</bdi>
                            </a>
                          )}
                        </div>
                      )
                    })}
                  </li>
                )
              })}
            </ul>
          )}
        </Paged>
      </div>
    </Dialog>
  )
}

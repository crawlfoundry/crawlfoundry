import { useState } from 'react'
import { Badge, Button, Icon, Panel } from '@crawlfoundry/ui'
import type { Comparison } from '@crawlfoundry/contracts/keywords'
import { overlaps } from './domains-data.ts'
import { usePoolHidden } from './competitor-pool.tsx'
import { poolHost } from '@crawlfoundry/contracts/competitors'
import { displayDate, usePage } from './context.ts'

export function Suggestions({
  items,
  add,
}: {
  items: (Comparison['suggestions'][number] & { gaps?: number })[]
  add: (domain: string) => void
}) {
  const { t } = usePage()
  const [all, expand] = useState(false)
  const shown = all ? items : items.slice(0, 3)
  return (
    <Panel title={t('dmSuggested')}>
      <div className="feature-list">
        {shown.map(({ domain, keywords, shared, behind, ahead, gaps }) => (
          <Button key={domain} variant="row" onClick={() => add(domain)}>
            <span>
              <bdi>{domain}</bdi>
              <span className="sub dm-caption">
                <span>{t('dmHits', { count: keywords })}</span>
                {shared !== undefined && <span>{t('dmSharedCount', { count: shared })}</span>}
                {!!gaps && <span>{t('dmGapCount', { count: gaps })}</span>}
                {behind ? (
                  <Badge tone="amber">{t('dmRivalAhead', { count: behind })}</Badge>
                ) : ahead ? (
                  <Badge tone="teal">{t('dmYouAhead', { count: ahead })}</Badge>
                ) : null}
              </span>
            </span>
            <Icon name="next" />
          </Button>
        ))}
        {items.length > 3 && (
          <Button
            variant="row"
            aria-expanded={all}
            icon={all ? 'up' : 'down'}
            onClick={() => expand(!all)}
          >
            {all ? t('dmSuggestionsLess') : t('dmSuggestionsAll', { count: items.length })}
          </Button>
        )}
      </div>
    </Panel>
  )
}

export function Discover({
  data,
  targets,
  add,
}: {
  data: Comparison
  targets: string[]
  add: (domain: string) => void
}) {
  const { t, site, locale, openSite } = usePage()
  // Hosts hidden in the competitor pool stay out of every suggestion.
  const hidden = usePoolHidden()
  const suggestions = data.suggestions
    .filter((v) => !overlaps(v.domain, targets) && !hidden.has(poolHost(v.domain)))
    .map((item) => ({
      ...item,
      ...(item.shared !== undefined &&
        item.keywords > item.shared && { gaps: item.keywords - item.shared }),
    }))
  const initial = targets.length === 1
  const items = <Suggestions items={suggestions} add={add} />
  if (!initial) return suggestions.length ? <div className="dm-examples">{items}</div> : null
  const recent = [...data.rows].sort((a, b) => b.latest.observedAt - a.latest.observedAt).slice(0, 3)
  return (
    <>
      <div className="feature-row split">
        <h2>{t('dmStart')}</h2>
        <Badge icon="search">{t('dmTerms', { count: data.total })}</Badge>
      </div>
      <div className={suggestions.length ? 'feature-pair dm-examples' : 'dm-examples'}>
        <Panel title={t('dmRecent', { domain: site.domain })}>
          <div className="feature-list">
            {recent.map(({ id, phrase, latest }) => (
              <Button
                variant="row"
                icon="search"
                key={id}
                onClick={() => openSite(site, '/keyword', { term: id, origin: 'database' })}
              >
                <span>
                  <bdi>{phrase}</bdi>
                  <span className="sub dm-caption">
                    <span>{displayDate(latest.observedAt, locale)}</span>
                    <span>
                      {latest.ranks[0]
                        ? t('kwPosition') + ' ' + latest.ranks[0]
                        : latest.observed?.[0] === false
                          ? t('srpUnknown')
                          : t('kwNoHit', { n: latest.depth })}
                    </span>
                  </span>
                </span>
                <Icon name="next" />
              </Button>
            ))}
          </div>
        </Panel>
        {suggestions.length > 0 && items}
      </div>
    </>
  )
}

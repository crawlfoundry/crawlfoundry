import type { ReactNode } from 'react'
import { Button, Icon } from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { QuoteDiscovery, RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
import { AiRequests, answerEngines } from './ai-requests.tsx'
import { usePage } from './context.ts'
import type { Purchases } from './keyword-discovery-buy.tsx'
import { usePrice, type Discovery } from './keyword-discovery-data.ts'
import type { sourceLabels } from './keyword-discovery-table.tsx'
import { sourceIcon } from './keyword-discovery-view.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { SearchesYear } from './searches-year.tsx'
import { KnownMark, Searches } from './visibility-find-list.tsx'
import { demandOf, type Question, type Similar } from './visibility-find-rows.ts'
import { Detail } from './visibility-split.tsx'

const verdicts = {
  searched: ['kfDemandVerdict', 'kfDemandStep'],
  asked: ['kfAskedVerdict', 'kfDemandStep'],
  cited: ['kfCitedVerdict', 'kfCitedStep'],
  unknown: ['kfUnknownVerdict', 'kfUnknownStep'],
  low: ['kfLowVerdict', 'kfLowStep'],
  unrelated: ['kfUnrelatedVerdict', 'kfUnrelatedStep'],
} as const satisfies Record<string, readonly [Label, Label]>
const similarShown = 8

// One found question beside the list: is it worth an answer, and what to do next.
export function FindDetail({
  discovery,
  run,
  purchases,
  lead,
  row,
  watched,
  watch,
  plan,
  labels,
  open,
}: {
  discovery: Discovery
  run: RunSummary
  purchases: Purchases
  // The question this wording belongs to. Often the same one.
  lead: Question
  row: Similar
  // The watched question of this market with the same words.
  watched: DocumentId | undefined
  // Left out without the right to do it.
  watch: ReactNode
  plan: (() => void) | undefined
  labels: typeof sourceLabels
  open: (key: string | undefined) => void
}) {
  const { t, locale, site, openSite } = usePage()
  const group = lead.group ?? 'unknown'
  // Its own figures decide, the group belongs to the strongest wording.
  const state = group === 'unrelated' ? group : demandOf(row)
  const good = state === 'searched' || state === 'asked' || state === 'cited'
  const cited = row.citations ?? []
  const [verdict, step] = verdicts[state]
  const request: QuoteDiscovery | undefined =
    site.canStart && !row.metrics && group !== 'unrelated'
      ? { kind: 'metrics', keys: [row.key] }
      : undefined
  const price = usePrice(discovery, run, request)
  const numbers = request && price.data?.blocked !== 'unavailable' && !price.isError
  const place = [
    new Intl.DisplayNames(locale, { type: 'region' }).of(run.market),
    new Intl.DisplayNames(locale, { type: 'language' }).of(run.language),
  ].filter(Boolean)
  const others = [lead, ...(lead.variants ?? [])].filter((one) => one.key !== row.key)
  const { position } = row
  return (
    <Detail
      title={<bdi>{row.phrase}</bdi>}
      sub={place.join(' · ')}
      close={() => open(undefined)}
      tools={watch}
    >
      <section className="kv-part kf-verdict" aria-label={t('kfWorth')}>
        <p>
          <strong className={good ? 'kf-good' : undefined}>{t(verdict)}</strong>{' '}
          <span className="sub">
            {good && position
              ? t('kfRanked', { position: Math.round(position.position) })
              : t(row.metrics && state === 'unknown' ? 'kfNoNumberStep' : step)}
          </span>
        </p>
        {(numbers || plan) && (
          <div className="kv-part-foot">
            {numbers && (
              <Button
                review={price.data?.maximumCents}
                icon="chart"
                disabled={purchases.busy || !price.data || price.data.blocked === 'pending'}
                onClick={() => purchases.start(request, price.data)}
              >
                {t('kfGetNumbers')}
                {price.data && (
                  <small>{t('ppAtMostPrice', { price: euro(price.data.maximumCents, locale) })}</small>
                )}
              </Button>
            )}
            {plan && (
              <Button icon="pages" onClick={plan}>
                {t('cgPlan')}
              </Button>
            )}
          </div>
        )}
      </section>
      <section className="kv-part kf-searches" aria-label={t('ktSearches')}>
        <h3>
          <span title={t('kfSearchesNote')}>{t('ktSearches')}</span>
          <b>
            <Searches row={row} />
          </b>
        </h3>
        <SearchesYear trend={row.metrics?.trend ?? []} />
      </section>
      {(row.aiRequests || cited.length > 0 || row.sources.includes('ai_answers')) && (
        <section className="kv-part kf-searches" aria-label={t('kfAnswers')}>
          <h3>
            {t('kfAiRequests')}
            <b>
              <AiRequests row={row} />
            </b>
          </h3>
          {cited.length > 0 && (
            <ul className="kf-origin">
              {cited.map(({ engine, place }) => (
                <li key={engine}>
                  <Icon name="link" />
                  {t('kfCited', { engine: answerEngines[engine], place })}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {others.length > 0 && (
        <section className="kv-part" aria-label={t('kfSimilarTitle')}>
          <h3 title={t('kfSimilarNote')}>
            {t('kfSimilarTitle')} <span className="sub">{others.length.toLocaleString(locale)}</span>
          </h3>
          <ul className="kf-others">
            {others.slice(0, similarShown).map((one) => (
              <li key={one.key}>
                <Button variant="link" onClick={() => open(one.key)}>
                  <bdi>{one.phrase}</bdi>
                </Button>
                <Searches row={one} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="kv-part" aria-label={t('kfSource')}>
        <h3>{t('kfSource')}</h3>
        <ul className="kf-origin">
          {row.sources.map((source) => (
            <li key={source}>
              <Icon name={sourceIcon[source]} />
              {t(labels[source])}
            </li>
          ))}
        </ul>
        {(watched || row.saved) && (
          <div className="kv-part-foot kf-counterpart">
            <span>
              <KnownMark watched={!!watched} saved={row.saved} />{' '}
              {t(watched ? 'kfIsWatched' : 'kfIsSaved')}
            </span>
            {watched && (
              <Button
                variant="link"
                icon="right"
                onClick={() => openSite(site, '/ki/prompts', { entry: watched })}
              >
                {t('kfToWatched')}
              </Button>
            )}
          </div>
        )}
      </section>
    </Detail>
  )
}

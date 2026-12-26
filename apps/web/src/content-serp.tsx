import { useState } from 'react'
import { Market, Phrase, normalize, type KeywordRow } from '@crawlfoundry/contracts/keywords'
import { Button, Dialog, Field } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { titleEvidence } from '@crawlfoundry/contracts/content-signals'
import { PageContext } from './content-knowledge.tsx'
import type { QueryContext } from './content-queries.tsx'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { MarketFields } from './keyword-dialogs.tsx'
import { SearchResults } from './keyword-detail-results.tsx'
import { Intent, MarketInfo } from './keyword-library-view.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { periodStart } from './period.ts'
import { useSiteOptions } from './site-options.ts'

type Page = QueryContext['page']
type Selection = Market & { phrase: string }

function Results({ page, selection }: { page: Page; selection: KeywordRow | Selection }) {
  const { t, site, locale, client, search } = usePage()
  const [knowledge, reveal] = useState(false)
  const { phrase, market, language, device, location, engine } = selection
  const query = useSiteQuery(
    ['content-serp', 'id' in selection ? [selection.id, selection.version] : selection],
    async (signal) => {
      let id = 'id' in selection ? selection.id : undefined
      if (!id) {
        const match = await client.lookupKeywords(
          { market, language, device, location, engine, phrases: [phrase] },
          signal,
        )
        if (match.workspaceId !== site.workspaceId || match.ids.length !== 1)
          throw new RequestError('forbidden')
        id = match.ids[0] ?? undefined
      }
      if (!id) return null
      const data = await client.keyword(id, signal)
      const { entry } = data
      if (data.workspaceId !== site.workspaceId || entry.id !== id) throw new RequestError('forbidden')
      if (
        normalize(entry.phrase) !== normalize(phrase) ||
        entry.market !== market ||
        entry.language !== language ||
        entry.device !== device ||
        entry.engine !== engine ||
        normalize(entry.location ?? '') !== normalize(location ?? '')
      )
        throw new RequestError('conflict')
      return data
    },
  )
  return (
    <ResultPanel query={query}>
      {(data) => {
        const now = Date.now()
        const since = periodStart(search.zeit ?? '30', now)
        const results = data?.results
        if (!data || !results || results.observedAt < since || results.observedAt > now)
          return <p role="status">{t('ctNoResults')}</p>
        const address =
          'address' in page
            ? page.address && URL.parse(page.address)?.href
            : new URL(page.path, site.origin ?? 'https://' + site.domain).href
        if (!address) return <p>{t('ctAmbiguous')}</p>
        const title = 'facts' in page && page.facts?.titles === 1 ? page.facts.title : null
        const { rank, questions, checked, total, titleMatch } = titleEvidence(
          results.value.results,
          address,
          title,
          phrase,
        )
        if ('id' in selection) {
          // A domain's best result can belong to a different URL. Compare
          // the observed page with its own hit in the same saved result set.
          const position = selection.position
          if (
            !position ||
            !rank ||
            selection.version !== data.entry.version ||
            position.observedAt !== results.observedAt ||
            position.source !== results.source ||
            position.depth !== results.value.depth ||
            position.organic !== rank ||
            position.url !== address ||
            !results.value.results.some(
              (hit) => hit.organic === rank && hit.absolute === position.absolute && hit.url === address,
            )
          )
            return <p>{t('ctRankingChanged')}</p>
        }
        const metrics = data.entry.metrics
        return (
          <div className="stack ct-compare-query">
            <div>
              <strong>
                <bdi>{phrase}</bdi>
              </strong>
              <MarketInfo row={data.entry} />
              <p className="sub">
                {displayDate(results.observedAt, locale)} · {t(readingLabel(results.source))}
              </p>
              {metrics?.value.intent && metrics.observedAt >= since && metrics.observedAt <= now && (
                <div className="feature-row sub">
                  {t('kwIntent')} <Intent row={data.entry} /> {displayDate(metrics.observedAt, locale)} ·{' '}
                  {t(readingLabel(metrics.source))}
                </div>
              )}
            </div>
            <div>
              <bdi>{address}</bdi>
              <p>
                {rank
                  ? t(rank === 1 ? 'ctFirst' : 'ctDistance', { rank, count: rank - 1 })
                  : t('ctOutsideResults', { depth: results.value.depth })}
              </p>
            </div>
            <section className="stack compact">
              <h3>{t('ctTitleCheck')}</h3>
              {title && (
                <strong>
                  <bdi>{title}</bdi>
                </strong>
              )}
              <p>
                {t(
                  titleMatch === null
                    ? 'ctTitleUnknown'
                    : titleMatch
                      ? 'ctTitleMatches'
                      : 'ctTitleDiffers',
                )}
              </p>
              {rank !== 1 && <p>{t('ctQuestionScope', { count: checked, total })}</p>}
              {questions.map((item) => (
                <p key={item.absolute}>
                  {t('kwPosition')} {item.organic} · <bdi>{item.title}</bdi>
                </p>
              ))}
              <p className="sub">{t('ctQuestionLimit')}</p>
              {site.modules?.includes('knowledge') &&
                (knowledge ? (
                  <PageContext path={page.path} />
                ) : (
                  <Button onClick={() => reveal(true)}>{t('ctKnowledge')}</Button>
                ))}
            </section>
            <SearchResults data={data} />
          </div>
        )
      }}
    </ResultPanel>
  )
}

function Lookup({ page, suggestion, initial }: { page: Page; suggestion: string; initial: Market }) {
  const { t } = usePage()
  const [market, setMarket] = useState(initial)
  const [term, change] = useState(suggestion)
  const [selection, select] = useState<Selection>()
  const phrase = Phrase.safeParse(term).data
  const region = Market.safeParse({ ...market, location: market.location?.trim() || null }).data
  if (selection)
    return (
      <div className="stack">
        <Button icon="left" variant="link" onClick={() => select(undefined)}>
          {t('ctChangeSearch')}
        </Button>
        <Results page={page} selection={selection} />
      </div>
    )
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (phrase && region) select({ ...region, phrase })
      }}
    >
      <p>{t('ctStoredOnly')}</p>
      <Field label={t('keyword')} value={term} type="text" maxLength={180} change={change} />
      <MarketFields value={market} change={setMarket} />
      <Button type="submit" disabled={!phrase || !region}>
        {t('ctReadResults')}
      </Button>
    </form>
  )
}

function ChooseMarket({ page, suggestion }: { page: Page; suggestion: string }) {
  const options = useSiteOptions()
  return (
    <ResultPanel query={options}>
      {({ market, language }) => (
        <Lookup
          page={page}
          suggestion={suggestion}
          initial={{ market, language, device: 'desktop', engine: 'google', location: null }}
        />
      )}
    </ResultPanel>
  )
}

export function CompareResults({
  page,
  row,
  suggestion,
}: {
  page: Page
  row?: KeywordRow
  suggestion?: string | undefined
}) {
  const { t } = usePage()
  const [open, show] = useState(false)
  return (
    <>
      <Button
        variant={row ? 'link' : 'ghost'}
        aria-label={row ? t('ctSerp') + ' · ' + row.phrase : t('ctSerp')}
        onClick={() => show(true)}
      >
        {t('ctSerp')}
      </Button>
      {open && (
        <Dialog dismissible title={t('ctSerp')} close={() => show(false)} closeLabel={t('close')}>
          {row ? (
            <Results page={page} selection={row} />
          ) : (
            <ChooseMarket page={page} suggestion={Phrase.safeParse(suggestion).data ?? ''} />
          )}
        </Dialog>
      )}
    </>
  )
}

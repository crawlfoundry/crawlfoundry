import { useState } from 'react'
import { Badge, Button, Check, Dialog, Field } from '@crawlfoundry/ui'
import {
  ModifyKeywords,
  type Comparison,
  type ComparisonRow,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { rankedPages, standing } from './domains-data.ts'
import { useCommand, ResultPanel, useSiteQuery } from './feature-state.tsx'
import { Intent, MarketInfo } from './keyword-library.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { Paged } from './paged.tsx'

export function LandingPages({
  row,
  data,
  rival,
  market,
  close,
}: {
  row: ComparisonRow
  data: Comparison
  rival: number
  market: Market
  close: () => void
}) {
  const { t, site, locale, openSite, client, search } = usePage()
  const query = useSiteQuery(
    ['comparison-pages', row.id, row.version, row.latest, market, data.domains],
    async (signal) => {
      const detail = await client.keyword(row.id, signal)
      // A filtered comparison may refer to a different depth than the newest reading.
      let pages = rankedPages(detail, data, row, market)
      if (
        !pages &&
        search.origin === 'tracking' &&
        search.rnDepth &&
        detail.workspaceId === data.workspaceId &&
        detail.entry.id === row.id &&
        detail.entry.version === row.version
      ) {
        const {
          id,
          version,
          latest: { observedAt, source, depth: minimumDepth },
        } = row
        const saved = await client.keywordResults(
          { id, version, observedAt, source, minimumDepth },
          signal,
        )
        if (saved.id !== id || saved.workspaceId !== data.workspaceId || saved.version !== version)
          throw new RequestError('conflict')
        pages = rankedPages({ ...detail, results: saved.results }, data, row, market)
      }
      if (!pages) throw new RequestError('conflict')
      return { entry: detail.entry, pages }
    },
  )
  const { run, pending, retryable, problem } = useCommand()
  return (
    <Dialog
      title={row.phrase}
      close={() => {
        if (!pending) close()
      }}
      closeLabel={t('close')}
    >
      <ResultPanel query={query}>
        {({ entry, pages }) => (
          <div className="stack dm-evidence">
            <div className="stack compact">
              <div className="feature-row split">
                <strong>
                  {t(standing(row.latest, rival))} · <bdi>{data.domains[rival]}</bdi>
                </strong>
                <MarketInfo row={entry} />
              </div>
              <div className="sub">
                {displayDate(row.latest.observedAt, locale)} · {t(readingLabel(row.latest.source))} ·{' '}
                {t('kwDepth')} {row.latest.depth}
              </div>
            </div>
            <Paged items={pages} most={4}>
              {(shown, first) => (
                <ul className="feature-plain dm-pages">
                  {shown.map(({ domain, hit }, i) => (
                    <li key={domain}>
                      <div className="feature-row split">
                        <strong>
                          <bdi>{domain}</bdi>
                        </strong>
                        {hit ? (
                          <Badge
                            tone={first + i === 0 ? 'teal' : first + i === rival ? 'blue' : 'neutral'}
                          >
                            {t('kwOrganic')} {hit.organic} · {t('kwAbs')} {hit.absolute}
                          </Badge>
                        ) : (
                          <span className="sub">
                            {row.latest.observed?.[first + i] === false
                              ? t('dmUncertain')
                              : t('kwNoHit', { n: row.latest.depth })}
                          </span>
                        )}
                      </div>
                      {hit?.title && (
                        <div className="truncate" title={hit.title}>
                          <bdi>{hit.title}</bdi>
                        </div>
                      )}
                      {hit?.cut ? (
                        <CutAddress host={new URL(hit.url).hostname} />
                      ) : (
                        hit && (
                          <a
                            className="truncate"
                            href={hit.url}
                            title={hit.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <bdi>{hit.url}</bdi>
                          </a>
                        )
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Paged>
            <p className="sub">{t('kwRankingHint')}</p>
            {entry.metrics && (entry.metrics.value.intent || entry.metrics.value.volume !== null) && (
              <div className="feature-row">
                {entry.metrics.value.intent && <Intent row={entry} />}
                {entry.metrics.value.volume !== null && (
                  <span>
                    {t('kwVolume')} · {entry.metrics.value.volume.toLocaleString(locale)}
                  </span>
                )}
                <span className="sub">{displayDate(entry.metrics.observedAt, locale)}</span>
              </div>
            )}
            {problem}
            <div className="actions">
              <Button
                icon="search"
                disabled={pending}
                onClick={() =>
                  openSite(site, '/keyword', {
                    term: row.id,
                    origin: search.origin === 'tracking' ? 'tracking' : 'database',
                    zeit: search.zeit,
                    rnDepth: search.rnDepth,
                  })
                }
              >
                {t('kwDetails')}
              </Button>
              {entry.tracked ? (
                <Badge tone="teal">{t('kwTracked')}</Badge>
              ) : (
                site.canStart && (
                  <Button
                    icon="plus"
                    disabled={pending || retryable}
                    onClick={() =>
                      run(
                        () =>
                          client.modifyKeywords({
                            targets: [{ id: row.id, version: row.version }],
                            change: { type: 'track', enabled: true },
                          }),
                        close,
                      )
                    }
                  >
                    {t('kwStartTracking')}
                  </Button>
                )
              )}
            </div>
          </div>
        )}
      </ResultPanel>
    </Dialog>
  )
}

export function KeywordList({
  rows,
  close,
}: {
  rows: ComparisonRow[]
  close: (changed?: number) => void
}) {
  const { client, site, t } = usePage()
  const { run, pending, problem, retryable } = useCommand()
  const [name, write] = useState('')
  const [ids, select] = useState(() => (rows.length <= 100 ? rows.map((row) => row.id) : []))
  const targets = rows.filter(({ id }) => ids.includes(id)).map(({ id, version }) => ({ id, version }))
  const input = ModifyKeywords.safeParse({ targets, change: { type: 'add', list: name } })
  const disabled = pending || retryable
  const cancel = () => {
    if (!pending) close()
  }
  return (
    <Dialog title={t('kwAddList')} close={cancel} closeLabel={t('close')}>
      <form
        className="stack dm-evidence"
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled || !input.success || !site.canStart) return
          run(async () => {
            const result = await client.modifyKeywords(input.data)
            if (
              result.workspaceId !== site.workspaceId ||
              result.ids.length !== targets.length ||
              targets.some(({ id }, index) => result.ids[index] !== id) ||
              result.changed > targets.length
            )
              throw new RequestError('proxy')
            return result.changed
          }, close)
        }}
      >
        <Field
          label={t('kwList')}
          type="text"
          maxLength={64}
          value={name}
          change={write}
          disabled={disabled}
        />
        <div className="stack compact">
          <div className="feature-row split">
            <strong>{t('kwSelected', { count: ids.length })}</strong>
            {(ids.length > 0 || rows.length <= 100) && (
              <Button
                variant="link"
                disabled={disabled}
                onClick={() => select(ids.length ? [] : rows.map((r) => r.id))}
              >
                {t(ids.length ? 'kwClear' : 'kwPageAll')}
              </Button>
            )}
          </div>
          {rows.length > 100 && <div className="sub">{t('dmSelectLimit')}</div>}
          <Paged items={rows} most={9}>
            {(shown) => (
              <div className="dm-list" role="group" aria-label={t('kwTotal')}>
                {shown.map(({ id, phrase }) => (
                  <Check
                    key={id}
                    label={phrase}
                    checked={ids.includes(id)}
                    disabled={disabled || (ids.length >= 100 && !ids.includes(id))}
                    change={(checked) =>
                      select(checked ? [...ids, id] : ids.filter((item) => item !== id))
                    }
                  />
                ))}
              </div>
            )}
          </Paged>
        </div>
        {problem}
        <div className="actions end">
          <Button onClick={cancel} disabled={pending}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="primary" icon="bookmark" disabled={disabled || !input.success}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

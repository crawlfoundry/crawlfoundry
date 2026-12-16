import { measuredWindow } from './monitor-report-data.ts'
import { useState } from 'react'
import { Badge, Button, Check, DataTable, Notice, Panel, Select } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage } from './context.ts'
import { RequestError } from './api.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useObservedPages } from './content-source.tsx'
import type { Region } from './keyword-research-opportunities.ts'
import type { StoreTerms } from './keyword-research-sources.tsx'
import { candidateQueries, selectionLimit, unsavedQueries } from './keyword-page-data.ts'

type Actions = { research: (terms: string[]) => void; save: StoreTerms }
type Props = Actions & { region: Region; snapshot: GoogleReport | undefined; stale: boolean }

function Suggestions({ rows, save, research }: Actions & { rows: SearchResult[] }) {
  const { t, locale, site } = usePage()
  const [picked, set] = useState<string[]>([])
  const terms = picked.filter((term) => rows.some((row) => row.name === term))
  return (
    <>
      <DataTable
        rows={rows}
        identify={(row) => row.name}
        caption={t('krPagePanel')}
        empty={null}
        columns={[
          {
            id: 'query',
            title: t('keyword'),
            mobile: true,
            display: (row) => (
              <Check
                label={row.name}
                checked={terms.includes(row.name)}
                disabled={!terms.includes(row.name) && terms.length >= selectionLimit}
                change={(on) =>
                  set(on ? [...terms, row.name] : terms.filter((term) => term !== row.name))
                }
              />
            ),
          },
          {
            id: 'clicks',
            numeric: true,
            title: t('msClicks'),
            display: (row) => row.clicks.toLocaleString(locale),
          },
          {
            id: 'impressions',
            mobile: true,
            numeric: true,
            title: t('msImpressions'),
            display: (row) => row.impressions.toLocaleString(locale),
          },
          {
            id: 'position',
            numeric: true,
            title: t('msPosition'),
            display: (row) => row.position?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–',
          },
        ]}
      />
      <div className="feature-footer feature-row split feature-wrap">
        <span className="sub">
          {t('krPickLimit')} · {terms.length}/{selectionLimit}
        </span>
        <div className="actions">
          {site.canStart && (
            <Button
              icon="bookmark"
              disabled={!terms.length}
              onClick={() => save(terms, false, 'search_console')}
            >
              {t('kwSave')}
            </Button>
          )}
          <Button icon="search" disabled={!terms.length} onClick={() => research(terms)}>
            {t('krStartMany')}
          </Button>
        </div>
      </div>
    </>
  )
}

function FromSearch({
  snapshot,
  region,
  path,
  stale,
  ...actions
}: Props & { path?: string | undefined; snapshot: GoogleReport }) {
  const { site, t, client, locale } = usePage()
  const [near, focus] = useState(false)
  const [start, advance] = useState(0)
  const rows = candidateQueries(snapshot, site, path, near)
  const { market, language, device } = region
  const query = useSiteQuery(
    ['unsaved-queries', market, language, device, path, near, start, snapshot.current.period],
    (signal) =>
      unsavedQueries(rows, start, async (phrases) => {
        signal.throwIfAborted()
        const result = await client.lookupKeywords(
          { market, language, device, engine: 'google', location: null, phrases },
          signal,
        )
        if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
        return result.ids
      }),
    rows.length > 0,
  )
  return (
    <>
      <div className="feature-pad stack compact">
        <div className="feature-row split feature-wrap">
          <div className="feature-row feature-wrap">
            <Badge icon="search">{t('krConsole')}</Badge>
            <span className="sub">
              {t('krFromGsc', measuredWindow(snapshot.current))} · {t('krGoogleOnly')}
            </span>
            {snapshot.partial && <Badge>{t('partial')}</Badge>}
          </div>
          <Check
            label={t('krBand')}
            checked={near}
            change={(v) => {
              focus(v)
              advance(0)
            }}
          />
        </div>
        {stale && <Notice tone="amber" icon="clock" title={t('krGscSaved')} />}
        {path && <span className="sub">{t('krOnlyPairs')}</span>}
        <span className="sub">
          {t('krPageIntro')}{' '}
          {t('krSavedCheck', {
            market: new Intl.DisplayNames(locale, { type: 'region' }).of(market) ?? market,
            language: new Intl.DisplayNames(locale, { type: 'language' }).of(language) ?? language,
            device: t(device === 'desktop' ? 'kwDesktop' : 'kwMobile'),
          })}
        </span>
      </div>
      {!rows.length ? (
        <p role="status" className="feature-pad sub">
          {t(path && !near ? 'krNoPairs' : 'krNoQueries')}
        </p>
      ) : (
        <ResultPanel query={query}>
          {({ results, cursor }) => (
            <>
              {results.length ? (
                <Suggestions
                  key={JSON.stringify([near, start, market, language, device])}
                  rows={results}
                  {...actions}
                />
              ) : (
                <p role="status" className="feature-pad sub">
                  {t('krNewNone')}
                </p>
              )}
              {(start > 0 || cursor < rows.length) && (
                <div className="feature-footer actions">
                  {start > 0 && <Button onClick={() => advance(0)}>{t('krEarlierFirst')}</Button>}
                  {cursor < rows.length && (
                    <Button onClick={() => advance(cursor)}>{t('krNextBatch')}</Button>
                  )}
                </div>
              )}
            </>
          )}
        </ResultPanel>
      )}
    </>
  )
}

function PageSource({ summary, ...props }: Props & { summary: AuditSummary }) {
  const { site, t, locale, search, openSite } = usePage()
  const result = useObservedPages(summary)
  if (!result.pages)
    return (
      <>
        <div className="feature-pad">{result.status}</div>
        {!search.url && !search.report && props.snapshot && (
          <FromSearch {...props} snapshot={props.snapshot} />
        )}
      </>
    )
  const pages = result.pages.toSorted((a, b) => a.path.localeCompare(b.path, locale))
  const selected =
    search.report === summary.auditId ? pages.find((item) => item.urlId === search.url) : undefined
  const invalid = !!(search.url || search.report) && !selected
  const titleOf = (item: PageInsight) =>
    item.facts?.titles === 1 ? Phrase.safeParse(item.facts.title).data : undefined
  const title = selected && titleOf(selected)
  return (
    <>
      <div className="feature-pad stack compact">
        <label className="field">
          {t('krPagePicker')}
          <Select
            label={t('krPagePicker')}
            value={invalid ? 'missing' : (selected?.urlId ?? '')}
            options={[
              { value: '', label: t('krWhole') },
              ...(invalid ? [{ value: 'missing', label: t('notAvailable') }] : []),
              ...pages.map((item) => ({
                value: item.urlId,
                label: [titleOf(item), item.path].filter(Boolean).join(' · '),
              })),
            ]}
            change={(value) => {
              const match = pages.find((item) => item.urlId === value)
              if (value && !match) return
              openSite(site, '/keywords', {
                ...search,
                report: match ? summary.auditId : undefined,
                url: match?.urlId,
              })
            }}
          />
        </label>
        <span className="sub">
          {t('krAudited', { date: displayDate(summary.checkedAt, locale) })}
          {summary.coverage === 'partial' && ' · ' + t('partial')}
        </span>
        {invalid ? (
          <Notice title={t('krPageMismatch')} />
        ) : selected ? (
          <div className="feature-row feature-wrap split">
            {site.modules?.includes('content') ? (
              <Button
                variant="link"
                onClick={() =>
                  openSite(site, '/content', {
                    report: summary.auditId,
                    url: selected.urlId,
                    ansicht: 'leistung',
                  })
                }
              >
                {selected.path}
              </Button>
            ) : (
              <bdi>{selected.path}</bdi>
            )}
            {title && (
              <Button icon="search" onClick={() => props.research([title])}>
                {t('krTitleSearch')}
              </Button>
            )}
            <span className="sub">{t(title ? 'krTitleNote' : 'krTitleMissing')}</span>
          </div>
        ) : (
          !props.snapshot && <p className="sub">{t('krTitlesOnly')}</p>
        )}
      </div>
      {!invalid && props.snapshot && (
        <FromSearch
          key={selected?.urlId ?? 'all'}
          {...props}
          snapshot={props.snapshot}
          path={selected?.path}
        />
      )}
    </>
  )
}

export function WebsiteSuggestions(props: Props) {
  const { site, t, search, go, path } = usePage()
  const [expanded, toggle] = useState(!!search.url)
  const latest = site.latest
  const summary =
    latest &&
    latest.workspaceId === site.workspaceId &&
    latest.domain === site.domain &&
    latest.source !== 'sample' &&
    latest.pagesChecked > 0
      ? latest
      : null
  const selected = search.url !== undefined || search.report !== undefined
  if (!summary && !props.snapshot && !selected) return null
  const open = expanded || selected
  return (
    <Panel
      className="kwr-page-ideas"
      title={t('krPagePanel')}
      tools={
        <Button
          icon={open ? 'close' : 'search'}
          aria-expanded={open}
          onClick={() => {
            if (selected) go(path, { ...search, url: undefined, report: undefined }, true)
            toggle(!open)
          }}
        >
          {t(open ? 'close' : 'krViewList')}
        </Button>
      }
    >
      {open &&
        (summary ? (
          <PageSource {...props} summary={summary} />
        ) : selected ? (
          <Notice title={t('krPageMismatch')} />
        ) : (
          props.snapshot && <FromSearch {...props} snapshot={props.snapshot} />
        ))}
    </Panel>
  )
}

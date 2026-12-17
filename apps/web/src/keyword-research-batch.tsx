import { measuredWindow } from './monitor-report-data.ts'
import { useState } from 'react'
import {
  Button,
  DataTable,
  Dialog,
  PageHeader,
  Notice,
  Panel,
  TextArea,
  type Column,
} from '@crawlfoundry/ui'
import { pageSize, type KeywordId, type Position } from '@crawlfoundry/contracts/keywords'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { ImportError } from './import-fields.tsx'
import { readEntries } from './keyword-input.ts'
import { SearchResults } from './keyword-detail-results.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { positionText } from './keyword-library.tsx'
import { KeywordOrderButton, useKeywordOrders } from './keyword-orders.tsx'
import { checkTerms } from './keyword-research-check.ts'
import { batchReadings, exactQuery, type Idea } from './keyword-research-data.ts'
import { auditPaths } from './keyword-research-audit.ts'
import { regionParams, type Region } from './keyword-region.ts'
import { RequestError } from './api.ts'
import { searchSnapshot } from './source-measurement.ts'
import { useSourceWindow } from './window-report.tsx'

export type Save = (terms: string[], tracked: boolean, topic?: string) => void
type Props = { selection: Region; initial: string[]; close: () => void; save: Save; audit: Idea[] }

export function Batch({ selection, initial, close, save, audit }: Props) {
  const { t, site, locale } = usePage()
  const [text, edit] = useState(initial.join('\n'))
  const [terms, check] = useState<string[]>(initial)
  const [error, warn] = useState<unknown>()
  const { market, language, device } = selection
  function submit() {
    try {
      const entries = readEntries(text, false)
      if (entries.length > pageSize) warn('limit')
      else check(entries.map((entry) => entry.phrase))
    } catch (error) {
      warn(error)
    }
  }
  return (
    <>
      <PageHeader title={t('krCheckList')} />
      <Panel className="feature-pad stack compact">
        <div className="feature-row feature-wrap split">
          <strong>
            {site.domain} · Google · {new Intl.DisplayNames(locale, { type: 'region' }).of(market)} ·{' '}
            {new Intl.DisplayNames(locale, { type: 'language' }).of(language)} ·{' '}
            {t(device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
          </strong>
          <Button variant="link" icon="left" onClick={close}>
            {t('keywordResearch')}
          </Button>
        </div>
        <TextArea
          label={t('kwInput')}
          value={text}
          change={(value) => {
            edit(value)
            check([])
            warn(undefined)
          }}
        />
        {error === 'limit' ? (
          <Notice alert tone="red" title={t('krCheckLimit', { count: pageSize })} />
        ) : (
          <ImportError error={error} />
        )}
        <div className="feature-row split feature-wrap">
          <span className="sub">{t('kwOffline')}</span>
          <Button
            variant={terms.length ? 'plain' : 'primary'}
            icon="search"
            disabled={!text.trim() || !!terms.length}
            onClick={submit}
          >
            {t('krCheckOnce')}
          </Button>
        </div>
      </Panel>
      {!!terms.length && (
        <Results phrases={terms} region={{ market, language, device }} save={save} audit={audit} />
      )}
    </>
  )
}

function ReadingDate({ reading }: { reading: Pick<Position, 'source' | 'observedAt'> }) {
  const { t, locale } = usePage()
  return (
    <div className="sub">
      {t(readingLabel(reading.source))} · {displayDate(reading.observedAt, locale)}
    </div>
  )
}

function Results({
  phrases,
  region,
  save,
  audit,
}: {
  phrases: string[]
  region: Region
  save: Save
  audit: Idea[]
}) {
  const page = usePage()
  const { site, t, locale, openSite, search } = page
  const [selected, select] = useState<KeywordId>()
  const query = useSiteQuery(['research-check', region, phrases], (signal) =>
    checkTerms(page, region, phrases, signal),
  )
  const { google, snapshot, stale, allowed, periodTools } = useResearchSnapshot()
  const orders = useKeywordOrders(
    site.canStart && !query.isError && !!query.data?.some((item) => item.detail),
  )
  return (
    <>
      {allowed && google.isError && <ResultPanel query={google}>{() => null}</ResultPanel>}
      {periodTools}
      <ResultPanel query={query}>
        {(items) => {
          const now = Date.now()
          const rows = items.map(({ phrase, detail, shared }) => ({
            phrase,
            ...batchReadings(detail, search.zeit, now, shared),
            query: exactQuery(snapshot?.groups.query ?? [], phrase),
            pages: auditPaths(audit, phrase),
          }))
          const missing = rows.filter((item) => !item.entry).map((item) => item.phrase)
          const saved = rows.flatMap((item) => (item.entry ? [item.entry] : []))
          const selectedRow = rows.find((row) => row.evidence && row.evidence.entry.id === selected)
          const columns: Column<(typeof rows)[number]>[] = [
            {
              id: 'phrase',
              title: t('keyword'),
              mobile: true,
              display: ({ phrase, entry }) => (
                <>
                  {entry ? (
                    <Button
                      variant="link"
                      aria-label={t('krDetails', { term: phrase })}
                      onClick={() =>
                        openSite(site, '/keyword', {
                          term: entry.id,
                          origin: 'research',
                          ...regionParams(entry),
                        })
                      }
                    >
                      <bdi>{phrase}</bdi>
                    </Button>
                  ) : (
                    <strong>
                      <bdi>{phrase}</bdi>
                    </strong>
                  )}
                  <div className="sub">
                    {t(entry ? 'krSavedOnly' : 'krNotSaved')}
                    {entry?.tracked && ' · ' + t('kwTracked')}
                  </div>
                </>
              ),
            },
            {
              id: 'volume',
              title: t('kwVolume'),
              numeric: true,
              mobile: true,
              display: ({ entry, metrics }) => (
                <>
                  {metrics?.value.volume?.toLocaleString(locale) ?? '–'}
                  {metrics ? (
                    <>
                      <ReadingDate reading={metrics} />
                      {!entry && (
                        <div className="sub">
                          {t('krSharedVolume', {
                            device: t(region.device === 'desktop' ? 'kwMobile' : 'kwDesktop'),
                          })}
                        </div>
                      )}
                    </>
                  ) : (
                    entry?.metrics && <div className="sub">{t('rnStale')}</div>
                  )}
                </>
              ),
            },
            {
              id: 'rank',
              title: t('kwPosition'),
              numeric: true,
              mobile: true,
              display: ({ entry, phrase, position, evidence }) => (
                <>
                  {positionText(position, t)}
                  {position ? (
                    <ReadingDate reading={position} />
                  ) : (
                    entry && <div className="sub">{t(entry.position ? 'rnStale' : 'rnFirst')}</div>
                  )}
                  {evidence && (
                    <Button
                      variant="link"
                      aria-label={t('krCheckSerp', { term: phrase })}
                      onClick={() => select(evidence.entry.id)}
                    >
                      {t('kwSerp')}
                    </Button>
                  )}
                </>
              ),
            },
          ]
          if (audit.length)
            columns.splice(1, 0, {
              id: 'audit',
              title: t('krAudit'),
              mobile: true,
              display: ({ pages }) =>
                pages.length === 0 ? (
                  '–'
                ) : pages.length === 1 ? (
                  <bdi>{pages[0]}</bdi>
                ) : (
                  <details>
                    <summary>{t('krPages', { count: pages.length })}</summary>
                    {pages.map((path) => (
                      <div key={path}>
                        <bdi>{path}</bdi>
                      </div>
                    ))}
                  </details>
                ),
            })
          if (snapshot)
            columns.push(
              {
                id: 'impressions',
                title: t('msImpressions'),
                numeric: true,
                mobile: true,
                display: (r) => r.query?.impressions.toLocaleString(locale) ?? '–',
              },
              {
                id: 'clicks',
                title: t('msClicks'),
                numeric: true,
                mobile: true,
                display: (r) => r.query?.clicks.toLocaleString(locale) ?? '–',
              },
            )
          return (
            <Panel title={t('koCount', { count: rows.length })}>
              {snapshot && (
                <div className="feature-toolbar sub">
                  {t('krFromGsc', measuredWindow(snapshot.current))} · {t('krGoogleOnly')}
                  {stale && ' · ' + t('krGscSaved')}
                </div>
              )}
              <div
                className="feature-data kwr-batch"
                tabIndex={0}
                role="region"
                aria-label={t('krCheckOnce')}
              >
                <DataTable
                  caption={t('krCheckOnce')}
                  rows={rows}
                  columns={columns}
                  identify={(r) => r.phrase}
                  empty={null}
                />
              </div>
              <div className="feature-footer feature-row feature-wrap split">
                <span className="sub">{t('krCheckMissing')}</span>
                {site.canStart && missing.length > 0 && (
                  <Button icon="bookmark" onClick={() => save(missing, false)}>
                    {t('krSaveNew', { count: missing.length })}
                  </Button>
                )}
              </div>
              {site.canStart && saved.length > 0 && (
                <div className="feature-footer feature-row feature-wrap split">
                  <span className="sub">
                    {orders.allowed ? t('krCheckOrder', { count: saved.length }) : t('krCheckManual')}
                  </span>
                  <KeywordOrderButton status={orders} tracking={false} rows={saved} disabled={false} />
                </div>
              )}
              {selectedRow?.evidence && selectedRow.position && (
                <Dialog
                  title={t('krCheckSerp', { term: selectedRow.phrase })}
                  close={() => select(undefined)}
                  closeLabel={t('close')}
                >
                  <div className="stack compact">
                    <ReadingDate reading={selectedRow.position} />
                    <SearchResults data={selectedRow.evidence} />
                  </div>
                </Dialog>
              )}
            </Panel>
          )
        }}
      </ResultPanel>
    </>
  )
}

// Stored Google queries of the selected window, never estimated volume.
function useResearchSnapshot() {
  const { site, client } = usePage()
  const allowed = site.modules?.includes('googleSearch') === true
  const google = useSiteQuery(
    ['source', 'googleSearch'],
    async (signal) => {
      const state = await client.source('googleSearch', signal)
      if (state.workspaceId !== site.workspaceId || state.feature !== 'googleSearch')
        throw new RequestError('forbidden')
      return state
    },
    allowed,
  )
  const source = allowed && !google.isError ? google.data : undefined
  const native = searchSnapshot(source, site.workspaceId)
  const { report, controls: periodTools } = useSourceWindow(
    'googleSearch',
    native ? source?.source : undefined,
    source?.canRefresh === true,
  )
  const snapshot = report?.kind === 'search' ? report : undefined
  return { allowed, google, snapshot, periodTools, stale: !!snapshot && !!google.data?.source?.failure }
}

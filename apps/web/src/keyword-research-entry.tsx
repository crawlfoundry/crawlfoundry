import { measuredWindow } from './monitor-report-data.ts'
import { Badge, Button, Icon, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { examples, sampleRival, sampleSuggestions } from './keyword-research-examples.ts'
import { reason, suggestions, type Idea } from './keyword-research-data.ts'
import { KeywordReason } from './keyword-research-details.tsx'
import { useResearch, type Query } from './keyword-research-query.tsx'
import { WebsiteSuggestions } from './keyword-page-ideas.tsx'
import type { Choose, StoreTerms } from './keyword-research-sources.tsx'
import type { Observed } from './keyword-research-observed.tsx'

type Preview = { preview: (phrase: string) => void }

export function Examples({ preview, global = false }: Preview & { global?: boolean }) {
  const { t, locale } = usePage()
  return (
    <div className="kwr-start feature-pair">
      <Panel title={t('krTry')} tools={<Badge>{t('krExamples')}</Badge>}>
        <div className="feature-list">
          {examples.map(([term, note]) => (
            <Button variant="row" icon="search" key={term} onClick={() => preview(term)}>
              <span>
                {term}
                <span className="sub">{t(note)}</span>
              </span>
              <Icon name="next" />
            </Button>
          ))}
        </div>
      </Panel>
      {global ? (
        <Panel title={t('kwTarget')}>
          <p className="feature-pad">{t('kwToolsInfo')}</p>
        </Panel>
      ) : (
        <Panel title={t('krOwn')} tools={<span className="sub">{t('krProvenance')}</span>}>
          <div className="feature-list">
            {sampleSuggestions.map(([[phrase, volume, , , , rank], note, tone]) => (
              <Button key={phrase} variant="row" onClick={() => preview(phrase)}>
                <span>
                  {phrase}
                  <span className="sub">
                    <Badge tone={tone}>{t(note)}</Badge>
                    <span>{t('krSampleSearches', { volume: volume.toLocaleString(locale) })}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {rank === null ? t('krSampleRival', sampleRival) : t('krSampleRank', { rank })}
                    </span>
                  </span>
                </span>
                <Icon name="next" />
              </Button>
            ))}
          </div>
        </Panel>
      )}
    </div>
  )
}

function Evidence({ row }: { row: Idea }) {
  const { t, locale } = usePage()
  const key = reason(row)
  const { keyword, query, rival } = row
  const previous = query?.previous
  const was = keyword?.previous?.organic
  const current = keyword?.position
  const notes: string[] = []
  if (rival) notes.push(t('krSampleRival', rival))
  const first = row.audit?.[0]
  if (first) notes.push(t(first.kind), first.path)
  if (query) {
    if (previous && (key === 'krClicksDrop' || key === 'krClicksRise'))
      notes.push(
        t('krClicksDelta', {
          before: previous.clicks.toLocaleString(locale),
          now: query.clicks.toLocaleString(locale),
        }),
      )
    else if (previous && key === 'krImpressionsRise')
      notes.push(
        t('krViewsDelta', {
          before: previous.impressions.toLocaleString(locale),
          now: query.impressions.toLocaleString(locale),
        }),
      )
    else notes.push(query.impressions.toLocaleString(locale) + ' ' + t('msImpressions'))
    if (query.position != null)
      notes.push(
        t('msPosition') + ' ' + query.position.toLocaleString(locale, { maximumFractionDigits: 1 }),
      )
    if (row.pages && row.pages > 1) notes.push(t('krPages', { count: row.pages }))
    if (row.alsoSaved) notes.push(t('krRepeated'))
  } else if (keyword) {
    if (row.volume != null)
      notes.push(t('krSampleSearches', { volume: row.volume.toLocaleString(locale) }))
    if ((key === 'krRankUp' || key === 'krRankDown') && was != null && current?.organic != null)
      notes.push(t('krCompared', { before: was, now: current.organic }))
    else if (current?.organic != null) notes.push(t('krSampleRank', { rank: current.organic }))
    else if (current && key !== 'krRankLost') notes.push(t('krNotFound', { depth: current.depth }))
    if (!notes.length && !key) notes.push(row.topic ?? t('krSavedOnly'))
  }
  return (
    <span className="sub">
      <KeywordReason row={row} />
      <span>{notes.join(' · ')}</span>
    </span>
  )
}

function Picks({ items, choose }: { items: Idea[]; choose: Choose }) {
  return (
    <div className="feature-list">
      {suggestions(items).map((row) => (
        <Button
          key={row.id}
          variant="row"
          onClick={() => choose(row.phrase, row.audit ? 'audit' : row.query ? 'search' : 'library')}
        >
          <span>
            {row.phrase}
            <Evidence row={row} />
          </span>
          <Icon name="next" />
        </Button>
      ))}
    </div>
  )
}

export function WebsiteIdeas({
  audit,
  choose,
  preview,
  research,
  save,
  selection,
  rivals,
}: Preview &
  Query & {
    audit: Observed | undefined
    choose: Choose
    research: (terms: string[]) => void
    save: StoreTerms
  }) {
  const { t, site, openSite, search } = usePage()
  const {
    loading,
    problems,
    periodTools,
    example,
    keywords,
    queries,
    allowed,
    snapshot,
    report,
    stale,
  } = useResearch('', { selection, rivals })
  if (loading) return <Loading label={t('loading')} />
  if (
    example &&
    (!site.latest || site.latest.source === 'sample') &&
    search.url === undefined &&
    search.report === undefined
  )
    return <Examples preview={preview} />
  return (
    <>
      {problems}
      {periodTools}
      {audit?.status}
      {audit && audit.rows.length > 0 && (
        <Panel
          className="kwr-start"
          title={t('krAuditIdeas')}
          tools={
            <Button icon="search" onClick={() => choose('', 'audit')}>
              {t('krBrowseAll')}
            </Button>
          }
        >
          <Picks items={audit.rows} choose={choose} />
          <div className="feature-footer">{audit.note}</div>
        </Panel>
      )}
      <WebsiteSuggestions
        key={[site.revision, selection.market, selection.language, selection.device].join('/')}
        region={selection}
        snapshot={snapshot}
        stale={stale}
        research={research}
        save={save}
      />
      <div className="kwr-start feature-pair">
        <Panel
          title={t('krRankIdeas')}
          tools={
            <span className="sub">
              {selection.market} · {selection.language.toUpperCase()} ·{' '}
              {t(selection.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
            </span>
          }
        >
          {keywords.length ? (
            <>
              <Picks items={keywords} choose={choose} />
              <div className="feature-footer">
                <Button variant="link" onClick={() => choose('', 'library')}>
                  {t('krBrowseAll')}
                </Button>
              </div>
            </>
          ) : (
            <p className="feature-pad">{t('krNoLibraryForMarket')}</p>
          )}
          {report && report.total > report.rows.length && (
            <div className="feature-footer sub">
              {t('krCompareLimit', { count: report.rows.length })}
            </div>
          )}
        </Panel>
        {allowed && (
          <Panel title={t('krConsole')} tools={<span className="sub">{t('krGoogleOnly')}</span>}>
            {stale && <Notice tone="amber" icon="clock" title={t('krGscSaved')} />}
            {queries.length ? (
              <Picks items={queries} choose={choose} />
            ) : (
              <p className="feature-pad">{t('krGoogleEmpty')}</p>
            )}
            <div className="feature-footer feature-row split">
              {queries.length > 0 && (
                <Button variant="link" onClick={() => choose('', 'search')}>
                  {t('krBrowseAll')}
                </Button>
              )}
              {snapshot && (
                <span className="sub">{t('krFromGsc', measuredWindow(snapshot.current))}</span>
              )}
              <Button variant="link" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
                {t('krGscOpen')}
              </Button>
            </div>
          </Panel>
        )}
      </div>
    </>
  )
}

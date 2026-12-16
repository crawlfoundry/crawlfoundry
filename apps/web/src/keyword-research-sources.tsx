import { measuredWindow } from './monitor-report-data.ts'
import { useState } from 'react'
import { Badge, Button, Check, Loading, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { normalize, type ImportOrigin, type SuggestionQuery } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import {
  isQuestion,
  suggestionIdeas,
  type Idea,
  type Mode,
  type Source,
} from './keyword-research-data.ts'
import { auditMatches } from './keyword-research-audit.ts'
import type { Observed } from './keyword-research-observed.tsx'
import { useResearch, type Query } from './keyword-research-query.tsx'
import { regionParams } from './keyword-research-opportunities.ts'
import { Autocomplete, Scope, type Fetched } from './keyword-research-autocomplete.tsx'
import { Questions } from './keyword-research-questions.tsx'

import { ResearchResults, type Save } from './keyword-research-results.tsx'

export type Choose = (term: string, source?: Source) => void
export type StoreTerms = (
  terms: string[],
  tracked: boolean,
  origin: ImportOrigin,
  settings?: SuggestionQuery,
  topic?: string,
) => void
const origins = {
  landing: 'search_console',
  search: 'search_console',
  related: 'search_console',
  audit: 'audit',
  autocomplete: 'autocomplete',
  questions: 'autocomplete',
  library: 'manual',
} as const satisfies Record<Source, ImportOrigin>

export function Input({ phrase, writable, save }: { phrase: string; writable: boolean; save: Save }) {
  const { t, path, data, openSite, setFilterText } = usePage()
  const [target, pick] = useState('')
  const sites = data.sites.filter((item) => item.modules?.includes('keywords'))
  const website = sites.find((item) => item.workspaceId === target)
  const [selected, select] = useState(false)
  return (
    <Panel className="feature-pad stack compact">
      <div className="feature-row split feature-wrap">
        {writable ? (
          <Check label={phrase} checked={selected} change={select} />
        ) : (
          <strong>{phrase}</strong>
        )}
        <Badge>{t('krCurrent')}</Badge>
      </div>
      {path === '/tools' && sites.length > 0 && (
        <div className="feature-row feature-wrap">
          <Select
            label={t('kwTarget')}
            value={target}
            change={pick}
            options={[
              { value: '', label: t('kwSelectTarget') },
              ...sites.map((item) => ({
                value: item.workspaceId,
                label: item.organization + ' · ' + item.domain,
              })),
            ]}
          />
          <Button
            icon="search"
            disabled={!website}
            onClick={() => {
              if (!website) return
              setFilterText(phrase, '/keywords', website)
              openSite(website, '/keywords')
            }}
          >
            {t('krSearchSite')}
          </Button>
        </div>
      )}
      {selected && writable && (
        <div className="actions end">
          <Button icon="target" onClick={() => save([phrase], true)}>
            {t('kwStartTracking')}
          </Button>
          <Button variant="primary" icon="bookmark" onClick={() => save([phrase], false)}>
            {t('kwSave')}
          </Button>
        </div>
      )}
    </Panel>
  )
}

type WorkspaceProps = Query & {
  audit: Observed | undefined
  check: (terms: string[]) => void
  browse: () => void
  phrase: string
  mode: Mode
  choose: Choose
  save: StoreTerms
}

export function WebsiteResults({
  audit,
  check,
  phrase,
  mode,
  choose,
  save,
  selection,
  rivals,
  browse,
}: WorkspaceProps) {
  const { t, site, client, search, go, path } = usePage()
  const {
    keywords,
    queries,
    pageRows,
    pageCount,
    targetPath,
    associated,
    associatedCount,
    snapshot,
    total,
    stale,
    loading,
    problems,
    periodTools,
    limited,
    loaded,
    report,
    queryCount,
  } = useResearch(phrase, { selection, rivals })
  const status = useSiteQuery(
    ['autocomplete-status'],
    (signal) => client.suggestionStatus(signal),
    site.canStart,
  )
  const enabled = site.canStart && status.data?.enabled && !status.isError
  const direct = status.data?.direct
  const [modal, open] = useState<'autocomplete' | 'questions'>()
  const [output, setOutput] = useState<Fetched & { revision: number }>()
  const [asked, setAsked] = useState<Fetched & { revision: number }>()
  const currentRegion = (value: typeof output) =>
    enabled &&
    value?.query.market === selection.market &&
    value.query.language === selection.language &&
    value.query.direct === direct
      ? value
      : undefined
  const fetched = currentRegion(output)
  const questioned = currentRegion(asked)
  const auto = suggestionIdeas(fetched?.result.suggestions ?? [])
  const questions = suggestionIdeas(questioned?.result.suggestions ?? [])
  const candidates = auditMatches(audit?.rows ?? [], phrase, selection.related)
  const observed = candidates.slice(0, selection.size)
  const options: { value: Source; label: string }[] = []
  const results: Record<Source, Idea[]> = {
    landing: pageRows,
    library: keywords,
    search: queries,
    related: associated,
    audit: observed,
    autocomplete: auto,
    questions,
  }
  const count = (value: Source) =>
    mode === 'kwQuestions' ? results[value].filter(isQuestion).length : results[value].length
  function option(value: Source, label: string, showEmpty = false) {
    if (results[value].length || showEmpty) options.push({ value, label: label + ' · ' + count(value) })
  }
  option(
    'landing',
    t('krSinglePage'),
    !!snapshot && search.kwSource === 'landing' && search.url !== undefined,
  )
  option('library', t('krDb'))
  option('search', t('krConsole'))
  option('related', t('krRelatedQueries'))
  option('audit', t('krAudit'))
  option('autocomplete', t('krAutocomplete'), !!fetched)
  option('questions', t('krQuestionsSource'), !!questioned)
  const current =
    options.find((opt) => opt.value === search.kwSource) ??
    options.find((opt) => count(opt.value) > 0) ??
    options[0]
  const source = current?.value
  const rows = source ? results[source] : []
  const consoleData = source === 'search' || source === 'related' || source === 'landing'
  const consoleCount =
    source === 'landing' ? pageCount : source === 'related' ? associatedCount : queryCount
  const change = (kwSource: Source, preset?: SuggestionQuery) =>
    go(
      path,
      {
        ...search,
        ...(preset &&
          regionParams({ device: selection.device, market: preset.market, language: preset.language })),
        kwSource,
        kwPage: undefined,
        direction: undefined,
        filter: undefined,
        status: undefined,
      },
      true,
    )
  const remote = source === 'autocomplete' ? fetched : source === 'questions' ? questioned : undefined
  const previous = remote?.query
  return (
    <>
      {problems}
      {periodTools}
      {audit?.status}
      {status.isError && <ResultPanel query={status}>{() => null}</ResultPanel>}
      {(enabled || current) && (
        <div className="feature-row split kwr-sources">
          {current &&
            (options.length > 1 ? (
              <Segments label={t('krOrigin')} value={current.value} options={options} change={change} />
            ) : (
              <Badge>{current.label}</Badge>
            ))}
          <div className="actions">
            {phrase &&
              current &&
              site.canStart &&
              !loading &&
              !keywords.some((row) => normalize(phrase) === normalize(row.phrase)) && (
                <Button
                  icon="bookmark"
                  variant="ghost"
                  onClick={() => save([phrase], false, 'manual', previous)}
                >
                  {t('krSeed')}
                </Button>
              )}
            {enabled && phrase && (
              <Button icon="globe" onClick={() => open('autocomplete')}>
                {t(fetched ? 'krAgain' : 'krAutocomplete')}
              </Button>
            )}
            {enabled && phrase && (
              <Button icon="help" onClick={() => open('questions')}>
                {t(questioned ? 'krQuestionsAgain' : 'krQuestionsSource')}
              </Button>
            )}
          </div>
        </div>
      )}
      {modal === 'questions' && enabled && phrase && (
        <Questions
          key={direct ?? 'gateway'}
          refresh={!!questioned && normalize(questioned.query.phrase) === normalize(phrase)}
          query={{
            phrase,
            language: selection.language,
            market: selection.market,
            vertical: 'web',
            direct,
          }}
          close={() => open(undefined)}
          accept={(data) => {
            setAsked((current) => ({ ...data, revision: (current?.revision ?? 0) + 1 }))
            open(undefined)
            change('questions', data.query)
          }}
        />
      )}
      {modal === 'autocomplete' && enabled && (
        <Autocomplete
          key={direct ?? 'gateway'}
          direct={direct}
          phrase={phrase}
          previous={fetched?.query}
          preset={selection}
          close={() => open(undefined)}
          accept={(data) => {
            setOutput((current) => ({ ...data, revision: (current?.revision ?? 0) + 1 }))
            open(undefined)
            change('autocomplete', data.query)
          }}
        />
      )}
      {consoleData && snapshot && (
        <div className="stack compact">
          <div className="sub">
            {t('krFromGsc', measuredWindow(snapshot.current))} · {t('krGoogleOnly')} ·{' '}
            {t(
              source === 'landing' ? 'krOnlyPairs' : source === 'related' ? 'krSharedHint' : 'krGscHint',
            )}
            {source === 'landing' && targetPath && <bdi> · {targetPath}</bdi>}
          </div>
          {stale && <Notice tone="amber" icon="clock" title={t('krGscSaved')} />}
        </div>
      )}
      {source === 'library' && report && report.total > report.rows.length && (
        <div className="sub">{t('krCompareLimit', { count: report.rows.length })}</div>
      )}
      {source === 'audit' && audit?.note}
      {source === 'audit' && candidates.length > observed.length && (
        <div className="sub">{t('krLimit', { count: observed.length, total: candidates.length })}</div>
      )}
      {consoleData && consoleCount > rows.length && (
        <div className="sub">{t('krLimit', { count: rows.length, total: consoleCount })}</div>
      )}
      {!selection.related && !remote && <span className="sub">{t('krExact')}</span>}
      {limited && !remote ? <div className="sub">{t('krDbLimit', { shown: loaded, total })}</div> : null}
      {remote && <Scope {...remote} />}
      {loading || (audit?.pending && !current) ? (
        <Loading label={t('loading')} />
      ) : current && rows.length > 0 ? (
        <ResearchResults
          check={check}
          browse={browse}
          key={[
            site.revision,
            source,
            search.report,
            search.url,
            mode,
            selection.market,
            selection.language,
            selection.device,
            selection.related,
            selection.compare,
            selection.size,
            remote?.revision,
          ].join('/')}
          rows={rows}
          region={{ market: selection.market, language: selection.language, device: selection.device }}
          mode={mode}
          example={false}
          choose={choose}
          writable={site.canStart}
          save={(terms, tracked, topic) =>
            save(terms, tracked, source ? origins[source] : 'manual', previous, topic)
          }
        />
      ) : (
        <>
          {(!problems || remote) && (
            <Notice
              icon="search"
              title={t(
                source === 'landing'
                  ? 'krNoPageEvidence'
                  : source === 'questions'
                    ? 'krQuestionsEmpty'
                    : remote
                      ? 'krRemoteEmpty'
                      : 'krEmpty',
              )}
              description={
                source === 'questions' ? undefined : t(site.canStart ? 'krNoMatches' : 'krNoResultsRead')
              }
            />
          )}
          {audit && audit.rows.length > 0 && (
            <Button icon="search" onClick={() => choose('', 'audit')}>
              {t('krAuditIdeas')}
            </Button>
          )}
          {phrase && (
            <Input
              phrase={phrase}
              writable={site.canStart}
              save={(terms, tracked) => save(terms, tracked, 'manual', previous)}
            />
          )}
        </>
      )}
    </>
  )
}

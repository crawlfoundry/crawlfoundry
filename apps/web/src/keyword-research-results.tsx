import { useLayoutEffect, useRef, useState } from 'react'
import { Badge, Button, Check, DataTable, Notice, Panel, type Column } from '@crawlfoundry/ui'
import { pageSize } from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { RequestError } from './api.ts'
import type { Region } from './keyword-research-opportunities.ts'
import { exportRows } from './delimited.ts'
import {
  byTopic,
  chosenTerms,
  filterKeys,
  filters,
  isQuestion,
  ordered,
  type Idea,
  type Mode,
} from './keyword-research-data.ts'
import { Details, KeywordReason, difficulty, intentLabel, origins } from './keyword-research-details.tsx'
import { groupLimit, topicGroups } from './keyword-research-groups.ts'

export type Save = (terms: string[], tracked: boolean, topic?: string) => void
type Props = {
  rows: Idea[]
  region?: Region
  mode: Mode
  example: boolean
  writable: boolean
  choose: (phrase: string) => void
  save: Save
  browse?: () => void
  check?: (terms: string[]) => void
}

export function ResearchResults({
  rows,
  mode,
  example,
  writable,
  choose,
  save,
  browse,
  region,
  check,
}: Props) {
  const { t, search, go, path, locale, client, site } = usePage()
  const [selected, select] = useState<string[]>([])
  const [focused, focus] = useState<string>()
  const [drill, setDrill] = useState(false)
  const [grouped, group] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const { pending, problem, run } = useCommand()
  const questions = mode === 'kwQuestions'
  const topics = mode === 'kwTopics'
  const eligible = questions ? rows.filter(isQuestion) : rows
  const filterOptions = filterKeys.filter((k) => k === 'krAll' || eligible.some(filters[k]))
  const filter = filterOptions.find((k) => k === search.filter) ?? 'krAll'
  const source = rows[0]?.source
  const consoleData = source === 'search' || source === 'related' || source === 'landing'
  const hasMetrics = (example || source === 'library') && rows.some((r) => r.id !== 'seed')
  const descending = search.direction !== 'asc'
  const sort = search.status ?? (consoleData ? 'impressions' : hasMetrics ? 'volume' : '')
  const filtered = ordered(eligible.filter(filters[filter]), sort, descending)
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = Math.min(search.kwPage ?? 1, pages)
  const groups = topics ? byTopic(filtered) : undefined
  const themes = grouped && !topics ? topicGroups(filtered) : undefined
  const visible = (
    groups ? [...groups.values()].flat() : themes ? themes.flatMap((theme) => theme.rows) : filtered
  ).slice((page - 1) * pageSize, page * pageSize)
  const phrases = visible.map((row) => row.phrase)
  const lookup = useSiteQuery(
    ['keyword-lookup', region, phrases],
    async (signal) => {
      if (!region) throw new RequestError('not_found')
      const result = await client.lookupKeywords(
        { ...region, engine: 'google', location: null, phrases },
        signal,
      )
      if (result.workspaceId !== site.workspaceId || result.ids.length !== phrases.length)
        throw new RequestError('proxy')
      return result.ids
    },
    !!region && !example && phrases.length > 0 && source !== 'library',
  )
  const slice = visible.map((row, index) => {
    const savedId = !lookup.isError && lookup.data?.[index]
    return savedId ? { ...row, savedId } : row
  })
  const active =
    slice.find((row) => row.id === focused) ?? slice.find((row) => row.id === 'k6') ?? slice[0]
  const picked = slice.filter((row) => selected.includes(row.id))
  const change = (update: Search) => {
    select([])
    focus(undefined)
    setDrill(false)
    go(path, { ...search, kwPage: undefined, ...update }, true)
  }
  useLayoutEffect(() => {
    if (!focused) return
    const target = drill ? '.kwr-back' : '.kwr-term button[aria-current]'
    viewport.current?.querySelector<HTMLButtonElement>(target)?.focus()
  }, [drill, focused])
  function download() {
    const data = picked.length ? picked : filtered
    const name = example ? 'alpenrad-example' : 'keywords'
    exportRows(name, [
      [
        t('keyword'),
        t('source'),
        t('kwTopic'),
        t('kwMarket'),
        t('kwLanguage'),
        t('kwDevice'),
        t('kwVolume'),
        t('kwDifficulty'),
        t('kwPosition'),
        t('msClicks'),
        t('msImpressions'),
        t('msPosition'),
        ...(source === 'related' ? [t('krSharedVia'), t('krSharedPage')] : []),
        ...(source === 'audit'
          ? [t('krAuditTitle'), t('krAuditLink'), t('krAuditFrom'), t('krAuditPath')]
          : []),
      ],
      ...data.map((r) => [
        r.phrase,
        example && r.source !== 'sample'
          ? t('krExample') + ' · ' + t(origins[r.source])
          : t(origins[r.source]),
        r.topic ?? null,
        r.keyword?.market ?? null,
        r.keyword?.language ?? null,
        r.keyword?.device ?? null,
        r.volume ?? null,
        r.difficulty ?? null,
        r.position ?? null,
        r.query?.clicks ?? null,
        r.query?.impressions ?? null,
        r.query?.position ?? null,
        ...(source === 'related' ? [r.shared?.via ?? null, r.shared?.page ?? null] : []),
        ...(r.audit
          ? [
              r.audit
                .filter((a) => a.kind === 'krAuditTitle')
                .map((a) => a.text)
                .join(' | '),
              r.audit
                .filter((a) => a.kind === 'krAuditLink')
                .map((a) => a.text)
                .join(' | '),
              r.audit
                .map((a) => a.from)
                .filter(Boolean)
                .join(' | '),
              r.audit.map((a) => a.path).join(' | '),
            ]
          : []),
      ]),
    ])
  }
  const columns: Column<Idea>[] = [
    {
      id: 'phrase',
      title: t('keyword'),
      mobile: true,
      sort: (r) => r.phrase,
      display: (r) => (
        <div className="kwr-term">
          <Check
            hiddenLabel
            label={t('kwPick', { item: r.phrase })}
            checked={selected.includes(r.id)}
            change={(checked) =>
              select(checked ? [...selected, r.id] : selected.filter((id) => id !== r.id))
            }
          />
          <div>
            <Button
              variant="link"
              aria-current={active?.id === r.id ? 'true' : undefined}
              onClick={() => {
                focus(r.id)
                setDrill(true)
              }}
            >
              {r.phrase}
            </Button>
            {r.keyword && (
              <span className="sub">
                {' '}
                · {r.keyword.market} · {r.keyword.language.toUpperCase()} ·{' '}
                {t(r.keyword.device === 'desktop' ? 'kwDesktop' : 'kwMobile')}
                {r.keyword.location ? ' · ' + r.keyword.location : ''}
              </span>
            )}
            <KeywordReason row={r} />
            {r.rival && <span className="sub">{t('krSampleRival', r.rival)}</span>}
            {(r.shared || r.audit) && (
              <span className="sub kwr-shared">
                <bdi>{r.topic}</bdi>
              </span>
            )}
            {(r.alsoSaved || r.savedId) && <span className="sub">{t('krRepeated')}</span>}
          </div>
        </div>
      ),
    },
  ]
  if (source === 'audit')
    columns.push({
      id: 'source',
      title: t('source'),
      mobile: true,
      display: (r) => [...new Set(r.audit?.map((a) => t(a.kind)))].join(' · '),
    })
  if (consoleData)
    columns.push(
      {
        id: 'clicks',
        title: t('msClicks'),
        numeric: true,
        mobile: true,
        sort: (r) => r.query?.clicks ?? 0,
        display: (r) => r.query?.clicks.toLocaleString(locale),
      },
      {
        id: 'impressions',
        title: t('msImpressions'),
        numeric: true,
        sort: (r) => r.query?.impressions ?? 0,
        display: (r) => r.query?.impressions.toLocaleString(locale),
      },
      {
        id: 'position',
        title: t('msPosition'),
        numeric: true,
        sort: (r) => r.query?.position ?? 0,
        display: (r) => r.query?.position?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–',
      },
    )
  if (hasMetrics)
    columns.push(
      {
        id: 'volume',
        title: t('kwVolume'),
        numeric: true,
        mobile: true,
        sort: (r) => r.volume ?? 0,
        display: (r) => r.volume?.toLocaleString(locale) ?? '–',
      },
      {
        id: 'difficulty',
        title: t('kwDifficulty'),
        numeric: true,
        sort: (r) => r.difficulty ?? 0,
        display: (r) =>
          r.difficulty == null ? (
            '–'
          ) : (
            <span className="kwr-score">
              <meter
                aria-label={difficulty(r.difficulty, t)}
                value={r.difficulty}
                min={0}
                max={100}
                low={30}
                high={50}
                optimum={0}
              />
              {r.difficulty}
            </span>
          ),
      },
      questions
        ? { id: 'source', title: t('source'), display: (r) => <Badge>{t(origins[r.source])}</Badge> }
        : { id: 'intent', title: t('kwIntent'), display: (r) => intentLabel(r.intent, t) },
    )
  const table = (items: Idea[], label: string) => (
    <DataTable
      rows={items}
      identify={(r) => r.id}
      caption={label}
      columns={columns}
      empty={null}
      serverSort={{
        column: sort,
        descending,
        change: (status, desc) => change({ status, direction: desc ? 'desc' : 'asc' }),
      }}
    />
  )
  const targets = picked.flatMap(({ keyword }) =>
    keyword && !keyword.tracked ? [{ id: keyword.id, version: keyword.version }] : [],
  )
  return (
    <div className="stack">
      <div
        className={
          'kwr-panes' +
          (drill && active?.id === focused ? ' kwr-drill' : '') +
          (!active ? ' kwr-empty' : '')
        }
        ref={viewport}
      >
        <div className="kwr-list">
          <Panel className="kwr-table">
            <div className="feature-toolbar feature-row split">
              <div className="kwr-filters" role="group" aria-label={t('krFilter')}>
                {filterOptions.length > 1 ? (
                  filterOptions.map((key) => (
                    <Button
                      variant="ghost"
                      key={key}
                      active={filter === key}
                      aria-pressed={filter === key}
                      onClick={() => change({ filter: key === 'krAll' ? undefined : key })}
                    >
                      {t(key)} {eligible.filter(filters[key]).length.toLocaleString(locale)}
                    </Button>
                  ))
                ) : (
                  <span className="sub">{t('kwHits', { count: filtered.length })}</span>
                )}
              </div>
              <div className="feature-row">
                {!topics && filtered.length > 1 && (
                  <div className="kwr-filters" role="group" aria-label={t('krGrouping')}>
                    {([false, true] as const).map((value) => (
                      <Button
                        variant="ghost"
                        key={String(value)}
                        active={grouped === value}
                        aria-pressed={grouped === value}
                        onClick={() => {
                          group(value)
                          change({})
                        }}
                      >
                        {t(value ? 'krThemes' : 'krPlainList')}
                      </Button>
                    ))}
                  </div>
                )}
                {filtered.length > 0 && !picked.length && (
                  <Button icon="download" variant="ghost" onClick={download}>
                    {t('krExport')}
                  </Button>
                )}
              </div>
            </div>
            {questions && !example && <div className="feature-footer sub">{t('krQuestionsInfo')}</div>}
            {topics && (
              <div className="feature-footer sub">
                {t(
                  rows.some((r) => r.topic)
                    ? source === 'audit'
                      ? 'krAuditTopics'
                      : consoleData
                        ? 'krFromPages'
                        : 'krTopicsInfo'
                    : 'krTopicTip',
                )}
              </div>
            )}
            {slice.length === 0 ? (
              <div className="feature-pad">
                <Notice
                  title={t('krEmpty')}
                  icon="search"
                  description={t(questions ? 'krNoQuestions' : 'krNoResultsRead')}
                  action={
                    questions ? (
                      <Button onClick={() => change({ kwMode: 'kwSimilar', filter: undefined })}>
                        {t('kwSimilar')}
                      </Button>
                    ) : null
                  }
                />
              </div>
            ) : topics ? (
              [...byTopic(slice)].map(([topic, children]) => (
                <details
                  key={topic ?? ''}
                  className="kwr-group"
                  open={children.some((child) => child.id === active?.id)}
                >
                  <summary>
                    {topic ?? t('krNoTopics')}
                    <span className="sub">
                      {groups?.get(topic)?.length === children.length
                        ? t('kwHits', { count: children.length })
                        : t('krGroupCount', {
                            shown: children.length,
                            total: groups?.get(topic)?.length ?? children.length,
                          })}
                    </span>
                  </summary>
                  {table(children, topic ?? t('krNoTopics'))}
                </details>
              ))
            ) : themes ? (
              themes.map((theme) => {
                const children = slice.filter((row) => theme.rows.some((item) => item.id === row.id))
                const label = theme.name ?? t('krOtherTerms')
                return (
                  children.length > 0 && (
                    <details
                      key={theme.name ?? ''}
                      className="kwr-group"
                      open={children.some((child) => child.id === active?.id)}
                    >
                      <summary>
                        <bdi>{label}</bdi>
                        <span className="sub">
                          {theme.rows.length === children.length
                            ? t('kwHits', { count: children.length })
                            : t('krGroupCount', { shown: children.length, total: theme.rows.length })}
                          {theme.volume !== null &&
                            ' · ' + t('kwVolume') + ' ' + theme.volume.toLocaleString(locale)}
                        </span>
                      </summary>
                      {writable &&
                        !example &&
                        source !== 'library' &&
                        theme.name &&
                        theme.rows.length <= groupLimit && (
                          <div className="feature-row feature-pad">
                            <Button
                              icon="bookmark"
                              onClick={() => save(chosenTerms(theme.rows), false, label)}
                            >
                              {t('krSaveGroup')}
                            </Button>
                          </div>
                        )}
                      {table(children, label)}
                    </details>
                  )
                )
              })
            ) : (
              table(slice, t(mode))
            )}
            {slice.length > 0 && (
              <div className="feature-row split feature-footer">
                <Check
                  label={t('kwPageAll')}
                  checked={picked.length === slice.length}
                  change={(checked) => select(checked ? slice.map((r) => r.id) : [])}
                />
                {pages > 1 && (
                  <div className="feature-row">
                    <Button
                      icon="left"
                      variant="ghost"
                      aria-label={t('kwEarlier')}
                      disabled={page === 1}
                      onClick={() => change({ kwPage: page - 1 })}
                    />
                    <span className="sub">{t('kwPageNumber', { page, pages })}</span>
                    <Button
                      icon="right"
                      variant="ghost"
                      aria-label={t('kwMore')}
                      disabled={page === pages}
                      onClick={() => change({ kwPage: page + 1 })}
                    />
                  </div>
                )}
                {source === 'library' && browse && (
                  <Button variant="link" onClick={browse}>
                    {t('kwView')}
                  </Button>
                )}
              </div>
            )}
          </Panel>
        </div>
        {active && (
          <Details row={active} example={example} choose={choose} back={() => setDrill(false)} />
        )}
      </div>
      {lookup.isError && <ResultPanel query={lookup}>{() => null}</ResultPanel>}
      {problem}
      {picked.length > 0 && (
        <div className="selection-bar feature-row split">
          <strong>{t('kwSelected', { count: picked.length })}</strong>
          <div className="feature-row">
            <Button variant="ghost" onClick={() => select([])}>
              {t('kwClear')}
            </Button>
            <Button icon="download" onClick={download}>
              {t('krExportSelection')}
            </Button>
            {check && !example && !picked.some((item) => item.keyword?.location) && (
              <Button icon="search" onClick={() => check(chosenTerms(picked))}>
                {t('krCheckOnce')}
              </Button>
            )}
            {writable && source === 'library' && targets.length > 0 && (
              <Button
                icon="target"
                disabled={pending}
                onClick={() =>
                  run(
                    () => client.modifyKeywords({ targets, change: { type: 'track', enabled: true } }),
                    () => select([]),
                  )
                }
              >
                {t('kwStartTracking')}
              </Button>
            )}
            {writable && !example && source !== 'library' && (
              <>
                <Button icon="target" onClick={() => save(chosenTerms(picked), true)}>
                  {t('kwStartTracking')}
                </Button>
                <Button
                  icon="bookmark"
                  variant="primary"
                  onClick={() => save(chosenTerms(picked), false)}
                >
                  {t('kwSave')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

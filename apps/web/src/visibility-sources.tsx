import { useEffect, useState, type ReactNode } from 'react'
import {
  BarValue,
  Button,
  CardEmpty,
  Check,
  DataTable,
  Field,
  Icon,
  Loading,
  Pager,
  Panel,
  Segments,
  Select,
  SelectionBar,
  SourcedValue,
  TimeChart,
  Trend,
  type Column,
} from '@crawlfoundry/ui'
import {
  MeasuredSourceSort,
  type MeasuredSource,
  type MeasuredSourceRow,
  type MeasuredSources,
  type MeasuredSourcesQuery,
} from '@crawlfoundry/contracts/visibility-measured'
import { pointLabel } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { addressParts, groupNames } from './citations-data.ts'
import { displayDate, usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { citationArea } from './export-citations.ts'
import { ExportDialog } from './export-dialog.tsx'
import { ResultPanel } from './feature-state.tsx'
import { ExportDenied, useMarketExport } from './market-export.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { pagerText } from './overview-pager.ts'
import { pointKeys, zone } from './visibility-figures.ts'
import { AdoptSource } from './visibility-adopt.tsx'
import { useSource, useSources, type Area } from './visibility-measured.ts'
import { linkTone, Rated, share, shortName, speakerName, toneWord } from './visibility-parts.tsx'
import { Detail, Split } from './visibility-split.tsx'

type Owner = MeasuredSourceRow['owner']
const looks = { own: 'kv-tone-0', rival: 'kv-rival', other: 'kv-other' } as const
const names = { own: 'kvYou', rival: 'kvRivals', other: 'kvOthers' } as const
const mostColumns = 4
const sizes = ['25', '50', '100'] as const

const queryOf = (search: Search) =>
  ({
    view: search.ztView ?? 'pages',
    kind: search.ztKind ?? 'cited',
    text: search.ztText ?? '',
    sort: search.ztSort ?? 'answers',
    descending: search.direction !== 'asc',
    ...(search.ztSource && { assistant: search.ztSource }),
    ...(search.ztOwner && { owner: search.ztOwner }),
  }) satisfies MeasuredSourcesQuery
type Listed = ReturnType<typeof queryOf>
// An answer entered by hand keeps no wording of its own, so the question of today names it.
type Known = Area['page']['questions']

// Which pages and websites the answers link to, and whether the own one is among them.
export function Sources({
  area: { page: known, measured },
  say,
  exporting,
  setExporting,
}: {
  area: Area
  say: (text: string) => void
  exporting: boolean
  setExporting: (on: boolean) => void
}) {
  const { path, search, go } = usePage()
  // Without a stored competitor a link to one is a link to others.
  const rivals = measured.competition && measured.names.some((row) => !row.own)
  const query = queryOf(search)
  const page = search.page ?? 1
  const size = Number(search.ztSize ?? 10) as 10 | 25 | 50 | 100
  const result = useSources({ ...query, page, size }, 'sources')
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch }, true)
  return (
    <ResultPanel query={result}>
      {(data) => (
        <>
          <Linked data={data} rivals={rivals} read={query.kind === 'read'} />
          <List
            data={data}
            rivals={rivals}
            known={known.questions}
            say={say}
            query={query}
            change={change}
            exporting={exporting}
            setExporting={setExporting}
          />
        </>
      )}
    </ResultPanel>
  )
}

export function Linked({
  data,
  rivals,
  read,
}: {
  data: MeasuredSources
  rivals: boolean
  read: boolean
}) {
  const { t, locale, site } = usePage()
  const { groups, answers, points, comparison } = data
  const { own, rival } = groups
  const tone = read ? undefined : linkTone(own.percent)
  const several = points.length > 1
  const keys = pointKeys(points)
  const line = (group: Owner) => ({
    label: t(names[group]),
    points: points.map((point, i) => ({
      date: keys[i] ?? '',
      value: point.answers ? (100 * point[group]) / point.answers : null,
    })),
  })
  const shown = groupNames.filter((group) => group !== 'rival' || rivals)
  return (
    <div className="kv-row lead">
      <Panel className="kv-card kv-named" title={t(read ? 'kvReadYou' : 'kvLinkedYou')}>
        <div className="kv-figure">
          <p className="kv-big">
            <SourcedValue
              tip={{
                title: t(read ? 'kvReadTip' : 'kvCitedTip', { domain: site.domain }),
                rows: [
                  { name: t('kvAnswers'), value: t('kvOf', { part: own.answers, whole: answers }) },
                ],
                note: t(read ? 'kvReadNote' : 'kvCitedNote'),
              }}
            >
              <strong>
                <Rated tone={tone}>{share(own.percent, locale)}</Rated>
              </strong>
            </SourcedValue>
            <Delta value={own.change} title={t('kvPoints')} />
          </p>
          <p className="kv-verdict">
            {tone && (
              <strong>
                <Rated tone={tone}>{t(toneWord(tone))}.</Rated>
              </strong>
            )}{' '}
            {read
              ? t('kvReadNote')
              : rivals && rival.percent !== null
                ? t('kvRivalsLinked', { share: share(rival.percent, locale) })
                : t('kvOthersLinked', { share: share(groups.other.percent, locale) })}
          </p>
          <dl className="kv-pair">
            {shown
              .filter((group) => group !== 'own')
              .map((group) => (
                <div key={group}>
                  <dt>{t(names[group])}</dt>
                  <dd>
                    {share(groups[group].percent, locale)}
                    <Delta value={groups[group].change} title={t('kvPoints')} flat />
                  </dd>
                </div>
              ))}
          </dl>
        </div>
      </Panel>
      <Panel className="kv-card" title={t('kvCourse')}>
        {several ? (
          <div className="kv-course kv-groups">
            <TimeChart
              title={t('kvSourcesCourse')}
              source="ai"
              height={236}
              legend={false}
              series={line('own')}
              others={shown.filter((group) => group !== 'own').map(line)}
              display={(value) => share(Math.round(value), locale)}
              tick={(key) => pointLabel(key, locale, zone(), false)}
              date={(key) => pointLabel(key, locale, zone())}
            />
            <ul className="kv-ends" aria-hidden="true">
              {[...shown]
                .sort((a, b) => (groups[b].percent ?? 0) - (groups[a].percent ?? 0))
                .map((group) => (
                  <li key={group} className={looks[group] + (group === 'own' ? ' own' : '')}>
                    <i />
                    {t(names[group])}
                  </li>
                ))}
            </ul>
          </div>
        ) : (
          <CardEmpty
            shape="line"
            text={
              comparison.state === 'partial'
                ? t('kvNoCompare', { coverage: comparison.coverage })
                : t('kvCourseLater')
            }
          />
        )}
      </Panel>
    </div>
  )
}

function List({
  data,
  rivals,
  known,
  say,
  query,
  change,
  exporting,
  setExporting,
}: {
  data: MeasuredSources
  rivals: boolean
  known: Known
  say: (text: string) => void
  query: Listed
  change: (patch: Partial<Search>) => void
  exporting: boolean
  setExporting: (on: boolean) => void
}) {
  const { t, locale, path, search, go, client, site } = usePage()
  const [text, write] = useState(search.ztText ?? '')
  const [picked, pick] = useState<readonly string[]>([])
  const [some, exportSome] = useState(false)
  const { rows, answers, assistants } = data
  const shown = rows.map((row) => row.item).join('\n')
  const copy = useMarketExport([picked], t('ztRefused'))
  useEffect(() => write(search.ztText ?? ''), [search.ztText])
  useEffect(() => pick([]), [shown])
  useEffect(() => {
    if (text === (search.ztText ?? '')) return
    const timer = setTimeout(() => change({ ztText: text || undefined }), 300)
    return () => clearTimeout(timer)
  })
  const item = search.ztItem
  // Opening keeps the page of the list and gets a step of its own in the history.
  const open = (next: string | undefined) => go(path, { ...search, ztItem: next })
  // Every row leaves through the server, which checks all answers behind it first.
  const read = async (items: string[] | undefined, signal: AbortSignal) => {
    const file = await client.exportSources({ ...query, ...(items && { items }) }, signal)
    if (file.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    if (!file.allowed) throw new ExportDenied()
    return file.rows
  }
  const narrowed = !!(query.text || search.ztOwner || search.ztSource || search.ztKind)
  const pages = query.view === 'pages'
  const total = groupNames.reduce((sum, group) => sum + data.counts[group], 0)
  const owners = groupNames.filter((group) => group !== 'rival' || rivals)
  const close = () => {
    setExporting(false)
    exportSome(false)
  }
  return (
    <>
      <Split
        label={t('kvTabSources')}
        head={
          <>
            <Segments
              label={t('kvTabSources')}
              value={query.view}
              options={[
                { value: 'pages', label: t('kvPages') },
                { value: 'domains', label: t('kvWebsites') },
              ]}
              change={(view) =>
                change({
                  ztView: view === 'domains' ? view : undefined,
                  ...{ ztSort: undefined, direction: undefined, ztItem: undefined },
                })
              }
            />
            <Field
              type="search"
              label={t('ztFind')}
              placeholder={t('ztFind')}
              maxLength={200}
              value={text}
              change={write}
            />
            <Segments<Owner | 'all'>
              label={t('kvBelongs')}
              value={query.owner ?? 'all'}
              options={[
                { value: 'all', label: t('kvAll') + ' ' + total },
                ...owners.map((group) => ({
                  value: group,
                  label: t(names[group]) + ' ' + data.counts[group],
                })),
              ]}
              change={(owner) => change({ ztOwner: owner === 'all' ? undefined : owner })}
            />
            <Select<'cited' | 'read'>
              label={t('ztLinks')}
              value={query.kind}
              options={[
                { value: 'cited', label: t('kvCited') },
                { value: 'read', label: t('kvReadOnly') },
              ]}
              change={(kind) => change({ ztKind: kind === 'read' ? kind : undefined })}
            />
            {(assistants.length > 1 || query.assistant) && (
              <Select
                label={t('kvAssistant')}
                value={query.assistant ?? ''}
                options={[
                  { value: '', label: t('kvAllAssistants') },
                  ...assistants.map((row) => ({ value: row.id, label: speakerName(row) })),
                ]}
                change={(ztSource) => change({ ztSource: ztSource || undefined, ztSort: undefined })}
              />
            )}
          </>
        }
        list={
          <>
            {copy.problem}
            <Rows
              data={data}
              query={query}
              narrow={!!item}
              item={item}
              open={open}
              picked={picked}
              pick={pick}
              change={change}
              narrowed={narrowed}
            />
            {data.total > rows.length && (
              <Pager
                page={data.page}
                pageSize={data.size}
                total={data.total}
                sizes={[10, 25, 50, 100]}
                change={({ page, pageSize }) =>
                  change({
                    page: page > 1 ? page : undefined,
                    ztSize: sizes.find((size) => Number(size) === pageSize),
                  })
                }
                text={pagerText(t, locale)}
              />
            )}
          </>
        }
        detail={
          item && (
            <SourceDetail
              key={item}
              query={query}
              item={item}
              known={known}
              adopt={(domain) => <AdoptSource domain={domain} say={say} />}
              close={() => open(undefined)}
              pages={(domain) => change({ ztView: undefined, ztText: domain, ztItem: undefined })}
            />
          )
        }
      />
      {picked.length > 0 && (
        <SelectionBar
          label={t('ztSelection')}
          count={t('ztSelected', { count: picked.length.toLocaleString(locale) })}
          actions={[
            {
              id: 'export',
              label: t('klExportSelected'),
              short: t('klExport'),
              icon: 'download',
              priority: 1,
              run: () => exportSome(true),
            },
            {
              id: 'copy',
              label: t('ztCopy'),
              short: t('ztCopy'),
              icon: 'copy',
              priority: 2,
              disabled: copy.pending,
              run: () =>
                copy.run(async (signal) => {
                  const found = await read([...picked], signal)
                  return {
                    checks: [],
                    write: () => {
                      navigator.clipboard
                        .writeText(found.map((row) => row.item).join('\n'))
                        .catch(() => undefined)
                    },
                  }
                }),
            },
          ]}
          close={() => pick([])}
          closeLabel={t('close')}
          moreLabel={t('b2More')}
        />
      )}
      {(exporting || some) && (
        <ExportDialog
          area={citationArea({
            t,
            locale,
            at: data.at,
            view: pages ? 'pages' : 'domains',
            kind: query.kind,
            answers,
            assistants,
          })}
          initial={some ? 'picked' : 'all'}
          filtered={narrowed}
          close={close}
          scopes={{
            picked: { count: picked.length, load: (signal) => read([...picked], signal) },
            page: {
              count: rows.length,
              load: (signal) =>
                read(
                  rows.map((row) => row.item),
                  signal,
                ),
            },
            all: { count: data.total, load: (signal) => read(undefined, signal) },
          }}
        />
      )}
    </>
  )
}

function Rows({
  data: { rows, answers, assistants },
  query,
  narrow,
  item,
  open,
  picked,
  pick,
  change,
  narrowed,
}: {
  data: MeasuredSources
  query: Listed
  narrow: boolean
  item: string | undefined
  open: (item: string | undefined) => void
  picked: readonly string[]
  pick: (items: readonly string[]) => void
  change: (patch: Partial<Search>) => void
  narrowed: boolean
}) {
  const { t, locale } = usePage()
  const pages = query.view === 'pages'
  const column = (
    id: string,
    title: string,
    display: Column<MeasuredSourceRow>['display'],
    more: Partial<Column<MeasuredSourceRow>> = {},
  ): Column<MeasuredSourceRow> => ({
    ...{ id, title, display },
    sort: () => 0,
    sortLabel: t('ztSortBy', { column: title }),
    ...more,
  })
  const columns = [
    {
      id: 'pick',
      title: t('ztSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('ztSelectPage')}
          checked={rows.length > 0 && rows.every((row) => picked.includes(row.item))}
          change={(on) => pick(on ? rows.map((row) => row.item) : [])}
        />
      ),
      display: (row: MeasuredSourceRow) => (
        <Check
          hiddenLabel
          label={t('ztSelectRow', { name: row.item })}
          checked={picked.includes(row.item)}
          change={(on) => pick(on ? [...picked, row.item] : picked.filter((one) => one !== row.item))}
        />
      ),
    },
    column(
      'item',
      t(pages ? 'kvPage' : 'kvWebsite'),
      (row) => {
        const { path, host } = addressParts(row)
        return (
          <Button
            variant="link"
            className="kv-item kv-source"
            aria-expanded={row.item === item}
            title={row.item}
            onClick={() => open(row.item)}
          >
            <i className={looks[row.owner]} title={t(names[row.owner])} />
            <span>
              <bdi>{pages ? (row.item.includes('/') ? path : t('tcUnknownPage')) : row.item}</bdi>
              {pages && (
                <span className="sub">
                  <bdi>{host}</bdi>
                </span>
              )}
            </span>
          </Button>
        )
      },
      { mobile: true },
    ),
    column(
      'answers',
      t('kvAnswers'),
      (row) => (
        <BarValue
          value={row.answers}
          max={answers}
          label={row.answers}
          title={t('kvOf', { part: row.answers, whole: answers })}
        />
      ),
      { mobile: true },
    ),
    ...(narrow
      ? []
      : [
          column(
            'change',
            t('kvShare'),
            (row) => (
              <span className="kv-share">
                {share(row.percent, locale)}
                <Delta value={row.change} title={t('kvPoints')} flat={row.owner !== 'own'} />
              </span>
            ),
            { numeric: true },
          ),
          column('questions', t('kvTabQuestions'), (row) => row.questions, { numeric: true }),
          ...(assistants.length > 1 && !query.assistant
            ? assistants.slice(0, mostColumns).map((one) =>
                column('by:' + one.id, shortName(one), (row) => row.assistants[one.id] || '–', {
                  numeric: true,
                }),
              )
            : []),
        ]),
  ]
  return (
    <DataTable
      caption={t(pages ? 'kvPages' : 'kvWebsites')}
      rows={rows}
      columns={columns}
      identify={(row) => row.item}
      marked={(row) => row.item === item}
      pick={(row) => open(row.item === item ? undefined : row.item)}
      empty={
        <div className="kv-none">
          <strong>{t(narrowed ? 'kvNoHits' : 'kvNoSources')}</strong>
          {narrowed && (
            <Button
              onClick={() =>
                change({
                  ...{ ztText: undefined, ztOwner: undefined },
                  ...{ ztSource: undefined, ztKind: undefined },
                })
              }
            >
              {t('kvReset')}
            </Button>
          )}
        </div>
      }
      serverSort={{
        column: query.sort,
        descending: query.descending,
        change: (id, descending) =>
          change({
            ztSort: MeasuredSourceSort.safeParse(id).data,
            direction: descending ? undefined : 'asc',
          }),
      }}
    />
  )
}

// The questions whose answers lead to one page or website, beside the list.
function SourceDetail({
  query: { assistant, kind, view },
  item,
  known,
  adopt,
  close,
  pages,
}: {
  query: Listed
  item: string
  known: Known
  adopt: (domain: string) => ReactNode
  close: () => void
  pages: (domain: string) => void
}) {
  const { t, site } = usePage()
  const query = useSource({ view, item, kind, ...(assistant && { assistant }) })
  const { data } = query
  const { path } = addressParts({ item, domain: item })
  return (
    <Detail
      title={<bdi>{view === 'pages' ? (item.includes('/') ? path : t('tcUnknownPage')) : item}</bdi>}
      sub={data && data.domain + ' · ' + t('kvBelongsTo', { owner: t(names[data.owner]) })}
      close={close}
      tools={
        <>
          {view === 'domains' && (
            <Button
              variant="ghost"
              icon="pages"
              className="icon-only"
              aria-label={t('kvItsPages')}
              title={t('kvItsPages')}
              onClick={() => pages(item)}
            />
          )}
          {data && (view === 'domains' || item.includes('/')) && (
            <a
              className="btn ghost icon-only"
              href={data.url ?? 'https://' + data.domain}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('kvOpenPage')}
              title={t('kvOpenPage')}
            >
              <Icon name="external" />
            </a>
          )}
        </>
      }
    >
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : (
        <Behind
          data={data}
          known={known}
          adopt={data.owner === 'other' && site.canStart && adopt(data.domain)}
        />
      )}
    </Detail>
  )
}

function Behind({ data, known, adopt }: { data: MeasuredSource; known: Known; adopt: ReactNode }) {
  const { t, locale, site, openSite } = usePage()
  const values = data.points.flatMap((point) =>
    point.answers ? [(100 * point.linked) / point.answers] : [],
  )
  return (
    <>
      <section className="kv-part" aria-label={t('kvAnswers')}>
        <dl className="kv-pair three">
          <div>
            <dt>{t('kvAnswers')}</dt>
            <dd>{t('kvOf', { part: data.answers, whole: data.of })}</dd>
          </div>
          <div>
            <dt>{t('kvMeasurement')}</dt>
            <dd>{displayDate(data.at, locale)}</dd>
          </div>
          <div>
            <dt>{t('kvCourse')}</dt>
            <dd>
              <Trend label={t('kvCourse') + ': ' + data.item} values={values} />
            </dd>
          </div>
        </dl>
        {adopt}
      </section>
      <section className="kv-part" aria-label={t('kvTabQuestions')}>
        <h3>
          {t('kvTabQuestions')} <span className="sub">{data.total}</span>
        </h3>
        <ul className="kv-behind">
          {data.questions.map((row) => (
            <li key={row.prompt}>
              <Button variant="row" onClick={() => openSite(site, '/ki/prompts', { entry: row.prompt })}>
                <span>
                  <bdi>
                    {row.question ??
                      known.find(({ prompt }) => prompt === row.prompt)?.text ??
                      t('kvNoWords')}
                  </bdi>
                  <span className="sub">
                    {row.answers
                      .flatMap(({ assistant }) => {
                        const one = data.assistants.find(({ id }) => id === assistant)
                        return one ? [speakerName(one)] : []
                      })
                      .join(', ')}
                  </span>
                </span>
                <span>{t('kvOf', { part: row.answers.length, whole: row.of })}</span>
              </Button>
            </li>
          ))}
        </ul>
        {data.total > data.questions.length && (
          <p className="sub">{t('ztxMore', { shown: data.questions.length, count: data.total })}</p>
        )}
      </section>
    </>
  )
}

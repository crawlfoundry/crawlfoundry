import { useMemo, useState } from 'react'
import type { StudyPage, StudyResult } from '@crawlfoundry/contracts/competitor-study'
import { BarValue, Button, DataTable, Pager, Panel, Select, type Column } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { StudyArticle } from './competitor-study-side.tsx'
import { ownKnown, ownSide, useStudyWords } from './competitor-study-words.ts'
import { pagerText } from './overview-pager.ts'
import { SearchBox } from './search-box.tsx'

type Show = NonNullable<Search['cpShow']>
const shows = ['strong', 'weak', 'rising', 'falling', 'lacking'] as const satisfies readonly Show[]
const size = 10
const courses = { falling: 0, steady: 1, rising: 2 } as const
const tones = { rising: 'good', falling: 'bad', steady: undefined, unknown: undefined } as const

const fits: Record<Show, (page: StudyPage, known: boolean) => boolean> = {
  strong: ({ standing }) => standing === 'strong',
  weak: ({ standing }) => standing === 'weak',
  rising: ({ course }) => course === 'rising',
  falling: ({ course }) => course === 'falling',
  lacking: (page, known) => ownSide(page, known) === 'lack',
}
type Order = 'title' | 'topic' | 'visits' | 'keywords' | 'top' | 'course'
const orderOf = (value = '-visits') => ({
  column: value.replace(/^-/, '') as Order,
  descending: value.startsWith('-'),
})

// Every article that was read or listed, so each of them can be found again.
export function StudyPages({ result, pages }: { result: StudyResult; pages: StudyPage[] }) {
  const { t, locale, search, go, path } = usePage()
  const words = useStudyWords()
  const [chosen, choose] = useState<string>()
  const { cpTopic, cpShow, cpFind = '' } = search
  const set = (next: Partial<Search>, replace = false) =>
    go(path, { ...search, page: undefined, ...next }, replace)
  const order = orderOf(search.cpOrder)
  const names = useMemo(
    () => new Map(result.topics.map((topic) => [topic.id, words.topic(topic)])),
    [result.topics, locale],
  )
  const articles = useMemo(() => pages.filter(({ article }) => article), [pages])
  const inTopic = articles.filter(
    ({ topic, title, path }) =>
      (!cpTopic || topic === cpTopic) &&
      (!cpFind || (title + ' ' + path).toLowerCase().includes(cpFind.toLowerCase())),
  )
  const known = ownKnown(result)
  const fitting = (show: Show) => inTopic.filter((page) => fits[show](page, known))
  const rows = cpShow ? fitting(cpShow) : inTopic
  // A choice nobody has data for would only ever say zero.
  const followed = articles.some(({ course }) => course !== 'unknown')
  const offered = shows.filter((show) =>
    show === 'lacking' ? known : followed || (show !== 'rising' && show !== 'falling'),
  )
  const value = (page: StudyPage): string | number | null => {
    switch (order.column) {
      case 'title':
        return page.title || page.path
      case 'topic':
        return names.get(page.topic) ?? ''
      case 'visits':
        return page.visits
      case 'keywords':
        return page.keywords
      case 'top':
        return page.top10Share
      case 'course':
        return page.course === 'unknown' ? null : courses[page.course]
    }
  }
  // Without a value a row stays last in both directions.
  const sorted = [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    const by = typeof x === 'string' ? x.localeCompare(String(y), locale) : x - Number(y)
    return order.descending ? -by : by
  })
  const last = Math.max(1, Math.ceil(sorted.length / size))
  const at = Math.min(search.page ?? 1, last)
  const shown = sorted.slice((at - 1) * size, at * size)
  const open = shown.find(({ url }) => url === chosen) ?? shown[0]
  const most = Math.max(0, ...articles.map(({ visits }) => visits ?? 0))
  const columns: Column<StudyPage>[] = [
    {
      id: 'title',
      title: t('cyArticle'),
      mobile: true,
      sort: () => 0,
      display: (page) => (
        <Button
          variant="link"
          className="cst-pick"
          title={page.path}
          aria-pressed={page === open}
          onClick={() => choose(page.url)}
        >
          <bdi>{page.title || page.path}</bdi>
        </Button>
      ),
    },
    {
      id: 'topic',
      title: t('cyTopic'),
      sort: () => 0,
      display: ({ topic }) => <span className="cst-cut">{names.get(topic) ?? t('cyNoTopic')}</span>,
    },
    {
      id: 'visits',
      title: t('cyVisits'),
      mobile: true,
      sort: () => 0,
      display: ({ visits, standing }) =>
        visits === null ? (
          <span title={t('cyStanding_unlisted')}>–</span>
        ) : (
          <BarValue
            value={visits}
            max={most}
            label={words.count(visits)}
            title={t(`cyStanding_${standing}`)}
          />
        ),
    },
    {
      id: 'keywords',
      title: t('cyKeywords'),
      numeric: true,
      sort: () => 0,
      display: ({ keywords }) => words.count(keywords),
    },
    {
      id: 'top',
      title: t('cyPageOne'),
      numeric: true,
      sort: () => 0,
      display: ({ top10Share }) => words.share(top10Share),
    },
    {
      id: 'course',
      title: t('cyCourse'),
      sort: () => 0,
      display: (page) => (
        <span className={tones[page.course]} title={words.moved(page)}>
          {page.course === 'unknown' ? '–' : t(`cyCourse_${page.course}`)}
        </span>
      ),
    },
  ]
  const clear = () => set({ cpTopic: undefined, cpShow: undefined, cpFind: undefined })
  return (
    <div className="cst-every">
      <Panel title={t('cyAll')} className="cst-table">
        <div className="table-filter-row" role="group" aria-label={t('cyShow')}>
          <SearchBox label={t('cyFind')} stored={cpFind} change={(cpFind) => set({ cpFind }, true)} />
          <Select
            label={t('cyTopic')}
            value={cpTopic ?? ''}
            options={[
              { value: '', label: t('cyEveryTopic') },
              ...result.topics.map(({ id }) => ({ value: id, label: names.get(id) ?? id })),
            ]}
            change={(id) => set({ cpTopic: id || undefined })}
          />
          <span className="table-quick" role="group" aria-label={t('cyShow')}>
            <Button
              variant="ghost"
              className="table-chip"
              aria-pressed={!cpShow}
              onClick={() => set({ cpShow: undefined })}
            >
              {t('cyShow_all')} <b>{words.count(inTopic.length)}</b>
            </Button>
            {offered.map((show) => (
              <Button
                key={show}
                variant="ghost"
                className="table-chip"
                aria-pressed={cpShow === show}
                onClick={() => set({ cpShow: cpShow === show ? undefined : show })}
              >
                {t(`cyShow_${show}`)} <b>{words.count(fitting(show).length)}</b>
              </Button>
            ))}
          </span>
        </div>
        {sorted.length > 0 ? (
          <div className="cst-rows">
            <DataTable
              caption={t('cyAll')}
              rows={shown}
              columns={columns}
              identify={({ url }) => url}
              marked={(page) => page === open}
              pick={(page) => choose(page.url)}
              empty={null}
              serverSort={{
                ...order,
                change: (column, descending) => set({ cpOrder: (descending ? '-' : '') + column }, true),
              }}
            />
          </div>
        ) : (
          <div className="cst-nothing cst-fill cst-none">
            <strong>{t('cyNoMatch')}</strong>
            <Button onClick={clear}>{t('cyClear')}</Button>
          </div>
        )}
        <Pager
          page={at}
          pageSize={size}
          total={sorted.length}
          sizes={[size]}
          change={({ page }) => set({ page: page > 1 ? page : undefined }, true)}
          text={pagerText(t, locale)}
        />
      </Panel>
      <section className="panel cst-side" aria-live="polite">
        {open ? (
          <StudyArticle page={open} result={result} />
        ) : (
          <p className="cst-nothing cst-fill">{t('cyNoMatch')}</p>
        )}
      </section>
    </div>
  )
}

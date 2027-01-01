import type { StudyPage, StudyResult } from '@crawlfoundry/contracts/competitor-study'
import { Button, Panel } from '@crawlfoundry/ui'
import type { ReactNode } from 'react'
import { formatDay } from './analytics-labels.ts'
import { hasEarlier } from './competitor-study-data.ts'
import { usePage } from './context.ts'
import { featureName, pathOf, useStudyWords } from './competitor-study-words.ts'

const lines = 5

function Tile({
  name,
  value,
  note,
  hint,
  children,
}: {
  name: string
  value: string
  note: ReactNode
  hint?: string | undefined
  children?: ReactNode
}) {
  return (
    <div className="cst-tile" title={hint} tabIndex={hint ? 0 : undefined}>
      <span>{name}</span>
      <div>
        <b className="figure">{value}</b>
        {children}
      </div>
      <small>{note}</small>
    </div>
  )
}

function Course({ values }: { values: number[] }) {
  const [width, height] = [96, 30]
  const most = Math.max(...values, 1)
  const points = values.map(
    (value, i) =>
      [3 + (i / (values.length - 1)) * (width - 6), height - 3 - (value / most) * (height - 6)] as const,
  )
  const last = points.at(-1)!
  return (
    <svg className="cst-course" width={width} height={height} aria-hidden="true">
      <path d={'M' + points.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join('L')} />
      <circle cx={last[0]} cy={last[1]} r={2.5} />
    </svg>
  )
}

export function StudyFigures({
  result,
  pages,
}: {
  result: StudyResult
  pages: StudyPage[] | undefined
}) {
  const { t, locale } = usePage()
  const words = useStudyWords()
  const { coverage, history, day } = result
  const months = history.flatMap(({ visits }) => (visits === null ? [] : [visits]))
  const [from, to] = [months[0], months.at(-1)]
  const change = months.length > 1 && from ? (to ?? 0) / from - 1 : undefined
  const listed = pages?.filter(({ article, standing }) => article && standing !== 'unlisted')
  const moving = (course: StudyPage['course']) => listed?.filter((page) => page.course === course).length
  const [rising, falling] = [moving('rising'), moving('falling')]
  // Without a second list nobody knows a course, which is not the same as none.
  const followed = listed?.some(({ course }) => course !== 'unknown')
  const [steady, unknown] = [moving('steady'), moving('unknown')]
  const sitemap = coverage.sitemapArticles
  return (
    <section className="panel cst-tiles">
      <Tile
        name={t('cyVisitsMonth')}
        value={words.count(coverage.visitsTotal ?? coverage.visitsListed)}
        hint={t(coverage.visitsTotal === null ? 'cyVisitsPart' : 'cyVisitsHint', {
          date: formatDay(day, locale),
        })}
        note={
          change === undefined ? (
            t('cyNoHistory')
          ) : (
            <span className={change < 0 ? 'bad' : 'good'}>
              {t('cyChange', {
                change: words.signed(change, words.share(Math.abs(change))),
                months: months.length,
              })}
            </span>
          )
        }
      >
        {months.length > 2 && <Course values={months} />}
      </Tile>
      <Tile
        name={t('cyFourFifths')}
        value={words.count(coverage.fourFifths)}
        note={t('cyOfListed', { count: words.count(coverage.articles) })}
        hint={t('cyFourFifthsHint')}
      />
      <Tile
        name={t('cyUnfound')}
        value={sitemap ? words.count(Math.max(0, sitemap - coverage.articles)) : '–'}
        note={sitemap ? t('cyOfSitemap', { count: words.count(sitemap) }) : t('cyNoSitemap')}
        hint={coverage.floor ? t('cyFloor', { count: coverage.floor }) : undefined}
      />
      <Tile
        name={t('cyMoves')}
        value={followed === false ? '–' : words.count(rising) + ' / ' + words.count(falling)}
        note={
          followed === false
            ? t('cyNoCourse')
            : t('cyStill', { steady: words.count(steady), unknown: unknown ?? 0 })
        }
        hint={t(
          followed === false ? 'cyMovedNone' : pages && hasEarlier(pages) ? 'cyMovesRun' : 'cyMovesHint',
        )}
      />
    </section>
  )
}

// Where the own website is ahead, what is better left alone and what nobody can know from the
// data. A card without content gives its width to the others.
export function StudyCards({
  result,
  pages,
  buy,
  openPage,
}: {
  result: StudyResult
  pages: StudyPage[]
  // Set while lists are missing that this person may buy.
  buy: (() => void) | undefined
  openPage: (page: StudyPage) => void
}) {
  const { t } = usePage()
  const words = useStudyWords()
  const ahead = result.versus.filter(({ verdict }) => verdict === 'ahead').slice(0, lines)
  const byUrl = new Map(pages.map((page) => [page.url, page]))
  const avoid = result.avoid.slice(0, lines)
  const gaps = result.coverage.gaps
    .slice(0, lines)
    .map((gap) => ({ gap, ...words.gapWords(gap, result) }))
  return (
    <div className="cst-three">
      {ahead.length > 0 && (
        <Panel title={t('cyAhead')}>
          <ul className="cst-ahead">
            <li className="cst-heads">
              <span>{t('cyAheadHead')}</span>
              <b>{t('cyYou')}</b>
              <b>{t('cyThere')}</b>
            </li>
            {ahead.map(({ feature, own, strong, rival }) => (
              <li key={feature}>
                <span>{t(featureName(feature))}</span>
                <b className="good">{words.measure(feature, own)}</b>
                <b>{words.measure(feature, strong ?? rival)}</b>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {avoid.length > 0 && (
        <Panel title={t('cyAvoid')}>
          <ul className="cst-list">
            <li className="cst-heads">
              <span>{t('cyAvoidHead')}</span>
              <b>{t('cyVisits')}</b>
            </li>
            {avoid.map((url) => {
              const page = byUrl.get(url)
              return (
                <li key={url}>
                  <Button variant="row" disabled={!page} onClick={() => page && openPage(page)}>
                    <span>
                      <bdi>{page?.title || pathOf(url)}</bdi>
                    </span>
                    <b>{words.count(page?.visits)}</b>
                  </Button>
                </li>
              )
            })}
          </ul>
        </Panel>
      )}
      <Panel
        title={t('cyGaps')}
        tools={
          buy && (
            <Button variant="ghost" icon="download" onClick={buy}>
              {t('cyGetData')}
            </Button>
          )
        }
      >
        <ul className="cst-gaps">
          {(gaps.length ? gaps : [{ gap: 'none', name: t('cyGapNone'), why: t('cyGapNoneWhy') }]).map(
            ({ gap, name, why }) => (
              <li key={gap}>
                <strong>{name}</strong>
                <small>{why}</small>
              </li>
            ),
          )}
        </ul>
      </Panel>
    </div>
  )
}

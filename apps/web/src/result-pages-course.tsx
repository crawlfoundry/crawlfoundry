import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  GhostChart,
  Icon,
  Loading,
  PageHeader,
  PeriodPicker,
  Table,
} from '@crawlfoundry/ui'
import type { ResultCourse } from '@crawlfoundry/contracts/result-pages'
import { LineChart, Mark, type Line } from './competitors-chart.tsx'
import { sideOf } from './competitors-data.ts'
import { displayDate, usePage } from './context.ts'
import { useCrumb } from './page-path.ts'
import { downloadBlob } from './delimited.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { rankingOptions } from './period-range.ts'
import {
  countryText,
  monthText,
  placeText,
  sameSubject,
  stored,
  subjectKey,
  subjectSearch,
  useCourses,
  useResultPages,
  type Subject,
} from './result-pages-data.ts'
import { Refused } from './result-pages-parts.tsx'

// A phrase has two views of its own beside its results in the list: where each website stood
// over the months, and the own page beside the others.
type PhraseView = 'history' | 'compare'
export function PhraseHead({
  subject,
  view,
  context,
  actions,
}: {
  subject: Subject
  view: PhraseView
  context?: ReactNode
  actions?: ReactNode
}) {
  const { t, go, href, site } = usePage()
  const crumb = useCrumb()
  const target = (id?: PhraseView) => ({ site: site.workspaceId, ...subjectSearch(subject, id) })
  return (
    <PageHeader<PhraseView>
      trail={[crumb(t('srpTitle'), '/ergebnisse', target())]}
      title={<span dir="auto">{subject.phrase}</span>}
      tabs={{
        label: t('srpViews'),
        selected: view,
        items: [
          { id: 'history', label: t('srpCourse') },
          { id: 'compare', label: t('srpComparison') },
        ],
        change: (id) => go('/ergebnisse', target(id)),
        href: (id) => href('/ergebnisse', target(id)),
      }}
      context={context}
      actions={actions}
    />
  )
}

// The way through phrases that were chosen together.
function Together({ subject }: { subject: Subject }) {
  const { t, go, href, site, search } = usePage()
  const { subjects } = useCourses()
  const at = subjects.findIndex((entry) => sameSubject(entry, subject))
  if (at < 0 || subjects.length < 2) return null
  const step = (icon: 'left' | 'right', next: Subject | undefined, label: string) => {
    const target = next && {
      ...{ site: site.workspaceId, range: search.range },
      ...subjectSearch(next, 'history'),
    }
    return (
      <Button
        icon={icon}
        className="icon-only"
        disabled={!next}
        aria-label={label}
        title={next ? label + ': ' + next.phrase : label}
        href={target && href('/ergebnisse', target)}
        onClick={() => target && go('/ergebnisse', target)}
      />
    )
  }
  return (
    <span className="srp-together" role="group" aria-label={t('srpSelection')}>
      {step('left', subjects[at - 1], t('srpBefore'))}
      <span>{t('srpAt', { at: at + 1, count: subjects.length })}</span>
      {step('right', subjects[at + 1], t('srpNext'))}
    </span>
  )
}

const spans = { '3m': 3, '6m': 6, '12m': 12 } as const
type Span = keyof typeof spans
const spanOf = (range: string | undefined): Span => (range === '3m' || range === '6m' ? range : '12m')

export function ResultCoursePage({
  subject,
  polling,
  buy,
}: {
  subject: Subject
  polling: boolean
  buy: (subjects: Subject[], title?: string) => void
}) {
  const { t, go, search, site } = usePage()
  const api = useResultPages()
  const query = useSiteQuery(
    [stored, { part: 'course ' + subjectKey(subject) }],
    (signal) => api.course(subject, signal),
    true,
    (value) => value.running && polling,
  )
  const courses = useCourses()
  const span = spanOf(search.range)
  // Phrases chosen together show what their missing courses cost, once and only if one country
  // can be bought at once.
  useEffect(() => {
    const { subjects, asked } = courses
    const [first] = subjects
    if (asked || !first || !site.canStart) return
    courses.ask()
    if (subjects.every((s) => s.market === first.market && s.language === first.language)) buy(subjects)
  }, [])
  const data = query.data
  function content() {
    if (query.isError) return <Refused query={query} />
    if (!data) return <Loading label={t('loading')} />
    if (data.sites.length)
      return <Course key={subjectKey(subject)} {...{ data, subject, span }} buy={() => buy([subject])} />
    const backdrop = <GhostChart label={t('srpMonthly')} />
    return data.running ? (
      <EmptyState state="running" {...{ backdrop }} title={t('srpCourseFetching')} />
    ) : (
      <EmptyState
        state="start"
        {...{ backdrop }}
        title={t('srpCourseEmpty')}
        note={t('srpCourseHint')}
        action={
          <Button
            variant="primary"
            icon="trend"
            disabled={!site.canStart}
            onClick={() => buy([subject])}
          >
            {t('srpCourseFetch')}
          </Button>
        }
      />
    )
  }
  return (
    <>
      <PhraseHead
        subject={subject}
        view="history"
        context={
          <>
            <Together subject={subject} />
            <PeriodPicker
              label={t('prLabel')}
              value={span}
              options={rankingOptions(t).flatMap(({ value, ...option }) =>
                value in spans ? [{ ...option, value: value as Span }] : [],
              )}
              shortFold
              change={(next) =>
                go('/ergebnisse', { ...search, range: next === '12m' ? undefined : next }, true)
              }
            />
          </>
        }
      />
      {content()}
    </>
  )
}

// Every colour of a line stands for one website, so no more fit next to the own one.
const rivals = 10
const start = 5
function Course({
  data,
  subject,
  span,
  buy,
}: {
  data: ResultCourse
  subject: Subject
  span: Span
  buy: () => void
}) {
  const { t, locale, site } = usePage()
  const api = useResultPages()
  const command = useCommand('result-course')
  const { sites } = data
  // Each website keeps its colour while it is on, whatever else is switched.
  const [slots, setSlots] = useState<ReadonlyMap<string, number>>(
    () => new Map(sites.slice(0, start + 1).map(({ host, own }, i) => [host, own ? 0 : i || 1])),
  )
  const from = 12 - spans[span]
  const months = data.months.slice(from)
  const full = [...slots.values()].filter(Boolean).length >= rivals
  function toggle(host: string, own: boolean) {
    const next = new Map(slots)
    if (next.delete(host)) return setSlots(next)
    const used = new Set(slots.values())
    const free = Array.from({ length: rivals }, (_, i) => i + 1).find((slot) => !used.has(slot))
    if (own) next.set(host, 0)
    else if (free) next.set(host, free)
    setSlots(next)
  }
  const lines = sites.flatMap(({ host, own, positions }): Line[] => {
    const slot = slots.get(host)
    if (slot === undefined) return []
    return [{ key: host, side: sideOf({ host, label: null, own }, slot), values: positions.slice(from) }]
  })
  // The scale follows the whole year of the phrase, never the chosen lines or period.
  const worst = Math.max(10, ...sites.flatMap(({ positions }) => positions.map((p) => p ?? 1)))
  const step = worst > 20 ? 10 : 5
  const high = Math.ceil(worst / step) * step
  const missing = data.months.slice(0, -1).some(({ at }) => at === null)
  const blank = months.map(({ at }) => at === null)
  const latest = data.months.findLast(({ at }) => at !== null)
  const archive = new Set(months.filter((m) => m.archive).map((m) => m.month))
  const unread = new Map(months.filter((m) => m.unknown).map((m) => [m.month, m.unknown]))
  const monthLabel = (month: string) =>
    monthText(month, locale) + (archive.has(month) ? ' *' : '') + (unread.has(month) ? ' ?' : '')
  const gap = unread.size ? 'srpCourseGaps' : blank.some(Boolean) ? 'srpGapsAndBlank' : 'srpGaps'
  const place = placeText({ ...subject, town: data.town }, locale, t)
  return (
    <>
      <div className="srp-room">
        <section className="panel srp-course-panel" aria-label={t('srpMonthly')}>
          <header className="panel-title">
            <h2>{t('srpMonthly')}</h2>
          </header>
          <div className="srp-sites" role="group" aria-label={t('srpSites')} tabIndex={0}>
            {sites.map(({ host, own, positions }) => {
              const slot = slots.get(host)
              const on = slot !== undefined
              const none = positions.slice(from).every((position) => position === null)
              return (
                <Button
                  key={host}
                  className={'srp-site' + (on ? ' on' : '')}
                  aria-pressed={on}
                  disabled={!on && !own && full}
                  title={
                    !on && !own && full
                      ? t('srpSitesFull', { count: rivals })
                      : none
                        ? t(unread.size ? 'srpUnknown' : 'srpSiteNone')
                        : host
                  }
                  onClick={() => toggle(host, own)}
                >
                  {on ? <Mark side={sideOf({ host, label: null, own }, slot)} /> : <i />}
                  <bdi>{host}</bdi>
                </Button>
              )
            })}
          </div>
          <div className="srp-course-chart">
            <LineChart
              days={months.map(({ month }) => month)}
              lines={lines}
              axis={{
                low: 1,
                high,
                ticks: [1, ...(high > 20 ? [10] : [5, 10]), ...(high > 10 ? [high] : [])],
              }}
              format={(value) => String(Math.round(value))}
              dayText={monthLabel}
              dayHint={(month) =>
                [
                  monthLabel(month),
                  ...(archive.has(month) ? [t('srpArchive')] : []),
                  ...(unread.get(month) ?? []).map((n) => t('srpUnreadable', { n })),
                ].join(' · ')
              }
              label={t('srpMonthly')}
              blank={{ days: blank, text: t('srpNotFetched') }}
              ends
              invert
              // A far own place would squeeze the first ten together.
              log={high > 20}
              height={380}
              width={1080}
            />
          </div>
          <CourseTable {...{ months, from }} sites={sites} />
          {command.problem}
          <footer className="srp-foot">
            <span className="page-stand">
              {t(gap)}
              {archive.size > 0 && ' * ' + t('srpArchive')}
            </span>
            {data.running ? (
              <span className="srp-onway" role="status">
                <Icon name="loading" />
                {t('srpMissingFetching')}
              </span>
            ) : (
              missing && (
                <Button variant="link" icon="trend" disabled={!site.canStart} onClick={buy}>
                  {t('srpMissingFetch')}
                </Button>
              )
            )}
            <Button
              variant="link"
              icon="download"
              disabled={command.pending}
              onClick={() =>
                command.run(
                  () => api.courseFile(subject),
                  (file) => downloadBlob(site.domain + '-result-history.csv', file),
                )
              }
            >
              {t('srpFile')}
            </Button>
          </footer>
        </section>
      </div>
      <p className="page-stand">
        {latest?.at &&
          t('srpCourseStand', {
            date: displayDate(latest.at, locale),
            place: latest.archive
              ? countryText(subject.market, locale) + ' · ' + t('srpArchive')
              : place,
          })}
      </p>
    </>
  )
}

// The same numbers for people who cannot see the lines.
function CourseTable({
  months,
  sites,
  from,
}: {
  months: ResultCourse['months']
  sites: ResultCourse['sites']
  from: number
}) {
  const { t, locale } = usePage()
  return (
    <div className="ca-hidden">
      <Table caption={t('srpMonthly')}>
        <thead>
          <tr>
            <th scope="col">{t('srpSite')}</th>
            {months.map(({ month, archive }) => (
              <th key={month} scope="col">
                {monthText(month, locale)}
                {archive && ' · ' + t('srpArchive')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sites.map(({ host, positions }) => (
            <tr key={host}>
              <th scope="row">{host}</th>
              {months.map(({ month, at, unknown }, i) => (
                <td key={month}>
                  {at === null
                    ? t('srpNotFetched')
                    : (positions[from + i] ?? (unknown ? t('srpUnknown') : '–'))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

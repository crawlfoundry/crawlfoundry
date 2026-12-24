import './activity.css'
import { useEffect, useRef, useState } from 'react'
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from '@tanstack/react-query'
import {
  ActivityGroup,
  type ActivityDay,
  type ActivityDays,
  type ActivityOverview,
} from '@crawlfoundry/contracts/activity'
import {
  Button,
  EmptyState,
  Field,
  GhostChart,
  GhostTable,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Panel,
  PeriodPicker,
  Select,
  Share,
} from '@crawlfoundry/ui'
import { ActivityChart, groupLabel } from './activity-chart.tsx'
import { ActivityTimeline, AllJobs, Outcomes, type ActivityScope } from './activity-timeline.tsx'
import { websites } from './customers-data.ts'
import {
  addStates,
  dayJobs,
  dayText,
  exportActivity,
  outcomeParts,
  shownDays,
  topicNote,
  triggerName,
} from './organization-activity.ts'
import type { OrganizationPage } from './organization-context.ts'
import { orgApi } from './organization-api.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { RequestError } from './api.ts'

type Choice = ActivityOverview['triggers'][number]
type Period = '14' | '30' | '60'
const periods: readonly Period[] = ['14', '30', '60']
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

export function OrganizationHistory(page: OrganizationPage) {
  const { t, view, data, generation, search, locale, go, feed } = page
  const o = view.organization
  const org = o.organizationId
  const rows = websites(view, data.sites)
  const sites = new Map(rows.map(({ site }) => [site.workspaceId, site]))
  const selected = rows.find(({ site }) => site.workspaceId === search.filter)?.site
  const inaccessible = !!search.filter && !selected
  const group = ActivityGroup.safeParse(search.status).data
  const [text, change] = useState('')
  const [term, filter] = useState('')
  const [by, setBy] = useState<Choice>()
  const [chosen, setPeriod] = useState<Period>()
  const [day, setDay] = useState<string>()
  useEffect(() => {
    const timer = setTimeout(() => filter(text.trim()), 250)
    return () => clearTimeout(timer)
  }, [text])

  const api = orgApi(data.identity.session, o)
  const period: 14 | 30 | 60 = chosen === '14' ? 14 : chosen === '60' ? 60 : 30
  const request = {
    zone,
    period,
    workspaceId: selected?.workspaceId,
    by: by?.key,
    term: term || undefined,
  }
  const listed = { ...request, group, day }
  // Rows of a website that is not visible here are refused, never shown.
  function checked(result: ActivityDays) {
    const foreign = (id: string | null) =>
      id !== null &&
      ((selected && id !== selected.workspaceId) || !rows.some((r) => r.site.workspaceId === id))
    if (
      result.organizationId !== org ||
      result.days.some((d) =>
        [...d.changes, ...d.tasks, ...d.jobs.flatMap((g) => g.rows)].some((r) => foreign(r.workspaceId)),
      )
    )
      throw new RequestError('proxy')
    return result
  }
  const access = [generation, org, o.accessRevision, data.directory?.moduleStamp]
  // A new filter keeps the previous rows until its own arrive, other rights never do.
  const keep = <T,>(previous: T | undefined, before?: { queryKey: readonly unknown[] }) =>
    JSON.stringify(before?.queryKey.slice(1, -1)) === JSON.stringify(access) ? previous : undefined
  const live = {
    enabled: !inaccessible,
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
  } as const
  const overview = useQuery({
    ...live,
    placeholderData: keep,
    queryKey: ['org-activity', ...access, request],
    queryFn: async ({ signal }) => {
      const result = await api.activityOverview(request, signal)
      if (result.organizationId !== org) throw new RequestError('proxy')
      return result
    },
  })
  const history = useInfiniteQuery({
    ...live,
    placeholderData: keep,
    queryKey: ['org-activity-days', ...access, listed],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      checked(await api.activityDays({ ...listed, before: pageParam }, signal)),
    getNextPageParam: ({ days, remaining }) => (remaining ? days.at(-1)?.date : undefined),
  })
  const refresh = [overview.refetch, history.refetch] as const
  const revision = JSON.stringify([
    o.revision,
    rows.map(({ site }) => [site.workspaceId, site.revision]),
  ])
  const lastRevision = useRef(revision)
  useEffect(() => {
    if (lastRevision.current === revision) return
    lastRevision.current = revision
    if (!inaccessible) Promise.all(refresh.map((refetch) => refetch())).catch(feed.fail)
  }, [inaccessible, revision, ...refresh, feed])
  const download = useCommand(JSON.stringify(listed))

  const narrow = (status: string | undefined, website: string | undefined) =>
    go('/org/aktivitaet', { org, status, filter: website || undefined }, true)
  const clear = () => {
    change('')
    filter('')
    setBy(undefined)
    setDay(undefined)
    narrow(undefined, undefined)
  }
  const reset = <Button onClick={clear}>{t('clearFilters')}</Button>
  if (inaccessible) return <Notice icon="shield" title={t('notAvailable')} action={reset} />
  const head = <PageHeader title={t('orgActivity')} />
  if (overview.isPending)
    return (
      <div className="stack">
        {head}
        <Loading label={t('loading')} />
      </div>
    )
  if (overview.data?.first === null)
    return (
      <div className="stack">
        {head}
        <Unused {...page} />
      </div>
    )

  // The file covers the whole selection and reads it anew, so it never holds a
  // row this person may no longer see.
  async function read() {
    const days: ActivityDay[] = []
    for (let before: string | undefined; ;) {
      const part = checked(
        await api.activityDays({ ...listed, before, full: true }, AbortSignal.timeout(60_000)),
      )
      days.push(...part.days)
      before = part.days.at(-1)?.date
      if (!part.remaining || !before) return days
    }
  }
  const scope: ActivityScope = { page, sites, group, site: selected?.workspaceId }
  const course = overview.data && shownDays(overview.data)
  const dayName = day && dayText(day, locale, { weekday: 'long', day: 'numeric', month: 'long' })
  const loaded = history.data?.pages.flatMap(({ days }) => days) ?? []
  return (
    <div className="stack org-history">
      {head}
      <Panel>
        <div className="toolbar">
          <Select
            label={t('actvGroup')}
            value={group ?? ''}
            options={[
              { value: '', label: t('actvAll') },
              ...ActivityGroup.options.map((value) => ({ value, label: t(groupLabel[value]) })),
            ]}
            change={(value) => narrow(value || undefined, search.filter)}
          />
          {rows.length > 1 && (
            <Select
              label={t('filterSite')}
              value={selected?.workspaceId ?? ''}
              options={[
                { value: '', label: t('allSites') },
                ...rows.map(({ site }) => ({ value: site.workspaceId, label: site.domain })),
              ]}
              change={(value) => narrow(group, value)}
            />
          )}
          <Author t={t} by={by} triggers={overview.data?.triggers ?? []} change={setBy} />
          <Field
            label={t('actvSearch')}
            value={text}
            autoComplete="off"
            maxLength={100}
            change={change}
          />
          <PeriodPicker
            label={t('actvPeriod')}
            value={chosen ?? (course?.young && course.days.length <= 14 ? '14' : '30')}
            options={periods.map((value) => ({
              value,
              label: t('actvPeriodShort', { days: value }),
              title: t('actvPeriodDays', { days: value }),
            }))}
            change={(value) => {
              setPeriod(value)
              setDay(undefined)
            }}
          />
        </div>
        <ResultPanel query={overview}>
          {(result) => <Course page={page} result={result} group={group} day={day} select={setDay} />}
        </ResultPanel>
      </Panel>
      {course && !overview.isError && (
        <Panel
          className={'activity-history ' + locale}
          title={dayName ?? t('actvHistory')}
          tools={
            <div className="actions">
              {day && (
                <Button icon="close" onClick={() => setDay(undefined)}>
                  {t('actvShowDays')}
                </Button>
              )}
              <Button
                variant="ghost"
                icon="download"
                title={t('actvExport')}
                aria-label={t('actvExport')}
                disabled={download.pending || history.isError || !loaded.length || term !== text.trim()}
                onClick={() => download.run(read, (days) => exportActivity(page, days))}
              >
                CSV
              </Button>
              <AllJobs scope={scope}>
                {t('allJobs')}
                <Icon name="right" />
              </AllJobs>
            </div>
          }
        >
          {download.problem}
          <ResultPanel query={history}>
            {() =>
              loaded.length ? (
                <>
                  <ActivityTimeline scope={scope} days={loaded} today={course.today} />
                  <Older t={t} feed={feed} history={history} />
                </>
              ) : (
                <Notice
                  icon="history"
                  title={t('noHits')}
                  description={t('actvNoHits')}
                  action={reset}
                />
              )
            }
          </ResultPanel>
        </Panel>
      )}
    </div>
  )
}

function Author({
  t,
  by,
  triggers,
  change,
}: Pick<OrganizationPage, 't'> & {
  by: Choice | undefined
  triggers: Choice[]
  change: (by: Choice | undefined) => void
}) {
  // The chosen one stays in the list when the new period does not know it.
  const choices = by && !triggers.some(({ key }) => key === by.key) ? [by, ...triggers] : triggers
  return (
    (choices.length > 1 || by) && (
      <Select
        label={t('actvBy')}
        value={by?.key ?? ''}
        options={[
          { value: '', label: t('actvAnyone') },
          ...choices.map(({ key, trigger }) => ({
            value: key,
            // A choice covers every person who uses this program.
            label: trigger.by === 'connection' ? trigger.client : triggerName(t, trigger),
          })),
        ]}
        change={(value) => change(choices.find(({ key }) => key === value))}
      />
    )
  )
}

function Unused({ t, go, href, view }: OrganizationPage) {
  const org = view.organization.organizationId
  return (
    <EmptyState
      state="empty"
      backdrop={
        <>
          <GhostChart label={t('actvPerDay')} kind="bars" />
          <GhostTable
            label={t('actvHistory')}
            columns={[t('actvDay'), t('actvWhat'), t('orgWorkspace'), t('actvBy')]}
            rows={5}
          />
        </>
      }
      title={t('actvEmpty')}
      note={t('actvEmptyNote')}
      action={
        <Button
          variant="primary"
          href={href('/dashboard', { org })}
          onClick={() => go('/dashboard', { org })}
        >
          {t('orgAllSites')}
        </Button>
      }
    />
  )
}

function Older({
  t,
  feed,
  history,
}: Pick<OrganizationPage, 't' | 'feed'> & {
  history: UseInfiniteQueryResult<InfiniteData<ActivityDays>>
}) {
  const remaining = history.data?.pages.at(-1)?.remaining
  if (!remaining) return null
  return (
    <div className="activity-older">
      <Button
        disabled={history.isFetching}
        onClick={() => {
          history.fetchNextPage().catch(feed.fail)
        }}
      >
        {t('actvOlder', { count: remaining })}
      </Button>
    </div>
  )
}

// The sums of the period on the left, the days beside them.
function Course({
  page: { t, locale },
  result,
  group,
  day,
  select,
}: {
  page: OrganizationPage
  result: ActivityOverview
  group: ActivityGroup | undefined
  day: string | undefined
  select: (day: string | undefined) => void
}) {
  const { days, young } = shownDays(result)
  const sum = (count: (day: ActivityOverview['days'][number]) => number) =>
    days.reduce((n, item) => n + count(item), 0)
  const sums = { changes: sum((d) => d.changes), tasks: sum((d) => d.tasks), jobs: sum(dayJobs) }
  const largest = Math.max(1, ...Object.values(sums))
  const problems = outcomeParts(t, addStates(days.map(({ states }) => states)), 'problems')
  const { created, applied, declined } = result.tasks
  const notes = {
    changes: topicNote(t, result.actions),
    tasks:
      [
        created && t('actvNew', { count: created }),
        applied && t('actvDone', { count: applied }),
        declined && t('actvDeclined', { count: declined }),
      ]
        .filter(Boolean)
        .join(', ') || t('actvNone'),
    jobs: problems.length ? <Outcomes parts={problems} /> : t(sums.jobs ? 'actvNoErrors' : 'actvNone'),
  }
  return (
    <div className="activity-course">
      <div className="activity-sums">
        <div className="activity-main">
          <div className="figure">{(sums.changes + sums.tasks).toLocaleString(locale)}</div>
          <strong>{t('actvMain')}</strong>
          <span className="sub">
            {young && result.first
              ? t('actvSince', {
                  date: dayText(result.first, locale, { day: 'numeric', month: 'long' }),
                  jobs: sums.jobs,
                })
              : t('actvSpan', { days: days.length, jobs: sums.jobs })}
          </span>
        </div>
        <dl>
          {ActivityGroup.options.map((g) => (
            <div key={g} className={group && group !== g ? 'off' : undefined}>
              <dt>
                <i className={'dot ' + g} aria-hidden="true" />
                {t(groupLabel[g])}
              </dt>
              <dd>{sums[g].toLocaleString(locale)}</dd>
              <dd className="track" aria-hidden="true">
                <Share value={(sums[g] / largest) * 100} className={'fill ' + g} />
              </dd>
              <dd className="sub">{notes[g]}</dd>
            </div>
          ))}
        </dl>
      </div>
      <ActivityChart days={days} group={group} selected={day} select={select} t={t} locale={locale} />
    </div>
  )
}

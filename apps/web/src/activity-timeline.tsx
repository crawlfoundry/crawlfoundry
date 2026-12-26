import { Fragment, useState, type ReactNode } from 'react'
import { OrderKind } from '@crawlfoundry/contracts/orders'
import type { ActivityDay, ActivityGroup, Trigger } from '@crawlfoundry/contracts/activity'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Button, Icon, SiteMark, type SymbolName } from '@crawlfoundry/ui'
import type { OrganizationPage } from './organization-context.ts'
import type { Search } from './context.ts'
import {
  changeName,
  changeText,
  checkParts,
  dayItems,
  dayText,
  jobLook,
  jobName,
  nearDay,
  outcomeParts,
  subjectText,
  taskLook,
  topicLook,
  topics,
  triggerName,
  type DayItem,
  type JobBundle,
  type JobRow,
} from './organization-activity.ts'

export type ActivityScope = {
  page: OrganizationPage
  sites: ReadonlyMap<string, WorkspaceOverview>
  group: ActivityGroup | undefined
  // The filtered website.
  site: string | undefined
}

export function Outcomes({ parts }: { parts: ReturnType<typeof outcomeParts> }) {
  return parts.map(({ key, tone, text }, i) => (
    <Fragment key={key}>
      {i > 0 && ', '}
      <span className={'outcome ' + tone}>{text}</span>
    </Fragment>
  ))
}

// "All jobs", narrowed to the website of the filter or of one entry.
export function AllJobs({
  scope: { page, site },
  kind,
  workspaceId = site,
  children,
}: {
  scope: ActivityScope
  kind?: OrderKind
  workspaceId?: string | undefined
  children: ReactNode
}) {
  const org = page.view.organization.organizationId
  const target: Search = { ansicht: 'jobs', org, filter: workspaceId, dienst: kind }
  return (
    <Button
      variant="link"
      href={page.href('/dashboard', target)}
      onClick={() => page.go('/dashboard', target)}
    >
      {children}
    </Button>
  )
}

// An audit opens as its run, a task on its page. Both lead back to this list.
function EntryLink({
  scope: { page, sites, group, site },
  workspaceId,
  path,
  target,
  children,
}: {
  scope: ActivityScope
  workspaceId: string
  path: '/lauf' | '/action'
  target: Search
  children: ReactNode
}) {
  const own = sites.get(workspaceId)
  if (!own) return <strong>{children}</strong>
  const search: Search = { from: 'activity', status: group, filter: site, ...target }
  return (
    <Button
      variant="link"
      href={page.href(path, { ...search, site: workspaceId })}
      onClick={() => page.openSite(own, path, search)}
    >
      {children}
    </Button>
  )
}

// A check opens under Tools, a question asked for a website in its AI visibility.
function CheckLink({
  scope: { page, sites },
  job: { check, workspaceId },
  children,
}: {
  scope: ActivityScope
  job: JobRow
  children: ReactNode
}) {
  const own = workspaceId === null ? undefined : sites.get(workspaceId)
  if (!check?.number || (workspaceId !== null && !own)) return <strong>{children}</strong>
  if (own) {
    const search: Search = { check: check.number }
    return (
      <Button
        variant="link"
        href={page.href('/ki/explorer', { ...search, site: own.workspaceId })}
        onClick={() => page.openSite(own, '/ki/explorer', search)}
      >
        {children}
      </Button>
    )
  }
  const target: Search = { org: page.view.organization.organizationId, check: check.number }
  return (
    <Button variant="link" href={page.href('/tools', target)} onClick={() => page.go('/tools', target)}>
      {children}
    </Button>
  )
}

// Keyword research and local rankings open on their page of the website.
function PageLink({
  scope: { page, sites },
  workspaceId,
  path,
  children,
}: {
  scope: ActivityScope
  workspaceId: string | null
  path: '/keywords' | '/gebiet'
  children: ReactNode
}) {
  const own = workspaceId === null ? undefined : sites.get(workspaceId)
  if (!own) return <strong>{children}</strong>
  return (
    <Button
      variant="link"
      href={page.href(path, { site: own.workspaceId })}
      onClick={() => page.openSite(own, path)}
    >
      {children}
    </Button>
  )
}

function JobTitle({ scope, job }: { scope: ActivityScope; job: JobRow }) {
  const { t } = scope.page
  const name = jobName(t, job.kind, job)
  const listed = OrderKind.safeParse(job.kind).data
  return (
    <>
      {job.kind === 'discovery' || job.kind === 'area' ? (
        <PageLink
          scope={scope}
          workspaceId={job.workspaceId}
          path={job.kind === 'area' ? '/gebiet' : '/keywords'}
        >
          {name}
        </PageLink>
      ) : !listed || job.workspaceId === null ? (
        <CheckLink scope={scope} job={job}>
          {name}
        </CheckLink>
      ) : listed === 'audit' ? (
        <EntryLink scope={scope} workspaceId={job.workspaceId} path="/lauf" target={{ job: job.id }}>
          {name}
        </EntryLink>
      ) : (
        <AllJobs scope={scope} kind={listed} workspaceId={job.workspaceId}>
          {name}
        </AllJobs>
      )}
      <span className="more">
        {job.check?.domain && job.check.domain + ', '}
        {job.model && job.model + ', '}
        <Outcomes parts={outcomeParts(t, { [job.status]: 1 })} />
        {job.volume &&
          ', ' + t('actvVolumeScope', { place: job.volume.place, count: job.volume.keywords })}
        {checkParts(scope.page, job.check ?? job.volume).map((part) => ', ' + part)}
      </span>
    </>
  )
}

function BundleTitle({ t, jobs }: { t: OrganizationPage['t']; jobs: JobBundle }) {
  const { count, kind } = jobs
  // Three names at most, so the row stays short. The open list names them all.
  const names = kind ? [] : jobs.rows.map((job) => jobName(t, job.kind, job))
  const list =
    names.length > 3
      ? t('actvAndMore', { list: names.slice(0, 2).join(', '), count: names.length - 2 })
      : names.join(', ')
  return (
    <>
      <strong>
        {kind
          ? t(jobLook[kind][0], { count })
          : t(jobs.further ? 'actvOtherJobs' : 'actvJobs', { count })}
      </strong>
      <span className="more">
        {list && list + ' · '}
        <Outcomes parts={outcomeParts(t, jobs.states, kind ? undefined : 'brief')} />
      </span>
    </>
  )
}

function Website({
  scope: { page, sites },
  id,
  link = true,
}: {
  scope: ActivityScope
  id: string | null
  link?: boolean
}) {
  const { t, href, openSite } = page
  const site = id === null ? undefined : sites.get(id)
  return (
    <span className="activity-site">
      {site ? (
        <SiteMark domain={site.domain} />
      ) : (
        <span className="site-mark neutral" aria-hidden="true">
          <Icon name={id === null ? 'org' : 'globe'} />
        </span>
      )}
      {site && link ? (
        <Button
          variant="link"
          href={href('/uebersicht', { site: site.workspaceId })}
          onClick={() => openSite(site)}
        >
          {site.domain}
        </Button>
      ) : (
        <span>{site?.domain ?? t(id === null ? 'organization' : 'orgUnknownSite')}</span>
      )}
    </span>
  )
}

function By({ t, trigger }: { t: OrganizationPage['t']; trigger: Trigger }) {
  const name = triggerName(t, trigger)
  const icons = { agent: 'bot', connection: 'plug', schedule: 'clock' } as const
  return (
    <span className="activity-by">
      <span className="activity-face" aria-hidden="true">
        {trigger.by !== 'person' ? (
          <Icon name={icons[trigger.by]} />
        ) : trigger.name ? (
          trigger.name[0]?.toUpperCase()
        ) : (
          <Icon name="user" />
        )}
      </span>
      <span>{name}</span>
    </span>
  )
}

function BundleMeta({ scope, jobs }: { scope: ActivityScope; jobs: JobBundle }) {
  const { t } = scope.page
  const { sites, triggers, rows } = jobs
  const first = rows[0]!
  const marks = [...new Set(rows.flatMap((row) => row.workspaceId ?? []))].slice(0, 3)
  const single = sites === 0 || (sites === 1 && rows.every((row) => row.workspaceId !== null))
  return (
    <span className="activity-meta">
      {single ? (
        <Website scope={scope} id={first.workspaceId} link={false} />
      ) : (
        <span className="activity-site">
          <span className="activity-marks">
            {marks.map((id) => (
              <SiteMark key={id} domain={scope.sites.get(id)?.domain ?? '?'} />
            ))}
          </span>
          <span>{t('actvSites', { count: sites })}</span>
        </span>
      )}
      {triggers === 1 ? (
        <By t={t} trigger={first.trigger} />
      ) : (
        <span className="activity-by">
          <span className="activity-face" aria-hidden="true">
            <Icon name="team" />
          </span>
          <span>{t('actvPeople', { count: triggers })}</span>
        </span>
      )}
    </span>
  )
}

function Clock({ at, locale }: { at: number; locale: string }) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at)}
    </time>
  )
}
function clockRange(from: number, to: number, locale: string) {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
    .formatRange(from, to)
    .replace(/ Uhr$/, '')
}
const Mark = ({ name }: { name: SymbolName }) => (
  <span className="activity-symbol" aria-hidden="true">
    <Icon name={name} />
  </span>
)

function Single({
  scope,
  look,
  children,
  workspaceId,
  trigger,
  at,
}: {
  scope: ActivityScope
  look: SymbolName
  children: ReactNode
  workspaceId: string | null
  trigger: Trigger
  at: number
}) {
  return (
    <div className="activity-row">
      <Mark name={look} />
      <span className="activity-text">{children}</span>
      <span className="activity-meta">
        <Website scope={scope} id={workspaceId} />
        <By t={scope.page.t} trigger={trigger} />
      </span>
      <Clock at={at} locale={scope.page.locale} />
    </div>
  )
}

function Jobs({ scope, jobs }: { scope: ActivityScope; jobs: JobBundle }) {
  const { t, locale } = scope.page
  const [open, setOpen] = useState(false)
  const { rows, count, kind } = jobs
  const first = rows[0]!
  if (count === 1)
    return (
      <li className="jobs">
        <Single
          scope={scope}
          look={jobLook[first.kind][1]}
          workspaceId={first.workspaceId}
          trigger={first.trigger}
          at={first.at}
        >
          <JobTitle scope={scope} job={first} />
        </Single>
      </li>
    )
  const missing = count - rows.length
  const listed = OrderKind.safeParse(kind).data
  return (
    <li className={'jobs' + (open ? ' open' : '')}>
      <Button
        variant="ghost"
        className="activity-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Mark name={kind ? jobLook[kind][1] : 'jobs'} />
        <span className="activity-text">
          <BundleTitle t={t} jobs={jobs} />
        </span>
        <BundleMeta scope={scope} jobs={jobs} />
        <span className="activity-range">{clockRange(jobs.from, jobs.to, locale)}</span>
        <Icon name="expand" />
      </Button>
      {open && (
        <ul className="activity-single">
          {rows.map((job) => (
            <li key={job.id} className="activity-row">
              <span className="activity-text">
                <JobTitle scope={scope} job={job} />
              </span>
              <span className="activity-meta">
                <Website scope={scope} id={job.workspaceId} />
                <By t={t} trigger={job.trigger} />
              </span>
              <Clock at={job.at} locale={locale} />
            </li>
          ))}
          {missing > 0 && kind && (
            <li className="activity-missing">
              {t('actvMissingJobs', { count: missing })}
              {listed && (
                <AllJobs scope={scope} kind={listed}>
                  {t('allJobs')}
                </AllJobs>
              )}
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

function Item({ scope, item }: { scope: ActivityScope; item: DayItem }) {
  const { page } = scope
  const { t } = page
  if ('jobs' in item) return <Jobs scope={scope} jobs={item.jobs} />
  if ('task' in item) {
    const { task } = item
    const [name, look] = taskLook(task.event)
    return (
      <li className="tasks">
        <Single
          scope={scope}
          look={look}
          workspaceId={task.workspaceId}
          trigger={task.trigger}
          at={task.at}
        >
          <strong>{t(name)}</strong>
          <span className="more">
            <EntryLink
              scope={scope}
              workspaceId={task.workspaceId}
              path="/action"
              target={{ task: task.id }}
            >
              {subjectText(t, task.subject) ?? t('actvTaskOpen')}
            </EntryLink>
          </span>
        </Single>
      </li>
    )
  }
  const { change } = item
  const text = changeText(page, change)
  return (
    <li className="changes">
      <Single
        scope={scope}
        look={topicLook[topics[change.action]][1]}
        workspaceId={change.workspaceId}
        trigger={change.trigger}
        at={change.at}
      >
        <strong className={change.action === 'operatorIssue' ? 'outcome warn' : undefined}>
          {changeName(scope.page, change)}
        </strong>
        {text && <span className="more">{text}</span>}
      </Single>
    </li>
  )
}

export function ActivityTimeline({
  scope,
  days,
  today,
}: {
  scope: ActivityScope
  days: ActivityDay[]
  today: string
}) {
  const { t, locale } = scope.page
  return days.map((day) => {
    const near = nearDay(t, day.date, today)
    const missing = day.changeCount - day.changes.length + day.taskCount - day.tasks.length
    return (
      <section
        key={day.date}
        className="activity-day"
        aria-label={dayText(day.date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}
      >
        <h3>
          <span>{near ?? dayText(day.date, locale, { weekday: 'long' })}</span>
          <span className="sub">
            {dayText(day.date, locale, {
              ...(near ? { weekday: 'short' as const } : {}),
              day: 'numeric',
              month: 'long',
            })}
          </span>
        </h3>
        <div>
          <ol>
            {dayItems(day).map((item) => (
              <Item key={item.key} scope={scope} item={item} />
            ))}
          </ol>
          {missing > 0 && <p className="activity-missing">{t('actvMissing', { count: missing })}</p>}
        </div>
      </section>
    )
  })
}

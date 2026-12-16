import { previousAccount, searchSnapshot } from './source-measurement.ts'
import { useState } from 'react'
import { Badge, Button, DataTable, Icon, Notice, Panel, Values, type Column } from '@crawlfoundry/ui'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import { exampleGoogle } from './analytics-examples.ts'
import { formatDay } from './analytics-labels.ts'
import { finding, weeklyWork, workMilestones } from './action-data.ts'
import { displayDate, usePage } from './context.ts'
import { WorkState } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { Trends } from './monitor-report.tsx'
import { useSourceWindow } from './window-report.tsx'

function SearchImpact({ empty, tasks }: { empty: boolean; tasks: ActionPackage[] }) {
  const { client, site, t, openSite } = usePage()
  const query = useSiteQuery(['source', 'googleSearch'], (signal) =>
    client.source('googleSearch', signal),
  )
  const native = searchSnapshot(query.data, site.workspaceId)
  const window = useSourceWindow('googleSearch', native ? query.data?.source : undefined, false)
  return (
    <ResultPanel query={query}>
      {(state) => {
        if (state.workspaceId !== site.workspaceId) return <Notice title={t('notAvailable')} />
        const { source } = state
        if (!source && empty)
          return (
            <div className="stack">
              <div>
                <Badge tone="blue" icon="eye">
                  {t('msExampleSite')}
                </Badge>
              </div>
              <Trends data={exampleGoogle} sample />
            </div>
          )
        const report = window.report?.kind === 'search' ? window.report : undefined
        const milestones = report ? workMilestones(tasks, report.current.period) : null
        const events = milestones?.size
          ? {
              label: t('acMarkers'),
              byDay: new Map(
                Array.from(milestones, ([day, value]) => [
                  day,
                  [
                    value.applied > 0 ? t('acApplied') + ' · ' + String(value.applied) : null,
                    value.rechecked > 0 ? t('acChecked') + ' · ' + String(value.rechecked) : null,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ]),
              ),
            }
          : undefined
        return (
          <div className="stack">
            <div className="feature-row split">
              <h2>{t('googleSearch')}</h2>
              <Button
                variant="link"
                icon="right"
                onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}
              >
                {t('msMore')}
              </Button>
            </div>
            {window.controls}
            {report ? (
              <>
                <p className="sub">
                  {t('acNoCause')} {report.partial && t('msPartial')}
                </p>
                {source?.failure && <Notice tone="amber" title={t('scStale')} />}
                <Trends data={report} sample={false} events={events} />
                {events && <p className="sub">{t('acMarkerHint')}</p>}
              </>
            ) : (
              <p className="sub">
                {t(
                  source?.restored
                    ? 'scRestored'
                    : previousAccount(source)
                      ? 'gcAwaitingReport'
                      : source?.failure
                        ? 'scFailed'
                        : window.alternate
                          ? 'ctPeriodMissing'
                          : 'scWaiting',
                )}
              </p>
            )}
          </div>
        )
      }}
    </ResultPanel>
  )
}

function Weekly({ tasks }: { tasks: ActionPackage[] }) {
  const { locale, t } = usePage()
  const [now] = useState(Date.now)
  const week = weeklyWork(tasks, now)
  const rows = [
    ['acCreated', week.created],
    ['acApplied', week.applied],
    ['declined', week.declined],
    ['acChecked', week.rechecked],
    ['acVerified', week.fixed],
  ] as const
  return (
    <Panel title={t('acWeekly')} className="ac-week">
      <DataTable
        caption={t('acWeekly')}
        rows={[...rows]}
        identify={([label]) => label}
        empty={null}
        columns={[
          { id: 'activity', title: t('acActivity'), mobile: true, display: ([label]) => t(label) },
          ...week.dates.map((date, i): Column<(typeof rows)[number]> => ({
            id: date,
            title: formatDay(date, locale, false),
            numeric: true,
            mobile: true,
            display: ([, counts]) => counts[i],
          })),
        ]}
      />
      <p className="data-summary sub">{t('acWeekHint')}</p>
    </Panel>
  )
}

export function Impact({ tasks }: { tasks: ActionPackage[] }) {
  const { t, locale, site, openSite } = usePage()
  const complete = tasks.filter((task) => task.state !== 'expired' && task.after?.state === 'retained')
  const checked = complete.filter((task) => task.kind !== 'search')
  const search = complete.filter((task) => task.kind === 'search')
  const fixed = checked.filter((task) => task.state === 'fixed').length
  const remaining = checked.filter((task) => task.state === 'still_present').length
  return (
    <div className="stack">
      {site.modules?.includes('googleSearch') && (
        <SearchImpact tasks={tasks} empty={!tasks.length && !site.latest && !site.operations.length} />
      )}
      {search.length > 0 && (
        <Panel title={t('acSearch')}>
          <p className="feature-pad sub">{t('acSearchCheck')}</p>
          {search.map(
            (task) =>
              task.before.state === 'retained' && (
                <Button
                  key={task.packageId}
                  className="ac-evidence"
                  variant="row"
                  onClick={() => openSite(site, '/action', { task: task.packageId, action: 'wirkung' })}
                >
                  <span className="cell-label">
                    <strong>
                      {t(task.before.snapshot.criterion === 'clicks' ? 'msClicks' : 'msPosition')}
                    </strong>
                    <bdi className="url-path">{task.before.snapshot.url}</bdi>
                    {task.before.snapshot.query && <bdi>{task.before.snapshot.query}</bdi>}
                  </span>
                  <WorkState state={task.state} />
                  <Icon name="next" />
                </Button>
              ),
          )}
        </Panel>
      )}
      {checked.length ? (
        <>
          <Values
            items={[
              { label: t('acChecked'), icon: 'checked', value: checked.length },
              { label: t('acVerified'), icon: 'done', value: fixed, tone: 'teal' },
              { label: t('acRemaining'), icon: 'error', value: remaining, tone: 'red' },
              {
                label: t('acIncomplete'),
                icon: 'warning',
                value: checked.length - fixed - remaining,
                tone: 'amber',
              },
            ]}
          />
          <Panel title={t('acEvidence')}>
            <p className="feature-pad sub">{t('acImpactHint')}</p>
            {checked.map((task) => {
              const before = finding(task)
              return (
                <Button
                  key={task.packageId}
                  className="ac-evidence"
                  variant="row"
                  onClick={() => openSite(site, '/action', { task: task.packageId, action: 'wirkung' })}
                >
                  <span className="cell-label">
                    <strong>{before ? t(before.rule) : t('singlePackage')}</strong>
                    {before && <bdi className="url-path">{before.path}</bdi>}
                  </span>
                  {task.after?.state === 'retained' && (
                    <span className="sub">{displayDate(task.after.checkedAt, locale)}</span>
                  )}
                  <WorkState state={task.state} />
                  <Icon name="next" />
                </Button>
              )
            })}
          </Panel>
        </>
      ) : (
        !search.length && (
          <Panel>
            <Notice
              icon="audit"
              title={t('acNoCheck')}
              description={t(site.canStart ? 'acCheckHint' : 'readOnly')}
              action={<Button onClick={() => openSite(site, '/action')}>{t('acGoPlan')}</Button>}
            />
          </Panel>
        )
      )}
      {tasks.length > 0 && <Weekly tasks={tasks} />}
    </div>
  )
}

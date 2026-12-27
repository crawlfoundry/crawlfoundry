import { useState } from 'react'
import { OperationState, jobsPerPage, type Operation, type JobPage } from '@crawlfoundry/contracts/audit'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import type { AgentRun, AgentRunState, AgentsView, RunsView } from '@crawlfoundry/contracts/agents'
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  GhostTable,
  Icon,
  CardEmpty,
  Panel,
  Share,
  type SymbolName,
} from '@crawlfoundry/ui'
import { api, RequestError } from './api.ts'
import { jobCount, displayDate, statusTone, usePage } from './context.ts'
import { useReadFailure } from './action-failure.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { WorkState } from './evidence.tsx'
import { useAgentRuns, useAgents } from './action-api.ts'
import { AgentProblem } from './agent-problem.tsx'
import { stateTitle } from './agent-reasons.ts'
import { agentName, euro, initials, when } from './agents-labels.ts'
import { taskTitle } from './task-card.tsx'
import type { Label } from './messages.ts'

export function useOpenRun() {
  const { site, openSite, search } = usePage()
  return (run: Operation) =>
    openSite(site, '/lauf', {
      job: run.operationId,
      action: search.action,
      position: search.position,
      status: search.status,
      from: 'action',
    })
}

function CrawlRuns({ tasks }: { tasks: ActionPackage[] }) {
  const { t, site, search, openSite, data, locale } = usePage()
  const openRun = useOpenRun()
  const status = OperationState.safeParse(search.status).data
  const filter = (status?: OperationState, position?: string) =>
    openSite(site, '/action', { action: 'laeufe', status, position })
  const count = (state?: OperationState) => jobCount(site, (s) => !state || state === s)
  const paged =
    !!data.view && (!!site.counts || site.operations.length > jobsPerPage || !!search.position)
  const query = useSiteQuery(
    ['action-runs', data.view, status, search.position],
    async (signal) => {
      if (!data.view) throw new RequestError('not_found')
      const result = await api.jobs(
        data.identity.session,
        {
          view: data.view,
          workspaceId: site.workspaceId,
          history: true,
          status,
          cursor: search.position,
        },
        signal,
      )
      if (result.rows.some((r) => r.workspaceId !== site.workspaceId || (status && r.status !== status)))
        throw new RequestError('proxy')
      return result
    },
    paged,
  )
  function table({ rows, previous, next }: Pick<JobPage, 'rows' | 'previous' | 'next'>) {
    return (
      <>
        <DataTable
          caption={t('acRuns')}
          rows={rows}
          identify={(r) => r.operationId}
          columns={[
            {
              id: 'run',
              title: t('run'),
              mobile: true,
              display: (r) => (
                <Button className="site-link" variant="link" onClick={() => openRun(r)}>
                  <span className="cell-label">
                    <strong>{t(r.packageId ? 'after' : 'audit')}</strong>
                    <span className="sub">{displayDate(r.createdAt, locale)}</span>
                  </span>
                </Button>
              ),
            },
            {
              id: 'status',
              title: t('status'),
              mobile: true,
              display: (r) => <Badge tone={statusTone[r.status]}>{t(r.status)}</Badge>,
            },
            {
              id: 'package',
              title: t('singlePackage'),
              display: (r) => {
                const task = tasks.find((task) => task.packageId === r.packageId)
                return task ? (
                  <Button
                    variant="link"
                    onClick={() =>
                      openSite(site, '/action', {
                        action: 'laeufe',
                        task: task.packageId,
                        status,
                        position: search.position,
                      })
                    }
                  >
                    {task.kind !== 'search' &&
                    task.state !== 'expired' &&
                    task.after?.state === 'retained' &&
                    task.after.auditId === r.auditId ? (
                      <WorkState state={task.state} />
                    ) : (
                      t('acOpenPackage')
                    )}
                  </Button>
                ) : (
                  '–'
                )
              },
            },
            {
              id: 'open',
              title: t('results'),
              display: (r) => (
                <Button variant="link" onClick={() => openRun(r)}>
                  {t('openRun')}
                </Button>
              ),
            },
          ]}
          empty={
            <CardEmpty
              height={240}
              text={t(status ? 'acNoRun' : 'emptyJobs')}
              action={status ? <Button onClick={() => filter()}>{t('acShowRuns')}</Button> : undefined}
            />
          }
        />
        {(previous || next || search.position) && (
          <div className="toolbar">
            <Button variant="link" disabled={!search.position} onClick={() => filter(status)}>
              {t('firstPage')}
            </Button>
            <div className="actions">
              <Button
                icon="left"
                disabled={!previous}
                onClick={() => filter(status, previous ?? undefined)}
              >
                {t('back')}
              </Button>
              <Button disabled={!next} onClick={() => filter(status, next ?? undefined)}>
                {t('next')}
              </Button>
            </div>
          </div>
        )}
      </>
    )
  }
  return (
    <Panel className="ac-runs" title={t('acCrawlRuns')}>
      <div className="feature-pad feature-row" role="group" aria-label={t('acRunFilter')}>
        {[undefined, ...OperationState.options.filter((s) => count(s) > 0 || s === status)].map(
          (value) => (
            <Button
              key={value ?? 'all'}
              active={value === status}
              aria-pressed={value === status}
              onClick={() => filter(value)}
            >
              {t(value ?? 'acAll')} <span>{count(value)}</span>
            </Button>
          ),
        )}
      </div>
      {paged ? (
        <ResultPanel query={query}>{table}</ResultPanel>
      ) : (
        table({
          rows: site.operations.filter(
            (r) => r.workspaceId === site.workspaceId && (!status || r.status === status),
          ),
          previous: null,
          next: null,
        })
      )}
      {paged && query.isError && search.position && (
        <div className="feature-pad">
          <Button onClick={() => filter(status)}>{t('firstPage')}</Button>
        </div>
      )}
    </Panel>
  )
}

const runLook = {
  queued: ['clock', 'quiet', 'queued'],
  running: ['clock', 'info', 'running'],
  completed: ['check', 'good', 'acDone'],
  failed: ['warning', 'bad', 'failed'],
  timed_out: ['warning', 'bad', 'acTimedOut'],
  budget_exhausted: ['wallet', 'warn', 'acBudgetUsed'],
  cancelled: ['close', 'quiet', 'cancelled'],
  revoked: ['close', 'quiet', 'acRunRevoked'],
  claimed: ['clock', 'info', 'running'],
  released: ['refresh', 'warn', 'acRetried'],
  expired: ['clock', 'quiet', 'expired'],
} as const satisfies Record<AgentRunState, [SymbolName, string, Label]>

// Colours of the cost bar, one per agent in order of cost.
const palette = ['purple', 'blue', 'teal', 'orange', 'neutral', 'soft'] as const

function CostBar({ view, agents }: { view: RunsView; agents: AgentsView['agents'] }) {
  const { t, locale } = usePage()
  // Older servers name one sum only. Then nothing is known to be reserved.
  const reserved = (row: RunsView['week'][number]) => row.reservedCents ?? 0
  const charged = (row: RunsView['week'][number]) => row.chargedCents ?? row.cents
  const sum = (part: typeof charged) => view.week.reduce((total, row) => total + part(row), 0)
  const held = sum(reserved)
  const rows = [...view.week].sort((a, b) => b.cents - a.cents)
  const name = (id: string) => {
    const agent = agents.find((row) => row.agentId === id)
    return agent ? (agent.name ?? t(agentName[agent.type])) : t('agAgent')
  }
  return (
    <Panel
      className="ac-cost"
      title={t('acCostWeek')}
      tools={
        <span className="ac-cost-total">
          <strong>{euro(locale, sum(charged))}</strong>
          {held > 0 && <span className="sub"> + {t('acReserved', { price: euro(locale, held) })}</span>}
        </span>
      }
    >
      <div className="feature-pad stack compact">
        <div className="ac-cost-bar" aria-hidden="true">
          {rows.map((row, i) => (
            <Share
              key={row.agentId}
              size="grow"
              value={Math.max(row.cents, 1)}
              className={'ac-color-' + palette[Math.min(i, palette.length - 1)]}
            />
          ))}
        </div>
        <ul className="feature-plain ac-cost-legend">
          {rows.map((row, i) => (
            <li key={row.agentId}>
              <span className={'ac-key ac-color-' + palette[Math.min(i, palette.length - 1)]} />
              <span>{name(row.agentId)}</span>
              <strong>{euro(locale, charged(row))}</strong>
              <span className="sub">
                {reserved(row) > 0 && t('acReserved', { price: euro(locale, reserved(row)) }) + ' · '}
                {t('acRunCount', { count: row.runs })}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

// Accepted by the provider, but nobody knows whether it was charged. It is over, not running.
const unsettled = (run: AgentRun) =>
  run.reason === 'acceptance_unknown' || run.failure === 'acceptance_unknown'

function RunResult({ run }: { run: AgentRun }) {
  const { t } = usePage()
  const unknown = unsettled(run)
  const [icon, tone, text] = unknown
    ? (['warning', 'warn', 'acRunUnknown'] as const)
    : runLook[run.state]
  return (
    <span className="cell-label">
      <span className={'ac-state ' + tone}>
        <Icon name={icon} />
        {t(text)}
      </span>
      {unknown ? (
        <span className="sub">
          {t('awUnknownHint')}
          <code className="aw-run">{t('awRunId', { id: run.runId })}</code>
        </span>
      ) : (
        (run.reason ?? run.state === 'failed') && (
          <span className="sub">
            {run.reason ? stateTitle(t, run.reason) : t('awNoReason')}
            {!run.reason && <code className="aw-run">{t('awRunId', { id: run.runId })}</code>}
          </span>
        )
      )}
    </span>
  )
}

function AgentRuns({ tasks }: { tasks: AnyTask[] }) {
  const { t, locale, site, openSite } = usePage()
  const [parts, load] = useState(1)
  const query = useAgentRuns(parts)
  const agents = useAgents().data?.view?.agents ?? []
  const view = query.data?.view
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  // Beside the crawls with data the runs card stays a card: the quiet form.
  if (view && !view.runs.length)
    return (
      <Panel className="ac-agent-runs" title={t('acAgentRuns')}>
        <CardEmpty text={t('acNoAgentRuns')} note={t('acNoAgentRunsHint')} />
      </Panel>
    )
  if (!view)
    return (
      <EmptyState
        state={query.isPending ? 'running' : query.isError ? 'failed' : 'empty'}
        title={query.isError ? failure.title : t(query.isPending ? 'loading' : 'acNoAgentRuns')}
        note={query.isSuccess ? t('acNoAgentRunsHint') : undefined}
        {...(query.isError && {
          action: failure.action,
          fine: failure.fine,
          reference: failure.reference,
        })}
        backdrop={
          <GhostTable
            label={t('acAgentRuns')}
            columns={[t('acWhen'), t('agAgent'), t('acWhat'), t('acResult'), t('acCost')]}
            rows={6}
          />
        }
      />
    )
  const agent = (run: AgentRun) => agents.find((row) => row.agentId === run.agentId)
  const label = (run: AgentRun) => {
    const row = agent(run)
    return row ? (row.name ?? t(agentName[row.type])) : t('agAgent')
  }
  const total = view.runs.reduce((sum, run) => sum + (run.chargedCents ?? 0), 0)
  return (
    <>
      {view.costs && view.week.length > 0 && <CostBar view={view} agents={agents} />}
      <Panel className="ac-agent-runs">
        <DataTable
          caption={t('acAgentRuns')}
          rows={view.runs}
          identify={(run) => run.runId}
          empty={null}
          columns={[
            {
              id: 'when',
              title: t('acWhen'),
              mobile: true,
              display: (run) =>
                (run.state === 'running' || run.state === 'claimed') && !unsettled(run)
                  ? t('acNow')
                  : when(t, locale, run.startedAt ?? run.createdAt),
            },
            {
              id: 'agent',
              title: t('agAgent'),
              mobile: true,
              display: (run) => (
                <span className="ac-by">
                  <span className="ac-mark agent" aria-hidden="true">
                    {initials(label(run))}
                  </span>
                  <strong>{label(run)}</strong>
                </span>
              ),
            },
            {
              id: 'what',
              title: t('acWhat'),
              display: (run) => {
                const task = run.packageId
                  ? tasks.find((item) => item.packageId === run.packageId)
                  : undefined
                return task ? (
                  <Button
                    variant="link"
                    onClick={() => openSite(site, '/action', { task: task.packageId, action: 'laeufe' })}
                  >
                    {taskTitle(t, task).title}
                  </Button>
                ) : (
                  <span className="sub">{t(run.packageId ? 'acTask' : 'acPlanningRun')}</span>
                )
              },
            },
            {
              id: 'result',
              title: t('acResult'),
              mobile: true,
              display: (run) => <RunResult run={run} />,
            },
            ...(view.costs
              ? [
                  {
                    id: 'cost',
                    title: t('acCost'),
                    numeric: true,
                    display: (run: AgentRun) =>
                      run.chargedCents !== null ? (
                        euro(locale, run.chargedCents)
                      ) : run.maximumCents ? (
                        <span className="sub">
                          {t('acReserved', { price: euro(locale, run.maximumCents) })}
                        </span>
                      ) : (
                        '–'
                      ),
                  },
                ]
              : []),
          ]}
        />
        <div className="data-summary ac-runs-end sub">
          <span>
            {t('acRunsTotal', { count: view.runs.length })}
            {view.costs && ' · ' + euro(locale, total)}
          </span>
          {query.data?.more && !query.data.failed && (
            <Button variant="link" disabled={query.isFetching} onClick={() => load(parts + 1)}>
              {t('acOlderRuns')}
            </Button>
          )}
        </div>
        <AgentProblem
          error={query.data?.failed}
          retry={() => void query.refetch().catch(() => undefined)}
        />
      </Panel>
    </>
  )
}

export function Runs({ tasks, all }: { tasks: ActionPackage[]; all: AnyTask[] }) {
  return (
    <div className="stack">
      <AgentRuns tasks={all} />
      <CrawlRuns tasks={tasks} />
    </div>
  )
}

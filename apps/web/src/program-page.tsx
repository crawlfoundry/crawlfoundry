import './closure.css'
import './programs.css'
import './program-access.css'
import './program-page.css'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Connection, ConnectionActivity } from '@crawlfoundry/contracts/agent/connections'
import type { ConnectionPurchase } from '@crawlfoundry/contracts/agent/budgets'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon, Notice, PageHeader, Panel, State, ToolButton, type Crumb } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { useCrumb } from './page-path.ts'
import { BudgetPanel, kindText, liveBudget, PauseButton, PurchaseList } from './program-budget.tsx'
import { RightsDialog } from './program-change.tsx'
import { mayAsk } from './program-choice.ts'
import { useConnections, usePrograms, useTargets } from './program-api.ts'
import { CutDialog } from './program-cut.tsx'
import { programBehind } from './program-guide.ts'
import { isUnfinished, useConnectionTexts } from './program-list.tsx'
import { useBudget, usePurchases } from './program-money-api.ts'
import { isBound, reachText, treeOf, type Client, type Reach } from './program-reach.ts'
import { ReachDialog } from './program-reach-picker.tsx'
import { useReachChange } from './program-switch.ts'
import { euro } from './order-money-data.ts'

// One connected program: what it may do, what it did, and how to stop it.
export function ProgramPage({ organization, number }: { organization: Organization; number: number }) {
  const { t, go } = useSessionPage()
  const crumb = useCrumb()
  const list = useConnections(organization)
  const targets = useTargets(organization)
  const search = { org: organization.organizationId, s: 'agents' as const }
  const trail = [crumb(t('vaTitle'), '/org/einstellungen', search)]
  return (
    <div className="stack va-program">
      <ResultPanel query={targets} head={<PageHeader title={t('vaConnection')} trail={trail} />}>
        {(places) => (
          <ResultPanel query={list} head={<PageHeader title={t('vaConnection')} trail={trail} />}>
            {({ connections, customers, canChange }) => {
              const connection = connections.find((c) => c.number === number)
              return connection ? (
                <Loaded
                  key={connection.id}
                  organization={organization}
                  connection={connection}
                  tree={treeOf(
                    customers,
                    places.organizations.find((o) => o.organizationId === organization.organizationId),
                  )}
                  canChange={canChange}
                  trail={trail}
                  leave={() => go('/org/einstellungen', search)}
                />
              ) : (
                <>
                  <PageHeader title={t('vaConnection')} trail={trail} />
                  <Panel>
                    <State
                      icon="offline"
                      title={t('vaGone')}
                      description={t('vaGoneText')}
                      action={
                        <Button onClick={() => go('/org/einstellungen', search)}>
                          {t('vaBackToList')}
                        </Button>
                      }
                    />
                  </Panel>
                </>
              )
            }}
          </ResultPanel>
        )}
      </ResultPanel>
    </div>
  )
}

function Loaded({
  organization,
  connection,
  tree,
  canChange,
  trail,
  leave,
}: {
  organization: Organization
  connection: Connection
  tree: readonly Client[]
  canChange: boolean
  trail: Crumb[]
  leave: () => void
}) {
  const { t, locale, go, data } = useSessionPage()
  const [open, setOpen] = useState<'change' | 'reach' | 'cut' | 'last'>()
  const reaching = useReachChange(
    organization,
    tree,
    // Only websites of its own client stand here, so nothing asks for another address.
    (_, why) => why === 'end' && setOpen('last'),
  )
  const reach = reaching.reach(connection)
  const close = () => setOpen(undefined)
  const { used } = useConnectionTexts()
  const { id, label: program } = connection
  const budget = useBudget(organization, id)
  const purchases = usePurchases(organization, id)
  const live = budget.data && liveBudget(budget.data)
  const waiting = (purchases.data?.items ?? []).filter((p) => p.state === 'waiting_approval')
  const [first] = waiting
  const openApproval = ({ site, approval }: Pick<ConnectionPurchase, 'site' | 'approval'>) => {
    if (data.sites.some((s) => s.workspaceId === site.id))
      go('/freigaben', { site: site.id, entry: String(approval) })
  }
  // The message of the last change goes, or it would cover the buttons of the window on a phone.
  const show = (next: 'change' | 'cut') => {
    announce()
    setOpen(next)
  }
  const change = () => show('change')
  return (
    <>
      <PageHeader
        title={program}
        trail={trail}
        filters={
          <span className="sub">
            {t('vaLastUsed')}: {used(connection)}
          </span>
        }
        actions={
          <>
            {canChange && live && live.state !== 'resting' && (
              <PauseButton organization={organization} connection={id} budget={live} />
            )}
            {canChange && (
              <ToolButton
                icon="offline"
                className="closure-danger"
                label={t(connection.client ? 'vaCut' : 'vaRevoke')}
                onClick={() => show('cut')}
              />
            )}
          </>
        }
        main={
          canChange && (
            <Button icon="sliders" onClick={change}>
              {t('vaRightsBudget')}
            </Button>
          )
        }
      />
      {isUnfinished(connection) && (
        <Panel className="va-attention">
          <Notice
            icon="warning"
            tone="amber"
            title={t('vaUnfinished')}
            description={t('vaUnfinishedText')}
          />
        </Panel>
      )}
      {first && (
        <Panel className="va-attention">
          <Notice
            icon="clock"
            tone="amber"
            title={t('vaOneWaits', { count: waiting.length })}
            description={t('vaOneWaitsText', {
              kind: kindText(t, first.kind),
              domain: first.site.domain,
              amount: euro(first.maximumCents, locale),
            })}
            action={
              <Button variant="primary" onClick={() => openApproval(first)}>
                {t('vaCheckBuy')}
              </Button>
            }
          />
        </Panel>
      )}
      <div className="va-cols money">
        <Panel>
          <h2>{t('vaBudget')}</h2>
          <ResultPanel query={budget}>
            {(value) => (
              <BudgetPanel
                value={value}
                name={program}
                mayBuy={mayAsk(connection.rights)}
                change={change}
              />
            )}
          </ResultPanel>
        </Panel>
        <Panel>
          <h2>{t('vaConnection')}</h2>
          <Facts connection={connection} tree={tree} reach={reach} />
        </Panel>
      </div>
      <div className="va-cols">
        <Panel>
          <h2>{t('vaActivity')}</h2>
          <Activity organization={organization} connection={connection} />
        </Panel>
        <Panel>
          <h2>{t('vaBuys')}</h2>
          <ResultPanel query={purchases}>
            {({ items }) => <PurchaseList items={items} name={program} openApproval={openApproval} />}
          </ResultPanel>
        </Panel>
      </div>
      {(open === 'change' || open === 'reach') && (
        <RightsDialog
          organization={organization}
          connection={connection}
          tree={tree}
          reach={reach}
          openReach={() => setOpen('reach')}
          cut={() => setOpen('cut')}
          close={close}
        >
          {open === 'reach' && (
            <ReachDialog
              title={t('vaWhere', { program })}
              tree={tree}
              reach={reach}
              only={isBound(connection) ? tree.find((c) => c.id === connection.customerId) : undefined}
              shell={{ t, locale }}
              pending={reaching.pending}
              problem={reaching.problem}
              take={(next) => reaching.change(connection, next, () => setOpen('change'))}
              cut={() => setOpen('last')}
              close={() => setOpen('change')}
            />
          )}
        </RightsDialog>
      )}
      {(open === 'cut' || open === 'last') && (
        <CutDialog
          organization={organization}
          connection={connection}
          last={open === 'last'}
          close={close}
          leave={leave}
        />
      )}
    </>
  )
}

function Facts({
  connection,
  tree,
  reach,
}: {
  connection: Connection
  tree: readonly Client[]
  reach: Reach
}) {
  const { t, locale } = useSessionPage()
  const text = useConnectionTexts()
  const program = programBehind(connection)
  const day = (time: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(time)
  const since = day(connection.createdAt)
  const rows: [string, React.ReactNode][] = [
    [t('vaReach'), reachText(reach, tree, { t, locale }).map((line) => <span key={line}>{line}</span>)],
    [t('vaMayColumn'), text.may(connection)],
    [
      t('vaSince'),
      connection.createdBy ? t('vaSinceBy', { date: since, name: connection.createdBy }) : since,
    ],
  ]
  if (connection.expiresAt !== null) rows.push([t('vaEnds'), day(connection.expiresAt)])
  if (!program) rows.push([t('vaKind'), t('vaKindKey')])
  else if (program.place === 'foreign')
    rows.push([t('vaProgram'), t('vaKindForeign', { host: program.host })])
  return (
    <dl className="va-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const localDay = (time: number) => {
  const d = new Date(time)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
}
const shownDays = 3
function Activity({ organization, connection }: { organization: Organization; connection: Connection }) {
  const { api, key } = usePrograms(organization)
  const query = useQuery({
    queryKey: [...key, 'activity', connection.id],
    queryFn: ({ signal }) => api.activity(connection.id, signal),
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
  })
  return (
    <ResultPanel query={query}>{(value) => <Days value={value} connection={connection} />}</ResultPanel>
  )
}
function Days({ value, connection }: { value: ConnectionActivity; connection: Connection }) {
  const { t, locale } = useSessionPage()
  const [all, setAll] = useState(false)
  const days = [
    ...new Set([...value.changes.map(({ at }) => localDay(at)), ...value.reads.map(({ day }) => day)]),
  ]
    .sort()
    .reverse()
  if (!days.length) return <p className="sub">{t('vaActivityNone', { program: connection.label })}</p>
  const today = localDay(Date.now())
  const yesterday = localDay(Date.now() - 86400000)
  const title = (day: string) =>
    day === today
      ? t('vaToday')
      : day === yesterday
        ? t('vaYesterday')
        : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day))
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  const domain = (id: string | null) =>
    connection.sites.length > 1 ? connection.sites.find((s) => s.id === id)?.domain : undefined
  return (
    <div className="va-acts">
      {(all ? days : days.slice(0, shownDays)).map((day) => (
        <section key={day}>
          <h3>{title(day)}</h3>
          <ul>
            {value.changes
              .filter(({ at }) => localDay(at) === day)
              .map((call) => (
                <li key={call.requestId}>
                  <time dateTime={new Date(call.at).toISOString()}>{clock.format(call.at)}</time>
                  <span className="cell-label">
                    <span>{call.title?.[locale] ?? t(`vaArea_${call.area}`)}</span>
                    {domain(call.siteId) && <span className="sub">{domain(call.siteId)}</span>}
                    {call.outcome !== 'ok' && (
                      <span className="state-text red">
                        {t('vaFailed', { reason: t(errorLabel(new RequestError(call.outcome))) })}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            {value.reads
              .filter((read) => read.day === day)
              .map(({ count }) => (
                <li key="reads">
                  <Icon name="eye" />
                  <span>{t('vaReads', { count })}</span>
                </li>
              ))}
          </ul>
        </section>
      ))}
      {days.length > shownDays && (
        <Button onClick={() => setAll(!all)}>{t(all ? 'vaFewer' : 'vaOlder')}</Button>
      )}
    </div>
  )
}

import './closure.css'
import './programs.css'
import './program-page.css'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  Connection,
  ConnectionActivity,
  ConnectionTargets,
} from '@crawlfoundry/contracts/agent/connections'
import type { ConnectionPurchase } from '@crawlfoundry/contracts/agent/budgets'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Icon, Notice, PageHeader, Panel, State } from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { errorLabel, RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { BudgetPanel, kindText, liveBudget, PauseButton, PurchaseList } from './program-budget.tsx'
import { ChangeDialog } from './program-change.tsx'
import { mayAsk } from './program-choice.ts'
import { useConnections, useProgramCommand, usePrograms, useTargets } from './program-api.ts'
import { programBehind } from './program-guide.ts'
import { clientOf, isUnfinished, useConnectionTexts } from './program-list.tsx'
import { useBudget, usePurchases } from './program-money-api.ts'
import { euro } from './order-money-data.ts'

// One connected program: what it may do, what it did, and how to stop it.
export function ProgramPage({ organization, number }: { organization: Organization; number: number }) {
  const { t, go, href } = useSessionPage()
  const list = useConnections(organization)
  const targets = useTargets(organization)
  const search = { org: organization.organizationId, s: 'agents' as const }
  const back = (
    <>
      <Button
        variant="link"
        href={href('/org/einstellungen', search)}
        onClick={() => go('/org/einstellungen', search)}
      >
        {t('vaTitle')}
      </Button>
      <Icon name="next" />
    </>
  )
  return (
    <div className="stack">
      <ResultPanel query={targets} head={<PageHeader title={t('vaConnection')} lead={back} />}>
        {(places) => (
          <ResultPanel query={list} head={<PageHeader title={t('vaConnection')} lead={back} />}>
            {({ connections }) => {
              const connection = connections.find((c) => c.number === number)
              return connection ? (
                <Loaded
                  key={connection.id}
                  organization={organization}
                  connection={connection}
                  targets={places}
                  back={back}
                  leave={() => go('/org/einstellungen', search)}
                />
              ) : (
                <>
                  <PageHeader title={t('vaConnection')} lead={back} />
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
  targets,
  back,
  leave,
}: {
  organization: Organization
  connection: Connection
  targets: ConnectionTargets
  back: React.ReactNode
  leave: () => void
}) {
  const { t, locale, go, data } = useSessionPage()
  const [open, setOpen] = useState<'change' | 'cut'>()
  const client = clientOf(connection, targets)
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
  const change = () => setOpen('change')
  return (
    <>
      <PageHeader
        title={t('vaNameFor', { program, client })}
        lead={back}
        actions={
          <>
            {live && live.state !== 'resting' && (
              <PauseButton organization={organization} connection={id} budget={live} />
            )}
            <Button icon="sliders" disabled={budget.isPending} onClick={change}>
              {t('vaChange')}
            </Button>
            <Button icon="close" className="closure-danger" onClick={() => setOpen('cut')}>
              {t('vaCut')}
            </Button>
          </>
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
          <Facts connection={connection} client={client} buys={!!live} />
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
      {open === 'change' && (
        <ChangeDialog
          organization={organization}
          connection={connection}
          targets={targets}
          money={budget.data}
          close={() => setOpen(undefined)}
        />
      )}
      {open === 'cut' && (
        <Cut
          organization={organization}
          connection={connection}
          client={client}
          close={() => setOpen(undefined)}
          leave={leave}
        />
      )}
    </>
  )
}

function Facts({ connection, client, buys }: { connection: Connection; client: string; buys: boolean }) {
  const { t, locale } = useSessionPage()
  const text = useConnectionTexts()
  const program = programBehind(connection)
  const day = (time: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(time)
  const since = day(connection.createdAt)
  const rows: [string, React.ReactNode][] = [
    [t('vaClient'), client],
    [
      t('vaWebsites', { count: connection.sites.length }),
      connection.sites.map(({ id, domain }) => <span key={id}>{domain}</span>),
    ],
    [t('vaMayColumn'), text.level(connection, buys)],
    [t('vaLastUsed'), text.used(connection)],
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

function Cut({
  organization,
  connection,
  client,
  close,
  leave,
}: {
  organization: Organization
  connection: Connection
  client: string
  close: () => void
  leave: () => void
}) {
  const { t } = useSessionPage()
  const { api } = usePrograms(organization)
  const command = useProgramCommand('program-cut')
  const program = connection.label
  return (
    <Dialog title={t('vaCutTitle', { program })} close={close} closeLabel={t('close')} dismissible>
      <div className="va-dialog">
        <p>{t('vaCutText', { program, client })}</p>
        <ul className="va-may">
          {(['vaCutKeeps', 'vaCutRunning', 'vaCutWaiting'] as const).map((key) => (
            <li key={key}>
              <Icon name="check" />
              <span>{t(key, { program })}</span>
            </li>
          ))}
        </ul>
        {command.problem}
        <div className="va-foot">
          <Button disabled={command.pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            className="closure-danger"
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={command.pending}
            onClick={() =>
              command.run(
                () => api.end(connection.id),
                () => {
                  announce({ text: t('vaCutDone', { program }) })
                  leave()
                },
              )
            }
          >
            {t('vaCut')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

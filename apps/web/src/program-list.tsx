import './programs.css'
import { useEffect, useRef, useState } from 'react'
import type {
  Connection,
  ConnectionSpending,
  ConnectionTargets,
} from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, DataTable, Icon, Loading, Panel } from '@crawlfoundry/ui'
import { when } from './agents-labels.ts'
import { useSessionPage } from './context.ts'
import { limitText } from './connect-parts.tsx'
import { ResultPanel } from './feature-state.tsx'
import { euro } from './order-money-data.ts'
import { Bar } from './program-budget.tsx'
import { changeCount, choiceOf, mayAsk } from './program-choice.ts'
import { ConnectGuide, ConnectTiles } from './program-connect.tsx'
import { customerName, guideAt, programBehind } from './program-guide.ts'
import { ProgramMark, type MarkId } from './program-marks.tsx'
import { useConnections, useTargets } from './program-api.ts'
import { usePayer } from './program-money-api.ts'

// The client of a connection. A website that moved away leaves the first domain as its name.
export function clientOf(connection: Connection, targets: ConnectionTargets | undefined) {
  const client = targets?.organizations
    .flatMap(({ customers }) => customers)
    .find(({ customerId }) => customerId === connection.customerId)
  return client ? customerName(client) : (connection.sites[0]?.domain ?? '')
}
// A connection without a client is a key for own code.
export const markOf = (connection: Connection): MarkId =>
  connection.client ? (programBehind(connection)?.id ?? null) : 'own'
export const isUnfinished = ({ client }: Connection) => client?.ready === false
export function useConnectionTexts() {
  const { t, locale } = useSessionPage()
  return {
    // buys: it has a budget and needs no person for every purchase.
    level: ({ rights, sites }: Connection, buys: boolean) => {
      const choice = choiceOf(
        rights,
        sites.map(({ id }) => id),
      )
      const level = t(`vaLevel_${buys ? 'buy' : choice.level}`)
      return changeCount(choice) ? `${level}, ${t('vaCustom').toLocaleLowerCase(locale)}` : level
    },
    used: ({ lastUsed }: Connection) =>
      lastUsed === null ? t('vaNever_used') : when(t, locale, lastUsed),
  }
}

// The connections and the tiles, or in their place the guide of one program.
export function ProgramSettings({ organization }: { organization: Organization }) {
  const { t, search, site } = useSessionPage()
  const guide = guideAt(search.guide)
  const [chosen, choose] = useState<string>()
  const targets = useTargets(organization)
  const payer = usePayer(organization)
  // The list asks more often while somebody connects.
  const list = useConnections(organization, !!guide)
  // Back from a guide the keyboard stands on its tile again.
  const left = useRef<string>(undefined)
  const shown = !!targets.data && !!list.data
  useEffect(() => {
    if (!shown) return
    if (left.current && !search.guide) document.getElementById('guide-' + left.current)?.focus()
    left.current = search.guide
  }, [search.guide, shown])
  // One failed answer must not close an open guide. A new key is shown only there.
  const steady = <Q extends { isError: boolean; data?: unknown }>(query: Q) =>
    guide && query.data ? { ...query, isError: false } : query
  if (payer.isPending) return <Loading label={t('loading')} />
  return (
    <ResultPanel query={steady(targets)}>
      {(places) => (
        <ResultPanel query={steady(list)}>
          {({ connections, spending }) => {
            const customers =
              places.organizations.find((o) => o.organizationId === organization.organizationId)
                ?.customers ?? []
            const customer =
              customers.find((c) => c.customerId === chosen) ??
              customers.find((c) => c.sites.some((s) => s.id === site?.workspaceId)) ??
              customers[0]
            const client = { targets: places, customers, choose }
            if (guide && customer)
              return (
                <ConnectGuide
                  {...client}
                  organization={organization}
                  customer={customer}
                  connections={connections}
                  payer={payer.data}
                  id={guide}
                />
              )
            return (
              <>
                {connections.length > 0 && (
                  <ConnectionTable
                    organization={organization}
                    connections={connections}
                    spending={spending}
                    targets={places}
                  />
                )}
                <ConnectTiles
                  {...client}
                  organization={organization}
                  customer={customer}
                  begin={!connections.length}
                />
              </>
            )
          }}
        </ResultPanel>
      )}
    </ResultPanel>
  )
}

function ConnectionTable({
  organization,
  connections,
  spending,
  targets,
}: {
  organization: Organization
  connections: Connection[]
  spending: ConnectionSpending[]
  targets: ConnectionTargets
}) {
  const { t, locale, go, href } = useSessionPage()
  const text = useConnectionTexts()
  const money = new Map(spending.map((entry) => [entry.connectionId, entry]))
  const level = (c: Connection) => text.level(c, !!money.get(c.id)?.budget)
  const waits = (c: Connection) => {
    const count = money.get(c.id)?.waiting
    return count ? <span className="state-text amber">{t('vaWaits', { count })}</span> : null
  }
  const spent = (c: Connection) => {
    const budget = money.get(c.id)?.budget
    if (!budget) return <span className="sub">{t(mayAsk(c.rights) ? 'vaNoBudget' : 'vaOffBudget')}</span>
    if (budget.state !== 'active')
      return (
        <span className="state-text amber">
          {t(budget.state === 'paused' ? 'vaPaused' : 'vaResting')}
        </span>
      )
    return (
      <span>
        <strong>{euro(budget.usedCents, locale)}</strong>{' '}
        {t('vaOf', { most: limitText(budget.perPeriodCents, locale) })}
      </span>
    )
  }
  // The tiles stand below the list, however long it is.
  const connect = () => {
    const tiles = document.getElementById('connect-tiles')
    tiles?.scrollIntoView({ block: 'start' })
    tiles?.querySelector('a')?.focus({ preventScroll: true })
  }
  const search = (c: Connection) => ({
    org: organization.organizationId,
    s: 'agents' as const,
    agent: c.number,
  })
  const domains = ({ sites }: Connection) =>
    sites.length > 1
      ? t('vaSiteMore', { domain: sites[0]?.domain ?? '', count: sites.length - 1 })
      : (sites[0]?.domain ?? '')
  return (
    <Panel className="va-table">
      <header className="site-setting-head">
        <div>
          <h2>{t('vaTitle')}</h2>
          <p>{t('vaListText')}</p>
        </div>
        <Button variant="primary" icon="plus" onClick={connect}>
          {t('vaConnect')}
        </Button>
      </header>
      <DataTable
        caption={t('vaTitle')}
        rows={[...connections].sort(
          (a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || b.number - a.number,
        )}
        identify={(c) => c.id}
        empty={null}
        columns={[
          {
            id: 'program',
            title: t('vaProgram'),
            mobile: true,
            sort: (c) => c.label,
            display: (c) => (
              <Button
                variant="link"
                className="va-app"
                href={href('/org/einstellungen', search(c))}
                onClick={() => go('/org/einstellungen', search(c))}
              >
                <ProgramMark id={markOf(c)} />
                <span className="cell-label">
                  <strong>{c.label}</strong>
                  {isUnfinished(c) && <span className="state-text amber">{t('vaUnfinished')}</span>}
                  {waits(c)}
                  <span className="va-narrow sub">{clientOf(c, targets)}</span>
                  {domains(c) !== clientOf(c, targets) && (
                    <span className="va-narrow sub">{domains(c)}</span>
                  )}
                  <span className="va-narrow sub">
                    {level(c)}, {t('vaLastUsedShort', { time: text.used(c) })}
                  </span>
                  <span className="va-narrow sub">{spent(c)}</span>
                </span>
                <Icon name="next" />
              </Button>
            ),
          },
          {
            id: 'client',
            title: t('vaClientSites'),
            sort: (c) => clientOf(c, targets),
            display: (c) => (
              <span className="cell-label">
                <strong>{clientOf(c, targets)}</strong>
                {domains(c) !== clientOf(c, targets) && <span className="sub">{domains(c)}</span>}
              </span>
            ),
          },
          { id: 'level', title: t('vaMayColumn'), sort: level, display: level },
          {
            id: 'used',
            title: t('vaLastUsed'),
            sort: (c) => c.lastUsed ?? 0,
            display: text.used,
          },
          {
            id: 'money',
            title: t('vaMoneyColumn'),
            sort: (c) => money.get(c.id)?.budget?.usedCents ?? -1,
            display: (c) => {
              const budget = money.get(c.id)?.budget
              return (
                <span className="va-spent">
                  {spent(c)}
                  {budget && (
                    <Bar
                      used={budget.usedCents}
                      most={budget.perPeriodCents}
                      off={budget.state !== 'active'}
                    />
                  )}
                </span>
              )
            },
          },
        ]}
      />
    </Panel>
  )
}

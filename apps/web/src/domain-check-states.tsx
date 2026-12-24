// What a tool shows without a result: the shape behind its empty states, the reasons why
// nobody can check and the earlier checks.
import { useState, type ReactNode } from 'react'
import { aiEngines } from '@crawlfoundry/contracts/ai-tools'
import type { CheckKind, CheckTerms } from '@crawlfoundry/contracts/domain-checks'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  GhostRing,
  GhostTable,
  Pager,
  Panel,
  Table,
} from '@crawlfoundry/ui'
import { AccessRequestDialog } from './access-request-dialog.tsx'
import { useAccessRequest } from './access-request.ts'
import { SourceDialog } from './admin-connect.tsx'
import { leadOf, scopeOf, valueOf } from './checks-data.ts'
import { type useCheckList } from './checks-query.ts'
import { useConnect } from './connect-api.ts'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { useEngineName } from './tools-parts.tsx'
import { leads, type Area } from './domain-check-form.tsx'

export function useBackdrop(kind: CheckKind): ReactNode {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  switch (kind) {
    case 'links':
      return (
        <>
          <GhostKpis
            labels={[
              t('ckGhostStrength'),
              t('ckGhostDomains'),
              t('ckGhostLinks'),
              t('ckGhostSuspicious'),
            ]}
          />
          <GhostGrid columns="2fr 1fr">
            <GhostChart label={t('ckGhostGrowth')} />
            <GhostList label={t('ckGhostAnchors')} />
          </GhostGrid>
          <GhostTable
            label={t('ckGhostDomains')}
            columns={[t('blDomain'), t('ckValueLinks'), t('ckGhostLinks'), t('ckGhostAnchor')]}
          />
        </>
      )
    case 'mentions':
      return (
        <>
          <GhostGrid columns="1fr 1fr">
            <GhostList label={t('ckGhostQuestions')} />
            <GhostList label={t('ckGhostCited')} />
          </GhostGrid>
          <GhostTable
            label={t('ckGhostAnswers')}
            columns={[t('ckQuestion'), t('ckGhostVolume'), t('ckValueMentions')]}
          />
        </>
      )
    case 'brand':
      return (
        <>
          <GhostGrid columns="1fr 2fr">
            <GhostRing label={t('ckGhostImage')} />
            <GhostTable
              label={t('ckGhostAnswers')}
              columns={[t('ckQuestion'), ...aiEngines.slice(0, 3).map((engine) => engineName(engine))]}
            />
          </GhostGrid>
          <GhostGrid columns="1fr 1fr">
            <GhostList label={t('ckGhostPraise')} />
            <GhostList label={t('ckGhostWrong')} />
          </GhostGrid>
        </>
      )
    case 'prompt':
      return (
        <>
          <GhostGrid columns="2fr 1fr">
            <GhostTable
              label={t('ckGhostAnswers')}
              columns={aiEngines.slice(0, 3).map((engine) => engineName(engine))}
            />
            <GhostList label={t('ckGhostBrands')} />
          </GhostGrid>
          <GhostList label={t('ckGhostSources')} />
        </>
      )
  }
}

function useText() {
  const { t } = useSessionPage()
  return (value: ReturnType<typeof valueOf>) => (typeof value === 'string' ? value : t(...value))
}

export function Earlier({
  kind,
  list,
  area,
  page,
  turn,
}: {
  kind: CheckKind
  list: NonNullable<ReturnType<typeof useCheckList>['data']>
  area: Area
  page: number
  turn: (page: number) => void
}) {
  const { t, locale, href } = useSessionPage()
  const said = useText()
  const texts = leads[kind]
  return (
    <Panel title={t('ckEarlier')}>
      <div className="dc-table">
        <Table caption={t('ckEarlier')}>
          <thead>
            <tr>
              <th>{t(texts.label)}</th>
              <th className="dc-hide">{t(kind === 'mentions' ? 'ckTopic' : 'ckScope')}</th>
              <th className="num">{t(texts.value)}</th>
              <th className="num dc-hide">{t('ckCost')}</th>
              <th className="num">{t('ckDate')}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((entry) => (
              <tr key={entry.number}>
                <td>
                  <Button
                    variant="link"
                    href={href(area.route, area.query(entry.number))}
                    onClick={() => area.open(entry.number)}
                  >
                    {leadOf(entry)}
                  </Button>
                </td>
                <td className="dc-hide">{said(scopeOf(entry, locale))}</td>
                <td className="num">
                  <strong>{said(valueOf(entry))}</strong>
                </td>
                <td className="num dc-hide">{entry.cost ? euro(entry.cost.spentCents, locale) : '–'}</td>
                <td className="num">
                  {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(entry.createdAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {list.total > 25 && (
        <Pager
          page={page}
          pageSize={25}
          sizes={[25]}
          total={list.total}
          change={(next) => turn(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </Panel>
  )
}

function AskAccess({ team }: { team: Organization }) {
  const { t } = useSessionPage()
  const request = useAccessRequest({ organizationId: team.organizationId }, 'edit')
  const [open, setOpen] = useState(false)
  const name = request.contact?.name
  return (
    <>
      <p className="es-note">{name ? t('esAskName', { name }) : t('esAskAdmin')}</p>
      {name && request.status !== 'unavailable' && (
        <Button icon="bell" disabled={request.status === 'loading'} onClick={() => setOpen(true)}>
          {t(request.status === 'pending' ? 'rqAsked' : 'rqAsk', { name })}
        </Button>
      )}
      {open && <AccessRequestDialog request={request} minimum="edit" close={() => setOpen(false)} />}
    </>
  )
}

// An own account replaces the balance, so the operator changes the source here.
// The form for a new account would be refused while the connection supplies the data.
function SwitchSource({ done }: { done: () => void }) {
  const { t } = useSessionPage()
  const connect = useConnect()
  const [open, setOpen] = useState(false)
  if (connect.query.isError) return <LoadProblem query={connect.query} />
  return (
    <>
      <Button icon="plug" disabled={!connect.view} onClick={() => setOpen(true)}>
        {t('cnSource')}
      </Button>
      {open && (
        <SourceDialog
          connect={connect}
          area="data"
          close={() => {
            setOpen(false)
            done()
          }}
        />
      )}
    </>
  )
}

// Why nobody can check here: no right, no supplier account or a closed channel.
export function Blocked({
  kind,
  terms,
  team,
  done,
}: {
  kind: CheckKind
  terms: CheckTerms
  team: Organization
  done: () => void
}) {
  const { t, data, linked, formerConnect } = useSessionPage()
  const backdrop = useBackdrop(kind)
  const [open, setOpen] = useState(false)
  if (!terms.mayBuy)
    return (
      <EmptyState
        tool
        state="locked"
        backdrop={backdrop}
        title={t('ckLocked')}
        ask={<AskAccess team={team} />}
      />
    )
  const offline = terms.blocked === 'offline'
  if (offline && (linked || formerConnect)) {
    // A former pairing has no second source to change to.
    const canSwitch = linked && data.directory?.operator
    return (
      <EmptyState
        tool
        state="connect"
        backdrop={backdrop}
        title={t('ckOffline')}
        note={t(canSwitch ? 'ckConnectOwn' : 'ckConnectNote')}
        action={canSwitch ? <SwitchSource done={done} /> : undefined}
      />
    )
  }
  return (
    <EmptyState
      tool
      state="connect"
      backdrop={backdrop}
      title={t('ckOffline')}
      note={t(offline ? 'ckOfflineNote' : 'ckClosedNote')}
      action={
        offline && data.directory?.operator ? (
          <>
            <Button variant="primary" icon="plug" onClick={() => setOpen(true)}>
              {t('ckSetUp')}
            </Button>
            {open && (
              <ProviderSetUp
                kind="dataforseo"
                close={() => {
                  setOpen(false)
                  done()
                }}
              />
            )}
          </>
        ) : undefined
      }
    />
  )
}

import './data-sources.css'
import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import {
  DataSources,
  secondSupplies,
  supplierNames,
  type ChooseDataSource,
  type DataSupplier,
  type SuppliedData,
} from '@crawlfoundry/contracts/data-suppliers'
import type { DataSourcesApi } from '@crawlfoundry/server/data-sources'
import { Button, DataTable, Icon, Panel } from '@crawlfoundry/ui'
import { api, errorLabel, read } from './api.ts'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { useSessionPage } from './context.ts'

const client = hc<DataSourcesApi>('/').api.v1
const order = [
  'keywordMetrics',
  'keywordDiscovery',
  'marketLinks',
  'domainSnapshot',
] as const satisfies SuppliedData[]
const fixed = ['dsAnswers', 'dsResults'] as const
type Line = SuppliedData | (typeof fixed)[number]
const isFixed = (line: Line): line is (typeof fixed)[number] =>
  line === 'dsAnswers' || line === 'dsResults'

// Who delivers first: for the installation, or for one website when it is given.
export function useDataSources(site?: string, enabled = true) {
  const { data, generation } = useSessionPage()
  const headers = { 'X-Crawl-Session': data.identity.session }
  const queryKey = ['data-sources', data.identity.session, generation, site ?? 'all']
  const queries = useQueryClient()
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      read(
        site
          ? client.workspaces[':workspaceId']['data-sources'].$get(
              { param: { workspaceId: site } },
              { init: { signal }, headers },
            )
          : client.operator['data-sources'].$get({}, { init: { signal }, headers }),
        DataSources,
      ),
    enabled,
    staleTime: 60000,
    retry: false,
  })
  return {
    sources: query.data,
    choose: async (json: ChooseDataSource) => {
      const next = await read(
        site
          ? client.workspaces[':workspaceId']['data-sources'].$post(
              { param: { workspaceId: site }, json },
              { headers },
            )
          : client.operator['data-sources'].$post({ json }, { headers }),
        DataSources,
      )
      queries.setQueryData(queryKey, next)
      // Every website that follows the installation, and every value already on the screen.
      // The choice counts already, so the next one need not wait for them.
      queries
        .invalidateQueries({
          predicate: ({ queryKey: [name, , , place] }) =>
            name === 'feature' || (name === 'data-sources' && place !== (site ?? 'all')),
          refetchType: 'active',
        })
        .catch(() => undefined)
    },
  }
}

type Told = { text: string; undo?: () => void }
function Said({ text, undo, close }: Told & { close: () => void }) {
  const { t } = useSessionPage()
  useEffect(() => {
    const timer = setTimeout(close, 12000)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <div className="kd-toasts" role="status">
      <div className="kd-toast">
        <Icon name={undo ? 'done' : 'error'} />
        <span>{text}</span>
        {undo && (
          <Button variant="link" onClick={undo}>
            {t('kwUndo')}
          </Button>
        )}
        <Button variant="ghost" icon="close" aria-label={t('close')} onClick={close} />
      </div>
    </div>
  )
}

// Both suppliers side by side. The caller shows it only while both are connected.
export function SourceTable({
  sources,
  choose,
  domain,
  head,
}: {
  sources: DataSources
  choose: (choice: ChooseDataSource) => Promise<void>
  domain?: string
  // What stands beside a supplier's name, such as its settings and its state.
  head?: (supplier: DataSupplier) => { tool: ReactNode; state: ReactNode }
}) {
  const { t } = useSessionPage()
  const [told, tell] = useState<Told>()
  const [busy, setBusy] = useState(false)
  const nameOf = (line: Line) => t(isFixed(line) ? line : `ds_${line}`)
  const leads = (kind: SuppliedData) => sources.kinds.find((entry) => entry.kind === kind)!
  const send = (choice: ChooseDataSource, done: () => Told) => {
    if (busy) return
    setBusy(true)
    choose(choice)
      .then(() => tell(done()))
      .catch((error: unknown) => tell({ text: t(errorLabel(error)) }))
      .finally(() => setBusy(false))
  }
  const say = (kind: SuppliedData, supplier: DataSupplier) => {
    const values = { kind: nameOf(kind), supplier: supplierNames[supplier] }
    const text = domain ? t('dsDoneSite', { ...values, domain }) : t('dsDone', values)
    return kind === 'marketLinks' || kind === 'domainSnapshot' ? text + ' ' + t('dsRestart') : text
  }
  const swap = (kind: SuppliedData) => {
    const { leading, own } = leads(kind)
    const supplier = leading === 'dataforseo' ? 'seranking' : 'dataforseo'
    send({ kind, supplier }, () => ({
      text: say(kind, supplier),
      // Back to what was there before, on a website also to the choice of the installation.
      undo: () =>
        send({ kind, supplier: domain ? own : leading }, () => ({
          text: say(kind, leading),
          undo: () => swap(kind),
        })),
    }))
  }
  const swaps = (line: Line): line is SuppliedData =>
    !isFixed(line) && (sources.metricsOnly ? line === 'keywordMetrics' : secondSupplies.includes(line))
  const role = (line: Line, supplier: DataSupplier) => {
    if (!swaps(line))
      return supplier === 'dataforseo' ? (
        <span className="ds-fixed">{t('dsEvery')}</span>
      ) : (
        <span className="ds-fixed quiet">{t(line === 'dsResults' ? 'dsNever' : 'dsLater')}</span>
      )
    const first = leads(line).leading === supplier
    return (
      <Button
        variant="ghost"
        className="ds-role"
        aria-pressed={first}
        onClick={() => {
          if (!first) swap(line)
        }}
      >
        {t(first ? 'dsFirst' : `dsRole_${line}`)}
      </Button>
    )
  }
  const column = (supplier: DataSupplier) => {
    const beside = head?.(supplier)
    return {
      title: supplierNames[supplier],
      mobile: true,
      header: (
        <span className="ds-head">
          <span className="ds-name">
            {supplierNames[supplier]}
            {beside?.tool}
          </span>
          {beside && <span className="ds-state">{beside.state}</span>}
        </span>
      ),
      display: (line: Line) => role(line, supplier),
    }
  }
  return (
    <div className="ds-table">
      <DataTable<Line>
        caption={t('adData')}
        rows={[...order, ...fixed]}
        identify={(line) => line}
        empty={null}
        columns={[
          {
            id: 'kind',
            title: t('dsKind'),
            mobile: true,
            display: (line) => (
              <span className="cell-label">
                <strong>{nameOf(line)}</strong>
                <span className="sub">
                  {t(
                    line === 'dsAnswers'
                      ? 'dsSubAnswers'
                      : line === 'dsResults'
                        ? 'dsSubResults'
                        : `dsSub_${line}`,
                  )}
                </span>
              </span>
            ),
          },
          { id: 'first', ...column('dataforseo') },
          {
            id: 'swap',
            title: t('dsSwap'),
            header: <span className="sr">{t('dsSwap')}</span>,
            mobile: true,
            display: (line) =>
              swaps(line) && (
                <Button
                  icon="compare"
                  className="ds-swap"
                  aria-label={t('dsSwapTo', {
                    kind: nameOf(line),
                    supplier:
                      supplierNames[leads(line).leading === 'dataforseo' ? 'seranking' : 'dataforseo'],
                  })}
                  onClick={() => swap(line)}
                />
              ),
          },
          { id: 'second', ...column('seranking') },
        ]}
      />
      {told && <Said {...told} close={() => tell(undefined)} />}
    </div>
  )
}

// The same table for one website. On an own server the administrator decides for all of them.
export function WebsiteSources({ site }: { site: Pick<WorkspaceOverview, 'workspaceId' | 'domain'> }) {
  const { t } = useSessionPage()
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    staleTime: Infinity,
  })
  const { sources, choose } = useDataSources(site.workspaceId, !!capabilities.data)
  if (!sources?.second || (!capabilities.data?.hosted && !sources.metricsOnly)) return null
  return (
    <Panel title={t('adData')}>
      <SourceTable sources={sources} choose={choose} domain={site.domain} />
    </Panel>
  )
}

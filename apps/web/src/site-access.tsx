import './closure.css'
import './programs.css'
import './program-access.css'
import './site-access.css'
import { useState, type ReactNode } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { MeasurementFeature, type Reader } from '@crawlfoundry/contracts/settings'
import { Button, Dialog, EmptyState, Loading } from '@crawlfoundry/ui'
import { when } from './agents-labels.ts'
import { announce } from './closure-api.ts'
import { useConnectionOverview } from './connection-overview.ts'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useDeadlines } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { useProgramCommand } from './program-command.tsx'
import { isBlocked, type AppId } from './program-guide.ts'
import {
  ProgramGhosts,
  ProgramRow,
  ProgramWindows,
  useProgramData,
  type ProgramData,
  type ProgramWindow,
} from './program-list.tsx'
import { ProgramMark } from './program-marks.tsx'
import { look, nowhere, openSites, treeOf } from './program-reach.ts'
import { useReachChange } from './program-switch.ts'
import { SettingsSection } from './site-settings-form.tsx'

function Frame({ tools, children }: { tools?: ReactNode; children: ReactNode }) {
  const { t, site } = usePage()
  return (
    <SettingsSection
      title={t('vaSiteAccess', { domain: site.domain })}
      subtitle={t('vaSiteAccessText')}
      tools={tools}
    >
      <div className="sa">{children}</div>
    </SettingsSection>
  )
}

function Table({ children }: { children: ReactNode }) {
  const { t } = usePage()
  return (
    <div className="sa-table">
      <div className="sa-heads" aria-hidden="true">
        <span>{t('vaNameColumn')}</span>
        <span>{t('vaMayColumn')}</span>
        <span>{t('vaLastUsed')}</span>
        <span>{t('access')}</span>
      </div>
      {children}
    </div>
  )
}

// A key from before the programs had connections. It reads this one website until somebody
// revokes it.
type Former = Reader & { name: string; signedIn: boolean }
const useFormer = () => {
  const { client } = usePage()
  return useSiteQuery(['readers'], async (signal) => {
    const [{ readers }, { connections }] = await Promise.all([
      client.readers(signal),
      client.oauthConnections(signal),
    ])
    return readers.map((reader): Former => {
      const signIn = connections.find(({ grantId }) => grantId === reader.id)
      return {
        ...reader,
        name: signIn?.clientName ?? reader.client,
        signedIn: !!signIn,
      }
    })
  })
}

// Who gets to this website: the programs and keys of the organization, each with its switch
// for this place, and below them the keys from before.
export function SiteAccess({ org }: { org: Organization }) {
  const [open, setOpen] = useState<ProgramWindow>()
  const { data, state } = useProgramData(org, open)
  const former = useFormer()
  const { t } = usePage()
  if (!data) return <Frame>{state}</Frame>
  // A window that stands open stays, whatever loads again behind it.
  if (former.isPending && !open)
    return (
      <Frame>
        <Loading label={t('loading')} />
      </Frame>
    )
  return <AccessList org={org} {...data} former={former} open={open} setOpen={setOpen} />
}

function AccessList({
  org,
  places,
  list,
  payer,
  former,
  open,
  setOpen,
}: ProgramData & {
  org: Organization
  former: ReturnType<typeof useFormer>
  open: ProgramWindow | undefined
  setOpen: (open: ProgramWindow | undefined) => void
}) {
  const { t, site, go } = usePage()
  const { address } = places
  const { connections, spending, canChange } = list
  const target = places.organizations.find((o) => o.organizationId === org.organizationId)
  const tree = treeOf(list.customers, target)
  const node = { site: site.workspaceId }
  const reaching = useReachChange(org, tree, (connection, why) =>
    setOpen({ kind: why === 'end' ? 'last' : 'again', id: connection.id }),
  )
  // Whoever works here stands first. The order stays while the page is open, so no row jumps
  // away from the switch that was just used.
  const [here] = useState(
    () => new Map(connections.map((c) => [c.id, look(reaching.reach(c), node, tree).on === true])),
  )
  const away = (id: string) => Number(here.get(id) === false)
  const rows = [...connections].sort(
    (a, b) => away(a.id) - away(b.id) || a.label.localeCompare(b.label) || a.number - b.number,
  )
  const readers = former.data ?? []
  const now = useDeadlines(readers.flatMap(({ expires }) => (expires === null ? [] : [expires])))
  const active = readers.filter(({ expires }) => expires === null || expires > now)
  const [ending, end] = useState<Former>()
  // The message of the last change goes, or it would cover the buttons of the window on a phone.
  const show = (next: ProgramWindow) => {
    announce()
    setOpen(next)
  }
  const start = (id?: AppId) =>
    show(
      id && isBlocked(id, address)
        ? { kind: 'blocked', id }
        : { kind: 'program', ...(id && { first: id }) },
    )
  const mayAdd = canChange && openSites(tree).some(({ id }) => id === site.workspaceId)
  const visit = ({ number }: { number: number }) =>
    go('/org/einstellungen', { org: org.organizationId, s: 'agents', agent: number })
  const connect = (
    <Button variant="primary" icon="plus" onClick={() => start()}>
      {t('vaConnect')}
    </Button>
  )
  const filled = rows.length + active.length > 0
  return (
    <Frame
      tools={
        mayAdd &&
        filled && (
          <div className="actions">
            <Button onClick={() => show({ kind: 'key' })}>{t('vaMakeKey')}</Button>
            {connect}
          </div>
        )
      }
    >
      {reaching.problem}
      {filled ? (
        <Table>
          {rows.length > 0 && (
            <ul className="ru-list" aria-label={t('vaSiteAccess', { domain: site.domain })}>
              {rows.map((connection) => (
                <ProgramRow
                  key={connection.id}
                  connection={connection}
                  money={spending.find((s) => s.connectionId === connection.id)}
                  reach={reaching.reach(connection)}
                  tree={tree}
                  node={node}
                  disabled={!canChange || reaching.pending}
                  used
                  flip={(it, next) => reaching.change(it, next)}
                  act={(kind) => show({ kind, id: connection.id })}
                  renew={() => show({ kind: 'key', old: connection })}
                  activity={() => visit(connection)}
                />
              ))}
            </ul>
          )}
          {active.length > 0 && (
            <>
              <h3 className="sa-group">
                <span>{t('vaOldKeys')}</span> <span className="sub">{t('vaOldKeysText')}</span>
              </h3>
              <ul className="ru-list" aria-label={t('vaOldKeys')}>
                {active.map((item) => (
                  <FormerRow key={item.id} item={item} revoke={() => end(item)} />
                ))}
              </ul>
            </>
          )}
        </Table>
      ) : (
        !former.isError && (
          <EmptyState
            state="empty"
            backdrop={<Ghosts />}
            title={t('vaNoPrograms')}
            note={t('vaNoProgramsText')}
            action={mayAdd && connect}
          />
        )
      )}
      {former.isError && <LoadProblem query={former} />}
      {open && (
        <ProgramWindows
          shown={open}
          setOpen={setOpen}
          picked={'id' in open ? connections.find(({ id }) => id === open.id) : undefined}
          making={{
            organization: org,
            tree,
            connections,
            address,
            payer,
            at: { ...nowhere, sites: [site.workspaceId] },
            close: () => setOpen(undefined),
          }}
          mayAdd={mayAdd}
          spending={spending}
          reaching={reaching}
          start={start}
          activity={visit}
        />
      )}
      {ending && (
        <RevokeDialog
          item={ending}
          close={() => end(undefined)}
          refresh={() => {
            former.refetch().catch(() => undefined)
          }}
        />
      )}
    </Frame>
  )
}

const measured = {
  googleSearch: 'readerSearch',
  monitoring: 'readerTraffic',
  visibility: 'readerVisibility',
  content: 'readerContent',
} as const satisfies Record<MeasurementFeature, Label>
// What a key from before reads.
function useScope({ scope, measurements }: Former) {
  const { t } = usePage()
  return [
    t(scope === 'audit:read' ? 'readerAuditScope' : 'readerMarketScope'),
    ...MeasurementFeature.options
      .filter((name) => measurements?.includes(name))
      .map((name) => t(measured[name])),
  ].join(' · ')
}

function FormerRow({ item, revoke }: { item: Former; revoke: () => void }) {
  const { t, locale } = usePage()
  const { kind, signedIn, lastUsed, expires } = item
  return (
    <li className="ru">
      <ProgramMark id={kind === 'api' ? 'own' : null} />
      <div className="ru-name">
        <strong>
          <bdi>{item.name}</bdi>
        </strong>
        <span className="ru-reach">{useScope(item)}</span>
      </div>
      <span className="ru-may">
        <span>{t('vaMay_view')}</span>{' '}
        <small>{[kind.toUpperCase(), signedIn && 'OAuth'].filter(Boolean).join(' · ')}</small>
      </span>
      <span className="ru-used">
        <span className="ru-label">{t('vaLastUsed')}</span>{' '}
        <span>{lastUsed === null ? t('vaNever_used') : when(t, locale, lastUsed)}</span>
        {expires !== null && (
          <small>
            {t('validUntil')} {displayDate(expires, locale)}
          </small>
        )}
      </span>
      <Button className="sa-revoke" aria-label={t('vaRevokeHere') + ' · ' + item.name} onClick={revoke}>
        {t('vaRevokeHere')}
      </Button>
    </li>
  )
}

function RevokeDialog({
  item,
  close,
  refresh,
}: {
  item: Former
  close: () => void
  refresh: () => void
}) {
  const { t, client, feed } = usePage()
  const command = useProgramCommand('reader-revoke')
  const program = item.name
  const scope = useScope(item)
  return (
    <Dialog title={t('vaRevokeTitle', { program })} close={close} closeLabel={t('close')} dismissible>
      <div className="stack compact va-window">
        <p className="sub">{scope}</p>
        <p>{t('revokeHelp')}</p>
        {command.problem}
        <div className="actions end">
          <Button disabled={command.pending} onClick={close}>
            {t('vaKeep')}
          </Button>
          <Button
            className="closure-danger"
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={command.pending}
            onClick={() =>
              command.run(
                () => client.revokeReader(item.id).finally(refresh),
                () => {
                  announce({ text: t('vaRevokeDone', { program }) })
                  close()
                  feed.refresh()
                },
              )
            }
          >
            {t('vaRevokeHere')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const Ghosts = () => (
  <Table>
    <ProgramGhosts />
  </Table>
)

// Everybody else: only owners see and change who works with a website. Whoever manages it
// still learns how many programs that are.
export function AccessLocked({ org }: { org?: Organization | undefined }) {
  const { t } = usePage()
  return (
    <Frame>
      <EmptyState
        state="locked"
        backdrop={<Ghosts />}
        title={t('vaOnlyOwners')}
        note={org && <ProgramCount org={org} />}
      />
    </Frame>
  )
}
function ProgramCount({ org }: { org: Organization }) {
  const { t, site } = usePage()
  const { data } = useConnectionOverview(org, { search: site.domain })
  const row = data?.items.find(({ workspaceId }) => workspaceId === site.workspaceId)
  return row && t('vaWorkHere', { count: row.programCount })
}

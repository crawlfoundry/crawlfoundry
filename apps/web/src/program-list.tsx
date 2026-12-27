import './closure.css'
import './programs.css'
import './program-access.css'
import { useState, type ReactNode } from 'react'
import type {
  Connection,
  ConnectionList,
  ConnectionSpending,
  ConnectionTargets,
} from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  ActionMenu,
  Button,
  Dialog,
  EmptyState,
  Icon,
  Loading,
  Panel,
  Tabs,
  Tap,
} from '@crawlfoundry/ui'
import { when } from './agents-labels.ts'
import { announce } from './closure-api.ts'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money-data.ts'
import { Bar } from './program-budget.tsx'
import { useConnections, useTargets } from './program-api.ts'
import { RightsDialog } from './program-change.tsx'
import { changeCount, choiceOf, mayAsk } from './program-choice.ts'
import { CutDialog } from './program-cut.tsx'
import { apps, guideAt, isBlocked, programBehind, programNames, type AppId } from './program-guide.ts'
import { ProgramMark, type MarkId } from './program-marks.tsx'
import { usePayer } from './program-money-api.ts'
import { BlockedDialog, FirstCall, isOf, NewKey, NewProgram, ProgramTile } from './program-new.tsx'
import {
  clientAt,
  isBound,
  look,
  nodeText,
  nowhere,
  openSites,
  treeOf,
  type Client,
  type Node,
  type Reach,
} from './program-reach.ts'
import { ReachDialog, ReachSwitch } from './program-reach-picker.tsx'
import { useReachChange } from './program-switch.ts'
import { ReachTree, stillThere, TreeField } from './program-tree.tsx'

// A connection without a client is a key for own code.
const markOf = (connection: Connection): MarkId =>
  connection.client ? (programBehind(connection)?.id ?? null) : 'own'
export const isUnfinished = ({ client }: Connection) => client?.ready === false
export function useConnectionTexts() {
  const { t, locale } = useSessionPage()
  return {
    may: ({ rights }: Connection) => {
      const choice = choiceOf(rights)
      const level = t(choice.level === 'view' ? 'vaMay_view' : 'vaMay_work')
      return changeCount(choice) ? `${level}, ${t('vaCustom').toLocaleLowerCase(locale)}` : level
    },
    used: ({ lastUsed }: Connection) =>
      lastUsed === null ? t('vaNever_used') : when(t, locale, lastUsed),
  }
}

export type ProgramWindow =
  | { kind: 'program'; first?: AppId }
  | { kind: 'key'; old?: Connection }
  | { kind: 'blocked'; id: AppId }
  | { kind: 'rights' | 'cut' | 'last' | 'again'; id: string }
  // under: the window it came from and goes back to.
  | { kind: 'reach'; id: string; start?: Reach; under?: true }

export type ProgramData = {
  places: ConnectionTargets
  list: ConnectionList
  payer: ReturnType<typeof usePayer>['data']
}
// Everything a page about programs needs. Until then it shows `state` in its place.
export function useProgramData(organization: Organization, open: ProgramWindow | undefined) {
  const { t, search } = useSessionPage()
  const targets = useTargets(organization)
  const payer = usePayer(organization)
  // The list asks more often while somebody connects.
  const creating = open?.kind === 'program' || open?.kind === 'key' || !!search.guide
  const list = useConnections(organization, creating)
  // One failed answer must not close an open window. A new key is shown only there.
  const failed = [targets, list].find((query) => query.isError && !(creating && query.data))
  const data: ProgramData | undefined =
    !failed && !payer.isPending && targets.data && list.data
      ? { places: targets.data, list: list.data, payer: payer.data }
      : undefined
  return {
    data,
    state: failed ? <LoadProblem query={failed} /> : <Loading label={t('loading')} />,
  }
}

// Who may work where: programs and keys, each with one switch per place of the tree.
export function ProgramSettings({ organization }: { organization: Organization }) {
  const [open, setOpen] = useState<ProgramWindow>()
  const { data, state } = useProgramData(organization, open)
  return data ? <Access organization={organization} {...data} open={open} setOpen={setOpen} /> : state
}

function Access({
  organization,
  places,
  list,
  payer,
  open,
  setOpen,
}: ProgramData & {
  organization: Organization
  open: ProgramWindow | undefined
  setOpen: (open: ProgramWindow | undefined) => void
}) {
  const { t, search, go, href } = useSessionPage()
  const guide = guideAt(search.guide)
  const keys = search.ansicht === 'schluessel' || guide === 'own'
  const { address } = places
  const target = places.organizations.find((o) => o.organizationId === organization.organizationId)
  const tree = treeOf(list.customers, target)
  const [wanted, choose] = useState<Node>('all')
  const node = stillThere(tree, wanted)
  const { connections, spending, canChange } = list
  const ofKind = (key: boolean) =>
    connections
      .filter(({ client }) => !client === key)
      // A row keeps its place while its switch moves.
      .sort((a, b) => a.label.localeCompare(b.label) || a.number - b.number)
  const rows = ofKind(keys)
  const reaching = useReachChange(organization, tree, (connection, why) =>
    setOpen({ kind: why === 'end' ? 'last' : 'again', id: connection.id }),
  )
  const base = { org: organization.organizationId, s: 'agents' as const }
  const tabOf = (id: 'programs' | 'keys') =>
    id === 'keys' ? { ...base, ansicht: 'schluessel' as const } : base
  const close = () => {
    setOpen(undefined)
    if (guide) go('/org/einstellungen', tabOf(keys ? 'keys' : 'programs'))
  }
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
  const shown: ProgramWindow | undefined =
    open ??
    (guide === 'own'
      ? { kind: 'key' }
      : guide &&
        (isBlocked(guide, address) ? { kind: 'blocked', id: guide } : { kind: 'program', first: guide }))
  const picked = shown && 'id' in shown ? connections.find(({ id }) => id === shown.id) : undefined
  const mayAdd = canChange && openSites(tree).length > 0
  const add = (primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'plain'}
      icon="plus"
      onClick={() => (keys ? show({ kind: 'key' }) : start())}
    >
      {t(keys ? 'vaMakeKey' : 'vaConnect')}
    </Button>
  )
  const who = (place: Node) =>
    rows
      .filter((c) => {
        const reach = reaching.reach(c)
        return place === 'all' ? reach.everywhere : look(reach, place, tree).on !== false
      })
      .map(({ label }) => label)
  const position = { tree, organization: organization.name, node, choose, who }
  const making = {
    organization,
    tree,
    connections,
    address,
    payer,
    close,
  }
  const flip = (connection: Connection, next: Reach, on: boolean) =>
    // Off for everything is a question: where may it still work?
    node === 'all' && !on
      ? setOpen({ kind: 'reach', id: connection.id, start: nowhere })
      : reaching.change(connection, next)
  const board = (content: ReactNode) => (
    <div className="tb">
      <div className="tb-grid">
        <ReachTree {...position} />
        <div className="tb-body">
          <TreeField {...position} />
          <Place tree={tree} node={node} />
          {reaching.problem}
          {content}
        </div>
      </div>
    </div>
  )
  const free = apps.filter((id) => !connections.some((c) => isOf(c, id)))
  return (
    <Panel className="site-setting va-access">
      <header className="site-setting-head va-tabbed">
        <Tabs
          label={t('vaTitle')}
          selected={keys ? 'keys' : 'programs'}
          items={(['programs', 'keys'] as const).map((id) => ({
            id,
            label: t(id === 'keys' ? 'vaKeys' : 'vaPrograms'),
            count: String(ofKind(id === 'keys').length),
          }))}
          href={(id) => href('/org/einstellungen', tabOf(id))}
          change={(id) => go('/org/einstellungen', tabOf(id))}
        />
        {mayAdd && rows.length > 0 && add(true)}
      </header>
      {rows.length ? (
        board(
          <>
            <ul className="ru-list">
              {rows.map((connection) => (
                <ProgramRow
                  key={connection.id}
                  connection={connection}
                  money={spending.find((s) => s.connectionId === connection.id)}
                  reach={reaching.reach(connection)}
                  tree={tree}
                  node={node}
                  disabled={!canChange || reaching.pending}
                  flip={flip}
                  act={(kind) => show({ kind, id: connection.id })}
                  renew={() => show({ kind: 'key', old: connection })}
                  activity={() => go('/org/einstellungen', { ...base, agent: connection.number })}
                />
              ))}
            </ul>
            {keys ? (
              <div className="ru-add">
                <span className="va-label">{t('vaFirstCall')}</span>
                <FirstCall address={address} />
              </div>
            ) : (
              mayAdd &&
              free.length > 0 && (
                <div className="ru-add">
                  <span className="va-label">{t('vaNotYet')}</span>
                  <div className="va-apps">
                    {free.map((id) => (
                      <ProgramTile key={id} id={id} address={address} act={() => start(id)} />
                    ))}
                  </div>
                </div>
              )
            )}
          </>,
        )
      ) : (
        <EmptyState
          state="empty"
          backdrop={board(<ProgramGhosts keys={keys} />)}
          title={t(mayAdd ? (keys ? 'vaNoKeys' : 'vaNoPrograms') : 'vaNoSites')}
          note={t(mayAdd ? (keys ? 'vaNoKeysText' : 'vaNoProgramsText') : 'vaNoSitesText')}
          action={mayAdd && add(true)}
        />
      )}
      {shown && (
        <ProgramWindows
          shown={shown}
          setOpen={setOpen}
          picked={picked}
          making={making}
          mayAdd={mayAdd}
          spending={spending}
          reaching={reaching}
          start={start}
          activity={(connection) => go('/org/einstellungen', { ...base, agent: connection.number })}
        />
      )}
    </Panel>
  )
}

// At most one window stands open. A window of a connection leaves with the connection.
export function ProgramWindows({
  shown,
  setOpen,
  picked,
  making,
  mayAdd,
  spending,
  reaching,
  start,
  activity,
}: {
  shown: ProgramWindow
  setOpen: (open: ProgramWindow | undefined) => void
  picked: Connection | undefined
  making: Omit<Parameters<typeof NewProgram>[0], 'first' | 'spending'>
  mayAdd: boolean
  spending: readonly ConnectionSpending[]
  reaching: ReturnType<typeof useReachChange>
  start: (id?: AppId) => void
  activity: (connection: Connection) => void
}) {
  const { t, locale } = useSessionPage()
  const { tree, close } = making
  if (shown.kind === 'blocked')
    return <BlockedDialog id={shown.id} address={making.address} choose={start} close={close} />
  if (shown.kind === 'program')
    return mayAdd && <NewProgram key={shown.first} {...making} spending={spending} first={shown.first} />
  if (shown.kind === 'key') return mayAdd && <NewKey key={shown.old?.id} {...making} old={shown.old} />
  if (!picked) return null
  if (shown.kind === 'cut' || shown.kind === 'last')
    return (
      <CutDialog
        organization={making.organization}
        connection={picked}
        last={shown.kind === 'last'}
        close={close}
      />
    )
  if (shown.kind === 'again')
    return (
      <AgainDialog
        connection={picked}
        client={tree.find(({ id }) => id === picked.customerId)?.name ?? picked.sites[0]?.domain ?? ''}
        close={close}
        begin={() => {
          if (picked.client) start(apps.find((id) => isOf(picked, id)))
          else setOpen({ kind: 'key', old: picked })
        }}
      />
    )
  const aim = shown.kind === 'reach' ? shown : undefined
  const closeReach = () => (aim?.under ? setOpen({ kind: 'rights', id: picked.id }) : close())
  return (
    <>
      {(!aim || aim.under) && (
        <RightsDialog
          organization={making.organization}
          connection={picked}
          tree={tree}
          reach={reaching.reach(picked)}
          openReach={() => setOpen({ kind: 'reach', id: picked.id, under: true })}
          activity={() => activity(picked)}
          cut={() => setOpen({ kind: 'cut', id: picked.id })}
          close={close}
        />
      )}
      {aim && (
        <ReachDialog
          title={t('vaWhere', { program: picked.label })}
          tree={tree}
          reach={aim.start ?? reaching.reach(picked)}
          only={isBound(picked) ? tree.find(({ id }) => id === picked.customerId) : undefined}
          shell={{ t, locale }}
          pending={reaching.pending}
          problem={reaching.problem}
          take={(next) => reaching.change(picked, next, closeReach)}
          cut={() => setOpen({ kind: 'last', id: picked.id })}
          close={closeReach}
        />
      )}
    </>
  )
}

function Place({ tree, node }: { tree: readonly Client[]; node: Node }) {
  const { t } = useSessionPage()
  const client =
    node === 'all'
      ? undefined
      : 'client' in node
        ? tree.find(({ id }) => id === node.client)
        : clientAt(tree, node.site)
  const site =
    node !== 'all' && 'site' in node ? client?.sites.find(({ id }) => id === node.site) : undefined
  return (
    <div className="tb-head">
      <h3>{site?.domain ?? client?.name ?? t('vaAllSites')}</h3>
      <p className="sub">
        {site && !site.open
          ? t('vaArchivedText')
          : site
            ? t(client?.alone ? 'vaPlaceAlone' : 'vaPlaceSite', { name: client?.name ?? '' })
            : client
              ? t('vaPlaceClient', { count: client.sites.length })
              : t('vaPlaceAll')}
      </p>
    </div>
  )
}

const week = 7 * 86400000
export function ProgramRow({
  connection,
  money,
  reach,
  tree,
  node,
  disabled,
  used = false,
  flip,
  act,
  renew,
  activity,
}: {
  connection: Connection
  money: ConnectionSpending | undefined
  reach: Reach
  tree: readonly Client[]
  node: Node
  disabled: boolean
  // Also says when it last did something.
  used?: boolean
  flip: (connection: Connection, next: Reach, on: boolean) => void
  act: (kind: 'rights' | 'reach' | 'cut') => void
  renew: () => void
  activity: () => void
}) {
  const { t, locale } = useSessionPage()
  const text = useConnectionTexts()
  const [today] = useState(() => Date.now())
  const { label, expiresAt } = connection
  const dayOf = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(at)
  const now = look(reach, node, tree)
  const wide = node === 'all' ? reach.everywhere : now.on === true && now.from === 'all'
  const budget = money?.budget
  const may = text.may(connection)
  const spent = !budget
    ? t(mayAsk(connection.rights) ? 'vaNoBudget' : 'vaOffBudget')
    : budget.state === 'active'
      ? `${euro(budget.usedCents, locale)} ${t('vaOf', { most: limitText(budget.perPeriodCents, locale) })}`
      : t(budget.state === 'paused' ? 'vaPaused' : 'vaResting')
  const ends = expiresAt !== null && expiresAt - today < week ? expiresAt : undefined
  const waits = money?.waiting ?? 0
  const notes = [
    isUnfinished(connection) && t('vaUnfinished'),
    waits > 0 && t('vaWaits', { count: waits }),
    budget && connection.budgetCoversAll === false && t('vaBudgetPart'),
  ].filter((note) => typeof note === 'string')
  return (
    <li className="ru" data-off={now.on === false || undefined}>
      <ProgramMark id={markOf(connection)} />
      <div className="ru-name">
        <Tap onClick={() => act('rights')}>
          <strong>{label}</strong>
        </Tap>
        <span className="ru-reach" data-on={now.on === true || undefined}>
          {wide && <Icon name="globe" />}
          <span>{nodeText(reach, node, tree, { t, locale })}</span>
        </span>
        {notes.map((note) => (
          <span key={note} className="state-text amber">
            {note}
          </span>
        ))}
        {ends !== undefined && (
          <span className="ru-ends">
            <span className="state-text amber" title={t('vaEndsSoonHint', { date: dayOf(ends) })}>
              {t('vaEndsSoon', { count: Math.max(0, Math.ceil((ends - today) / 86400000)) })}
            </span>
            {!connection.client && (
              <Button variant="link" onClick={renew}>
                {t('vaRenew')}
              </Button>
            )}
          </span>
        )}
      </div>
      <Tap
        className="ru-may"
        aria-label={`${t('vaRightsOf', { program: label })}: ${may} ${spent}`}
        onClick={() => act('rights')}
      >
        <span>{may}</span> <small>{spent}</small>
        {budget && (
          <Bar used={budget.usedCents} most={budget.perPeriodCents} off={budget.state !== 'active'} />
        )}
      </Tap>
      {used && (
        <span className="ru-used">
          <span className="ru-label">{t('vaLastUsed')}</span> <span>{text.used(connection)}</span>
        </span>
      )}
      <ReachSwitch
        reach={reach}
        node={node}
        tree={tree}
        label={label}
        disabled={disabled}
        change={(next, on) => flip(connection, next, on)}
        t={t}
      />
      <ActionMenu
        label={t('vaActionsFor', { program: label })}
        items={[
          { id: 'rights', label: t('vaRightsBudget'), icon: 'sliders', act: () => act('rights') },
          { id: 'reach', label: t('vaReach'), icon: 'globe', act: () => act('reach') },
          { id: 'activity', label: t('vaActivityBuys'), icon: 'history', act: activity },
          {
            id: 'cut',
            label: t(connection.client ? 'vaCut' : 'vaRevoke'),
            icon: 'offline',
            act: () => act('cut'),
            danger: true,
          },
        ]}
      />
    </li>
  )
}

// What the page looks like once something is connected.
export const ProgramGhosts = ({ keys = false }: { keys?: boolean }) => {
  const { t } = useSessionPage()
  return (
    <ul className="ru-list">
      {apps.slice(0, 4).map((id) => (
        <li key={id} className="ru">
          <ProgramMark id={keys ? 'own' : id} />
          <div className="ru-name">
            <strong>{keys ? t('vaOwn') : programNames[id]}</strong>
            <span className="ru-reach">{t('vaEverywhere')}</span>
          </div>
          <span className="ru-may">
            <span>{t('vaMay_view')}</span>
            <small>–</small>
          </span>
        </li>
      ))}
    </ul>
  )
}

// Connections from before work for one client only, whatever address they got.
function AgainDialog({
  connection,
  client,
  begin,
  close,
}: {
  connection: Connection
  client: string
  begin: () => void
  close: () => void
}) {
  const { t } = useSessionPage()
  const program = connection.label
  return (
    <Dialog title={t('vaAgainTitle', { program })} close={close} closeLabel={t('close')} dismissible>
      <div className="stack compact va-window">
        <p>{t(connection.client ? 'vaAgainText' : 'vaAgainKey', { program, client })}</p>
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" onClick={begin}>
            {t(connection.client ? 'vaAgain' : 'vaMakeKey')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

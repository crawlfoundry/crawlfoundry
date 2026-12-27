import './program-access.css'
import { useId, useState, type ReactNode } from 'react'
import { Button, ChoiceCard, Dialog, Field, Icon, Switch, Tap } from '@crawlfoundry/ui'
import type { Shell } from './context.ts'
import {
  clientAt,
  everywhere,
  flip,
  flipped,
  look,
  mayTurn,
  nowhere,
  openSites,
  reached,
  reachText,
  switchHint,
  type Client,
  type Node,
  type Reach,
  type Spot,
} from './program-reach.ts'
import { longest, Steady } from './program-rights.tsx'

type Texts = Pick<Shell, 't' | 'locale'>
// One switch of the tree, wherever it stands.
export function ReachSwitch({
  reach,
  node,
  tree,
  label,
  disabled = false,
  change,
  t,
}: {
  reach: Reach
  node: Node
  tree: readonly Client[]
  label: string
  disabled?: boolean
  change: (next: Reach, on: boolean) => void
  t: Shell['t']
}) {
  const now = look(reach, node, tree)
  const may = mayTurn(reach, node, tree)
  return (
    <Switch
      label={label}
      on={now.on}
      inherited={now.on === true && now.from !== 'here' && now.from !== 'sites'}
      disabled={disabled || !may}
      title={may ? switchHint(now, node, t) : t('vaArchivedHint')}
      change={() => change(flip(reach, node, flipped(now), tree), flipped(now))}
    />
  )
}

// As many rows as fit into a window without scrolling. Shorter pages keep the height.
const rows = 6
function pageOf<T>(list: readonly T[], wanted: number) {
  const pages = Math.max(1, Math.ceil(list.length / rows))
  const at = Math.min(wanted, pages - 1)
  return { at, pages, shown: list.slice(at * rows, (at + 1) * rows) }
}
// Where the lists start: the only website that is on stands in sight.
function startOf(reach: Reach, tree: readonly Client[]) {
  const [site, more] = reach.sites
  const client = site && !more && !reach.clients.length ? clientAt(tree, site) : undefined
  if (!client) return { page: 0, part: 0 }
  return {
    page: Math.floor(tree.indexOf(client) / rows),
    part: Math.floor(client.sites.findIndex(({ id }) => id === site) / rows),
    ...(!client.alone && { chosen: client.id }),
  }
}
export function Pages({
  at,
  pages,
  go,
  what,
  t,
}: {
  at: number
  pages: number
  go: (at: number) => void
  what: string
  t: Shell['t']
}) {
  if (pages < 2) return null
  return (
    <span className="rc-pages">
      <Button
        variant="ghost"
        className="icon-only"
        icon="left"
        aria-label={`${what}: ${t('pagerPrevious')}`}
        disabled={!at}
        onClick={() => go(at - 1)}
      />
      <span>
        {at + 1} / {pages}
      </span>
      <Button
        variant="ghost"
        className="icon-only"
        icon="right"
        aria-label={`${what}: ${t('pagerNext')}`}
        disabled={at === pages - 1}
        onClick={() => go(at + 1)}
      />
    </span>
  )
}

// Everywhere or only what is switched on: clients on the left, their websites on the right.
// A phone shows one of the two columns at a time.
export function ReachPicker({
  tree,
  reach,
  set,
  only,
  shell: { t, locale },
}: {
  tree: readonly Client[]
  reach: Reach
  set: (reach: Reach) => void
  // A connection of one client. It chooses among the websites of this client.
  only?: Client | undefined
  shell: Texts
}) {
  const group = useId()
  const [query, search] = useState('')
  const [start] = useState(() => startOf(reach, tree))
  const [page, turn] = useState(start.page)
  const [part, turnPart] = useState(start.part)
  const [chosen, open] = useState(start.chosen)
  // What the other card showed, so going back and forth loses nothing.
  const [other, keep] = useState<Reach>(reach.everywhere ? nowhere : everywhere)
  const wanted = query.trim().toLowerCase()
  const named = (client: Client) => client.name.toLowerCase().includes(wanted)
  const hit = ({ domain }: Spot) => domain.toLowerCase().includes(wanted)
  const clients = only ? [only] : tree.filter((c) => !wanted || named(c) || c.sites.some(hit))
  const list = pageOf(clients, page)
  const client =
    only ?? list.shown.find((c) => c.id === chosen && !c.alone) ?? list.shown.find((c) => !c.alone)
  const inside = client?.sites.filter((s) => !wanted || named(client) || hit(s)) ?? []
  const sites = pageOf(inside, part)
  const all = openSites(tree)
  const on = reached(reach, tree).length
  // Without any client there is nothing to group. The websites stand in one list.
  const flat = !only && tree.every((c) => c.alone)
  const mode = (wide: boolean) => {
    if (wide === reach.everywhere) return
    keep(reach)
    set(other)
  }
  const turnable = (node: Node, name: string) => (
    <ReachSwitch reach={reach} node={node} tree={tree} label={name} change={set} t={t} />
  )
  const siteRow = ({ id, domain }: Spot, about: string) => (
    <div key={id} className="rc-row">
      <span className="rc-name">
        <span>
          <b>{domain}</b>
          {about && <small>{about}</small>}
        </span>
      </span>
      {turnable({ site: id }, domain)}
    </div>
  )
  const rowsOf = (shown: ReactNode[]) => (
    <div className="rc-rows">
      {shown.length || list.shown.some((c) => c.alone) ? (
        shown
      ) : (
        <p className="sub">{t('vaNothingFound')}</p>
      )}
    </div>
  )
  return (
    <div className="rc" data-one={!!only || flat || undefined}>
      {!only && (
        <div className="rc-cards" role="radiogroup" aria-label={t('vaReach')}>
          <ChoiceCard
            name={group}
            title={t('vaCardAll')}
            description={t('vaCardAllText', {
              sites: all.length,
              clients: tree.filter((c) => !c.alone).length,
            })}
            checked={reach.everywhere}
            change={() => mode(true)}
          />
          <ChoiceCard
            name={group}
            title={t('vaCardSome')}
            description={t('vaCardSomeText')}
            checked={!reach.everywhere}
            change={() => mode(false)}
          />
        </div>
      )}
      <div className="rc-top">
        <Field
          type="search"
          label={t('vaFindSite')}
          placeholder={t('vaFindSite')}
          value={query}
          change={(value) => {
            search(value)
            turn(0)
            turnPart(0)
          }}
        />
        <span className="sub" role="status">
          {t('vaSitesOn', { count: on, of: all.length })}
        </span>
      </div>
      <div className="rc-cols" data-sites={chosen !== undefined || undefined}>
        {!only && (
          <div className="rc-clients">
            <div className="rc-head">
              <span>{t(flat ? 'vaSitesHead' : 'vaClientsHead')}</span>
              <Pages at={list.at} pages={list.pages} go={turn} what={t('vaClientsHead')} t={t} />
            </div>
            {rowsOf(
              list.shown.map((c) => {
                if (c.alone && c.sites[0]) return siteRow(c.sites[0], flat ? '' : t('vaNoClient'))
                const now = look(reach, { client: c.id }, tree)
                return (
                  <div key={c.id} className="rc-row" data-open={c.id === client?.id || undefined}>
                    <Tap
                      className="rc-name"
                      aria-current={c.id === client?.id || undefined}
                      onClick={() => {
                        open(c.id)
                        turnPart(0)
                      }}
                    >
                      <span>
                        <b>{c.name}</b>
                        <small>{t('vaSome', { count: now.count, of: now.of })}</small>
                      </span>
                      <Icon name="next" />
                    </Tap>
                    {turnable({ client: c.id }, c.name)}
                  </div>
                )
              }),
            )}
          </div>
        )}
        {!flat && (
          <div className="rc-sites">
            <div className="rc-head">
              {!only && (
                <Button
                  variant="ghost"
                  className="icon-only rc-back"
                  icon="left"
                  aria-label={t('vaClientsHead')}
                  onClick={() => open(undefined)}
                />
              )}
              <span>{client ? t('vaSitesOf', { name: client.name }) : t('vaSitesHead')}</span>
              <Pages at={sites.at} pages={sites.pages} go={turnPart} what={t('vaSitesHead')} t={t} />
            </div>
            {rowsOf(sites.shown.map((s) => siteRow(s, s.open ? '' : t('vaArchived'))))}
          </div>
        )}
      </div>
      <span className="sr">{reachText(reach, tree, { t, locale }).join(', ')}</span>
    </div>
  )
}

// The reach of a connection in a window of its own. Nothing applies before "Apply".
export function ReachDialog({
  title,
  tree,
  reach,
  only,
  shell,
  close,
  take,
  cut,
  pending = false,
  problem,
}: {
  title: string
  tree: readonly Client[]
  reach: Reach
  only?: Client | undefined
  shell: Texts
  close: () => void
  take: (reach: Reach) => void
  // Without any website the connection ends. Only an existing one can.
  cut?: () => void
  pending?: boolean
  problem?: ReactNode
}) {
  const { t } = shell
  const [draft, edit] = useState(reach)
  const none = !draft.everywhere && !draft.clients.length && !reached(draft, tree).length
  return (
    <Dialog title={title} close={close} closeLabel={t('close')} dismissible={!pending}>
      <div className="stack compact va-window wide">
        <ReachPicker tree={tree} reach={draft} set={edit} only={only} shell={shell} />
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          {none && cut ? (
            <Button className="closure-danger" onClick={cut}>
              {t('vaCutAll')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={pending ? 'loading' : undefined}
              disabled={pending || none}
              onClick={() => take(draft)}
            >
              {t('vaApply')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
// A field that shows the reach and opens its window.
export const ReachField = ({
  tree,
  reach,
  shell,
  disabled = false,
  open,
}: {
  tree: readonly Client[]
  reach: Reach
  shell: Texts
  disabled?: boolean
  open: () => void
}) => {
  const [first, second] = reachText(reach, tree, shell)
  const name = longest(tree.flatMap((c) => [c.name, ...c.sites.map(({ domain }) => domain)]))
  return (
    <Tap className="va-pick" disabled={disabled} onClick={open}>
      <span className="va-label">{shell.t('vaReach')}</span>
      <span className="cell-label">
        <strong>
          <Steady spare={name}>{first}</Steady>
        </strong>
        <span className="sub">
          <Steady spare={shell.t('vaExcept', { names: name })}>{second}</Steady>
        </span>
      </span>
      <Icon name="next" />
    </Tap>
  )
}

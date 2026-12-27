import './program-access.css'
import { useState } from 'react'
import { Button, Dialog, Field, Icon, Tap } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import { allSites, clientAt, sameNode, type Client, type Node } from './program-reach.ts'
import { Pages } from './program-reach-picker.tsx'

// The place in the tree a person looks at. Behind every place stands who may work there.
type Props = {
  tree: readonly Client[]
  organization: string
  node: Node
  choose: (node: Node) => void
  // The names of the programs or keys that work at a place.
  who: (node: Node) => readonly string[]
}
function useFound(tree: readonly Client[]) {
  const [query, search] = useState('')
  const wanted = query.trim().toLowerCase()
  const named = (client: Client) => client.name.toLowerCase().includes(wanted)
  const clients = tree
    .filter((c) => !wanted || named(c) || c.sites.some((s) => s.domain.toLowerCase().includes(wanted)))
    .map((c) => ({
      ...c,
      sites:
        !wanted || named(c) ? c.sites : c.sites.filter((s) => s.domain.toLowerCase().includes(wanted)),
    }))
  return { query, search, clients, searching: !!wanted }
}
function Count({ names, all }: { names: readonly string[]; all: boolean }) {
  const { t, locale } = useSessionPage()
  const list = new Intl.ListFormat(locale).format(names)
  const text = names.length
    ? t(all ? 'vaWhoAll' : 'vaWhoHere', { names: list })
    : t(all ? 'vaWhoAllNone' : 'vaWhoHereNone')
  return (
    <em title={text}>
      <span aria-hidden="true">{names.length}</span>
      <span className="sr">{text}</span>
    </em>
  )
}
const clientNode = (client: Client): Node =>
  client.alone && client.sites[0] ? { site: client.sites[0].id } : { client: client.id }

export function ReachTree({ tree, organization, node, choose, who }: Props) {
  const { t } = useSessionPage()
  const { query, search, clients, searching } = useFound(tree)
  const at = node === 'all' ? undefined : 'client' in node ? node.client : clientAt(tree, node.site)?.id
  const entry = (
    place: Node,
    name: string,
    kind: 'top' | 'client' | 'leaf',
    open?: boolean,
    sub = '',
  ) => (
    <Tap
      className={'tb-row ' + kind}
      aria-current={sameNode(place, node) || undefined}
      aria-expanded={open}
      // The open client closes again.
      onClick={() => choose(open && sameNode(place, node) ? 'all' : place)}
    >
      {kind === 'top' && <Icon name="globe" />}
      {open !== undefined && <Icon name={open ? 'expand' : 'next'} />}
      <span>
        <b>{name}</b>
        {sub && <small>{sub}</small>}
      </span>
      <Count names={who(place)} all={place === 'all'} />
    </Tap>
  )
  return (
    <nav className="tb-nav" aria-label={t('vaScope')}>
      <Field
        type="search"
        label={t('vaFindSite')}
        placeholder={t('vaFindSite')}
        value={query}
        change={search}
      />
      <ul className="tb-list">
        <li>{entry('all', t('vaAllSites'), 'top', undefined, organization)}</li>
        {clients.map((client) => {
          const open = client.alone ? undefined : searching || client.id === at
          return (
            <li key={client.id}>
              {entry(
                clientNode(client),
                client.name,
                'client',
                open,
                client.alone ? t('vaNoClient') : '',
              )}
              {open && (
                <ul>
                  {client.sites.map((site) => (
                    <li key={site.id}>
                      {entry(
                        { site: site.id },
                        site.domain,
                        'leaf',
                        undefined,
                        site.open ? '' : t('vaArchived'),
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
        {!clients.length && searching && <li className="sub">{t('vaNothingFound')}</li>}
      </ul>
    </nav>
  )
}

// On a phone the tree stands in a window: first the clients, then the websites of one.
const rows = 6
function TreeWindow({ tree, organization, node, choose, who, close }: Props & { close: () => void }) {
  const { t } = useSessionPage()
  const { query, search, clients } = useFound(tree)
  const [inside, enter] = useState<string | undefined>(() =>
    node !== 'all' && 'site' in node && !clientAt(tree, node.site)?.alone
      ? clientAt(tree, node.site)?.id
      : undefined,
  )
  const [page, turn] = useState(0)
  const client = clients.find(({ id }) => id === inside)
  const entries = client
    ? client.sites.map((s) => ({
        place: { site: s.id },
        name: s.domain,
        sub: s.open ? t('vaSite') : t('vaArchived'),
        more: undefined,
      }))
    : clients.map((c) => ({
        place: clientNode(c),
        name: c.name,
        sub: c.alone ? t('vaNoClient') : t('vaSites', { count: c.sites.length }),
        more: c.alone ? undefined : c.id,
      }))
  const pages = Math.max(1, Math.ceil(entries.length / rows))
  const at = Math.min(page, pages - 1)
  const line = ({ place, name, sub, more }: (typeof entries)[number]) => (
    <div className="tw" key={JSON.stringify(place)}>
      <Tap
        className="tb-row"
        aria-current={sameNode(place, node) || undefined}
        onClick={() => {
          choose(place)
          close()
        }}
      >
        <span>
          <b>{name}</b>
          <small>{sub}</small>
        </span>
        <Count names={who(place)} all={place === 'all'} />
      </Tap>
      {more && (
        <Button
          variant="ghost"
          className="icon-only"
          icon="right"
          aria-label={t('vaSitesOf', { name })}
          onClick={() => {
            enter(more)
            turn(0)
          }}
        />
      )}
    </div>
  )
  return (
    <Dialog title={client?.name ?? t('vaScope')} close={close} closeLabel={t('close')}>
      <div className="stack compact va-window">
        {client ? (
          <div>
            <Button
              variant="link"
              icon="left"
              onClick={() => {
                enter(undefined)
                turn(0)
              }}
            >
              {t('vaClientsHead')}
            </Button>
          </div>
        ) : (
          <Field
            type="search"
            label={t('vaFindSite')}
            placeholder={t('vaFindSite')}
            value={query}
            change={(value) => {
              search(value)
              turn(0)
            }}
          />
        )}
        <div className="tw-list">
          {line(
            client
              ? {
                  place: { client: client.id },
                  name: t('vaWholeOne'),
                  sub: t('vaSites', { count: client.sites.length }),
                  more: undefined,
                }
              : { place: 'all', name: t('vaAllSites'), sub: organization, more: undefined },
          )}
          {entries.slice(at * rows, (at + 1) * rows).map(line)}
          {!entries.length && <p className="sub">{t('vaNothingFound')}</p>}
        </div>
        <div className="tw-foot">
          <span className="sub">
            {client
              ? t('vaSites', { count: client.sites.length })
              : t('vaClients', { count: clients.length })}
          </span>
          <Pages at={at} pages={pages} go={turn} what={t('vaScope')} t={t} />
        </div>
      </div>
    </Dialog>
  )
}
export function TreeField(props: Props) {
  const { t } = useSessionPage()
  const [open, setOpen] = useState(false)
  const { tree, node, organization } = props
  const [name, sub] = placeText(props, t('vaAllSites'), organization)
  return (
    <>
      <Tap className="va-pick tb-pick" onClick={() => setOpen(true)}>
        <span className="va-label">{t('vaScope')}</span>
        <span className="cell-label">
          <strong>{name}</strong>
          <span className="sub">{sub ?? t('vaSites', { count: sitesAt(tree, node) })}</span>
        </span>
        <Icon name="expand" />
      </Tap>
      {open && <TreeWindow {...props} close={() => setOpen(false)} />}
    </>
  )
}
const sitesAt = (tree: readonly Client[], node: Node) =>
  node !== 'all' && 'client' in node ? (tree.find(({ id }) => id === node.client)?.sites.length ?? 0) : 1
const placeText = (
  { tree, node }: Pick<Props, 'tree' | 'node'>,
  all: string,
  organization: string,
): readonly [string, string | undefined] => {
  if (node === 'all') return [all, organization]
  if ('client' in node) return [tree.find(({ id }) => id === node.client)?.name ?? '', undefined]
  const client = clientAt(tree, node.site)
  return [allSites(tree).find(({ id }) => id === node.site)?.domain ?? '', client?.name ?? '']
}
// A place that no longer exists leads back to all websites.
export const stillThere = (tree: readonly Client[], node: Node): Node =>
  node === 'all' ||
  ('client' in node ? tree.some(({ id }) => id === node.client) : !!clientAt(tree, node.site))
    ? node
    : 'all'

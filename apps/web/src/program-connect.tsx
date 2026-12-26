import './program-connect.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Connection,
  ConnectionTargets,
  CreatedConnection,
} from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon, Panel, Select } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import type { Translate } from './messages.ts'
import { copyText, CopyButton, CopyLine } from './program-copy.tsx'
import {
  compactAddress,
  customerName,
  guides,
  guideWord,
  isBlocked,
  isPublic,
  placeOf,
  programBehind,
  programCommands,
  programLinks,
  programNames,
  siteOf,
  startedFrom,
  type Customer,
  type GuideId,
  type Place,
} from './program-guide.ts'
import { KeyGuide } from './program-key.tsx'
import { ProgramMark, Waiting, Wire } from './program-marks.tsx'
import type { PayerInfo } from './program-money-api.ts'
import { Steady } from './program-sentence.tsx'

const nameOf = (t: Translate, id: GuideId) => (id === 'own' ? t('vaOwn') : programNames[id])

// How one program is started: a link that opens it, or a command to paste.
type AppId = Exclude<GuideId, 'own'> | 'gemini_cli'
type Start = { kind: 'link'; href: string; external: boolean } | { kind: 'command'; text: string }
function startOf(id: AppId, place: Place): Start {
  switch (id) {
    case 'claude':
      return { kind: 'link', href: programLinks.claude(place), external: true }
    case 'chatgpt':
      return { kind: 'link', href: programLinks.chatgpt, external: true }
    case 'grok_build':
      return { kind: 'link', href: programLinks.grokBuild(place), external: false }
    case 'claude_code':
    case 'codex':
    case 'antigravity':
    case 'gemini_cli':
      return { kind: 'command', text: programCommands[id](place) }
  }
}
function startLabel(t: Translate, id: AppId, start: Start) {
  if (start.kind === 'command') return t('vaCopyCommand')
  // Only these two open with everything filled in.
  return t(id === 'chatgpt' ? 'vaOpen' : 'vaOpenIn', { program: programNames[id] })
}
const symbols = { link: 'external', command: 'copy' } as const
function follow(start: Start) {
  if (start.kind !== 'link') return
  if (start.external) window.open(start.href, '_blank', 'noopener,noreferrer')
  else window.location.assign(start.href)
}

function steps(t: Translate, id: AppId, place: Place): ReactNode[] {
  const confirm = t('vaStepConfirm', { program: programNames[id] })
  switch (id) {
    case 'claude':
      return [t('vaStepAddClaude'), t('vaStepConnect'), confirm]
    case 'claude_code':
      return [
        t('vaStepTerminal'),
        <CopyLine
          key="in"
          t={t}
          what={t('vaStepSignIn')}
          text={programCommands.claudeCodeSignIn(place)}
        />,
        confirm,
      ]
    case 'chatgpt':
      return [
        t('vaStepPlugins'),
        <CopyLine key="name" t={t} what={t('vaStepName')} text={place.name} />,
        <CopyLine key="address" t={t} what={t('vaStepAddress')} text={place.address} />,
        t('vaStepNotice'),
        confirm,
      ]
    case 'codex':
      return [
        t('vaStepTerminal'),
        <CopyLine key="in" t={t} what={t('vaStepCodex')} text={programCommands.codexSignIn(place)} />,
        confirm,
      ]
    case 'grok_build':
      return [t('vaStepInstall'), t('vaStepGrokSignIn'), confirm]
    case 'antigravity':
      return [t('vaStepTerminal'), t('vaStepAntigravity'), confirm, t('vaStepPaste')]
    case 'gemini_cli':
      return [
        t('vaStepTerminal'),
        <CopyLine
          key="in"
          t={t}
          what={t('vaStepGemini')}
          text={programCommands.geminiCliSignIn(place)}
        />,
        confirm,
      ]
  }
}

// Some people use the same program another way. Their steps take the place of the usual ones.
const variants = {
  claude: ['vaTeam', 'vaTeamNot'],
  antigravity: ['vaGemini', 'vaGeminiNot'],
} as const
// These load every tool at once. The compact address gives them the most important ones.
const loadsAll: readonly GuideId[] = ['chatgpt', 'codex', 'grok_build', 'antigravity']
const notes = { claude: 'vaNoteClaude', chatgpt: 'vaNoteChatgpt' } as const
const hasOwn = <T extends object>(list: T, id: PropertyKey): id is keyof T => id in list

type Client = {
  targets: ConnectionTargets
  customers: readonly Customer[]
  customer: Customer
  choose: (customerId: string) => void
}
const guideSearch = (organization: Organization, id?: GuideId) => ({
  org: organization.organizationId,
  s: 'agents' as const,
  ...(id && { guide: guideWord[id] }),
})

// The same head above the tiles and above a guide, so only the area below it changes.
function ConnectHead({ customers, customer, choose, back }: Client & { back?: ReactNode }) {
  const { t, site } = useSessionPage()
  const title = useRef<HTMLHeadingElement>(null)
  const guide = !!back
  useEffect(() => {
    if (guide) title.current?.focus()
  }, [guide])
  return (
    <header className="site-setting-head va-connect-head">
      {back}
      <div>
        <h2 ref={title} tabIndex={-1}>
          {t('vaConnect')}
        </h2>
        <p>{t('vaConnectText', { domain: siteOf(customer, site?.workspaceId)?.domain ?? '' })}</p>
      </div>
      {customers.length > 1 && (
        <Select
          label={t('vaClient')}
          value={customer.customerId}
          options={customers.map((c) => ({ value: c.customerId, label: customerName(c) }))}
          change={choose}
        />
      )}
    </header>
  )
}

// Every program as a tile. A whole tile leads to its guide.
export function ConnectTiles({
  organization,
  begin,
  ...client
}: {
  organization: Organization
  // Nothing is connected yet, so the first tile is the main action of the page.
  begin: boolean
} & Omit<Client, 'customer'> & { customer: Customer | undefined }) {
  const { t, go, href } = useSessionPage()
  const { customer, targets } = client
  if (!customer)
    return (
      <Panel className="site-setting">
        <div className="va-none">
          <strong>{t('vaNoSites')}</strong>
          <p className="sub">{t('vaNoSitesText')}</p>
        </div>
      </Panel>
    )
  const { address } = targets
  return (
    <Panel className="site-setting va-connect">
      <ConnectHead {...client} customer={customer} />
      <ul id="connect-tiles" className="va-tiles">
        {guides(address).map((id, i) => {
          const blocked = isBlocked(id, address)
          const first = i === 0
          const search = guideSearch(organization, id)
          return (
            <li key={id} data-off={blocked || undefined} data-wide={first || undefined}>
              <ProgramMark id={id} big />
              <div className="va-tile-text">
                <strong>{nameOf(t, id)}</strong>
                <span className="sub">{t(blocked ? 'vaNeedsPublic' : `vaLine_${id}`)}</span>
              </div>
              {first && <p>{t(isPublic(address) ? 'vaFast' : 'vaFastLocal')}</p>}
              <Button
                id={'guide-' + guideWord[id]}
                variant={first && begin ? 'primary' : 'plain'}
                aria-label={
                  blocked
                    ? `${nameOf(t, id)}: ${t('vaHow')}`
                    : t(id === 'own' ? 'vaOwnTitle' : 'vaConnectTitle', { program: nameOf(t, id) })
                }
                href={href('/org/einstellungen', search)}
                onClick={() => go('/org/einstellungen', search)}
              >
                {t(blocked ? 'vaHow' : 'vaGo')}
              </Button>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

// One guide in the place of the tiles: the programs on the left, the way to connect the
// chosen one on the right. All guides lie on top of each other and only one shows, so the
// panel is as large as the longest and keeps its size.
export function ConnectGuide({
  organization,
  connections,
  payer,
  id: open,
  ...client
}: Client & {
  organization: Organization
  connections: Connection[]
  payer: PayerInfo | undefined
  id: GuideId
}) {
  const { t, site, go, href } = useSessionPage()
  const { targets, customer } = client
  const { address } = targets
  const siteId = siteOf(customer, site?.workspaceId)?.id
  const domain = siteOf(customer, site?.workspaceId)?.domain ?? ''
  // Whatever connects while this is open.
  const [known] = useState(() => new Set<string>(connections.map((c) => c.id)))
  // The programs somebody started, the last one at the end.
  const [started, setStarted] = useState<readonly GuideId[]>([])
  const [made, keep] = useState<CreatedConnection>()
  useEffect(() => {
    startedFrom.write(siteId ?? '')
  }, [siteId])
  const fresh = new Map<GuideId, Connection>()
  for (const connection of connections) {
    if (known.has(connection.id) || !connection.client) continue
    const program = programBehind(connection)?.id
    fresh.set(program === 'gemini_cli' ? 'antigravity' : (program ?? started.at(-1) ?? open), connection)
  }
  const isDone = (id: GuideId) =>
    id === 'own'
      ? connections.some((c) => c.id === made?.connection.id && c.lastUsed !== null)
      : !!fresh.get(id)?.client?.ready
  const place = placeOf(targets, customer)
  const all = guides(address)
  const line = (id: GuideId) => t(isBlocked(id, address) ? 'vaNeedsPublic' : `vaLine_${id}`)
  const show = (id?: GuideId) => {
    const search = guideSearch(organization, id)
    return {
      href: href('/org/einstellungen', search),
      onClick: () => go('/org/einstellungen', search),
    }
  }
  const view = ({ number }: Connection) =>
    go('/org/einstellungen', { ...guideSearch(organization), agent: number })
  return (
    <Panel className="site-setting va-connect">
      <ConnectHead
        {...client}
        back={
          <Button icon="left" {...show()}>
            {t('vaAllPrograms')}
          </Button>
        }
      />
      <div className="va-guide">
        <nav aria-label={t('vaPrograms')}>
          {all.map((id) => (
            <a
              key={id}
              href={show(id).href}
              aria-current={id === open ? 'page' : undefined}
              onClick={(event) => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                  return
                event.preventDefault()
                if (id !== open) show(id).onClick()
              }}
            >
              <ProgramMark id={id} />
              <span>
                <strong>{nameOf(t, id)}</strong>
                <span className={isDone(id) ? 'state-text teal' : 'sub'}>
                  <Steady spare={line(id)}>{isDone(id) ? t('vaSince') : line(id)}</Steady>
                </span>
              </span>
            </a>
          ))}
        </nav>
        <div className="va-panes">
          {all.map((id) => {
            const on = id === open
            const connection = fresh.get(id)
            return (
              <section key={id} className="va-pane" inert={!on} data-guide={guideWord[id]}>
                {id === 'own' ? (
                  <KeyGuide
                    key={customer.customerId}
                    organization={organization}
                    customer={customer}
                    siteId={siteId}
                    connections={connections}
                    payer={payer}
                    address={address}
                    made={made}
                    keep={keep}
                    view={view}
                    on={on}
                  />
                ) : isBlocked(id, address) ? (
                  <Blocked id={id} address={address} all={all} show={show} on={on} />
                ) : (
                  <Guide
                    id={id}
                    place={place}
                    domain={domain}
                    connection={connection}
                    started={started.includes(id)}
                    begin={() => setStarted((list) => [...list.filter((x) => x !== id), id])}
                    view={view}
                    on={on}
                  />
                )}
              </section>
            )
          })}
        </div>
      </div>
    </Panel>
  )
}

function Guide({
  id,
  place: usual,
  domain,
  connection,
  started,
  begin,
  view,
  on,
}: {
  id: Exclude<GuideId, 'own'>
  place: Place
  domain: string
  // Connected while the guide is open. Not ready: the person agreed, the program has not
  // collected its access yet.
  connection: Connection | undefined
  started: boolean
  begin: () => void
  view: (connection: Connection) => void
  on: boolean
}) {
  const { t } = useSessionPage()
  const [other, change] = useState(false)
  const [compact, shorten] = useState(false)
  const place = compact ? { ...usual, address: compactAddress(usual) } : usual
  const app = other && id === 'antigravity' ? 'gemini_cli' : id
  const team = other && id === 'claude'
  const program = programNames[app]
  const start = startOf(app, place)
  const ready = connection?.client?.ready ? connection : undefined
  const waits = started || !!connection
  const question = t('vaQuestion', { domain: ready?.sites[0]?.domain ?? domain })
  return (
    <>
      <div className="va-stage" inert={!!ready}>
        <Wire t={t} id={id} name={program} state={waits ? 'waiting' : 'open'} />
        <h3>{t('vaConnectTitle', { program })}</h3>
        <p>{t('vaAfter', { program, domain })}</p>
        {team ? (
          <>
            <p>{t('vaTeamText')}</p>
            <div>
              <CopyButton t={t} label="vaTeamCopy" text={programLinks.claudeTeam(place)} />
            </div>
          </>
        ) : (
          <>
            <ol className="va-steps">
              {start.kind === 'command' && (
                <li className="va-command">
                  <code>{start.text}</code>
                </li>
              )}
              {steps(t, app, place).map((step, i) => (
                <li key={i} data-n={i + 1}>
                  <div>{step}</div>
                </li>
              ))}
            </ol>
            {hasOwn(notes, id) && <p className="sub">{t(notes[id])}</p>}
          </>
        )}
        {hasOwn(variants, id) && (
          <div>
            <Button variant="link" className="va-switch" onClick={() => change(!other)}>
              {t(variants[id][other ? 1 : 0])}
            </Button>
          </div>
        )}
        {loadsAll.includes(id) && (
          <div>
            <Button variant="link" className="va-switch" onClick={() => shorten(!compact)}>
              <Steady spare={t(compact ? 'vaCompact' : 'vaCompactNot', { program })}>
                {t(compact ? 'vaCompactNot' : 'vaCompact', { program })}
              </Steady>
            </Button>
          </div>
        )}
        <div className="va-next">
          {!waits ? (
            <Button
              icon={symbols[start.kind]}
              variant={on ? 'primary' : 'plain'}
              onClick={() => {
                begin()
                if (start.kind === 'command') copyText(start.text).catch(() => undefined)
                follow(start)
              }}
            >
              {startLabel(t, app, start)}
            </Button>
          ) : (
            <>
              {connection ? (
                <Waiting title={t('vaAlmost')} text={t('vaAlmostText', { program })} />
              ) : (
                <Waiting title={t('vaWaiting', { program })} text={t('vaWaitingText')} />
              )}
              {start.kind === 'command' ? (
                <CopyButton t={t} label="vaCopyAgain" text={start.text} />
              ) : (
                <Button icon="external" onClick={() => follow(start)}>
                  {t('vaOpenAgain')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {ready && (
        <div className="va-stage">
          <Wire t={t} id={id} name={ready.label} state="done" />
          <div role="status">
            <h3>{t('vaDoneTitle', { program: ready.label })}</h3>
          </div>
          <p>{t('vaTry', { program: ready.label })}</p>
          <blockquote className="va-say">{question}</blockquote>
          <p className="sub">{t('vaAlways', { program: ready.label })}</p>
          <div className="va-next">
            <CopyButton
              t={t}
              variant={on ? 'primary' : 'plain'}
              label="vaCopyQuestion"
              text={question}
            />
            <Button icon="sliders" onClick={() => view(ready)}>
              {t('vaShowRights')}
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

// A program on the internet cannot reach an installation without a public address.
function Blocked({
  id,
  address,
  all,
  show,
  on,
}: {
  id: Exclude<GuideId, 'own'>
  address: string
  all: readonly GuideId[]
  show: (id: GuideId) => { href: string; onClick: () => void }
  on: boolean
}) {
  const { t, locale } = useSessionPage()
  const program = programNames[id]
  const now = all.filter((other) => other !== 'own' && !isBlocked(other, address))
  return (
    <div className="va-stage">
      <Wire t={t} id={id} name={program} state="open" />
      <h3>{t('vaPublicTitle', { program })}</h3>
      <p>{t('vaPublicText', { program, host: new URL(address).host })}</p>
      <p>{t('vaPublicFix')}</p>
      <p className="va-now">
        <Icon name="monitor" />
        <span>
          {t('vaPublicNow', {
            programs: new Intl.ListFormat(locale).format(now.map((other) => nameOf(t, other))),
          })}
        </span>
      </p>
      <div className="va-next">
        {now.slice(0, 1).map((other) => (
          <Button key={other} variant={on ? 'primary' : 'plain'} {...show(other)}>
            {t('vaConnectTitle', { program: nameOf(t, other) })}
          </Button>
        ))}
      </div>
    </div>
  )
}

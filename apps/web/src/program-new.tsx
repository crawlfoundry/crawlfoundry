import './programs.css'
import './program-access.css'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  Connection,
  ConnectionSpending,
  CreatedConnection,
} from '@crawlfoundry/contracts/agent/connections'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Icon, Notice, Segments, StepDialog, Tap } from '@crawlfoundry/ui'
import { limitText } from './connect-parts.tsx'
import { useSessionPage } from './context.ts'
import type { Translate } from './messages.ts'
import { useAllowing } from './program-allow.tsx'
import { usePrograms } from './program-api.ts'
import { useProgramCommand } from './program-command.tsx'
import { agreed, choiceOf, freshChoice, mayAsk, rightsOf, type Choice } from './program-choice.ts'
import { copyText, CopyButton, CopyLine } from './program-copy.tsx'
import {
  apps,
  compactAddress,
  connectorName,
  guideOf,
  isBlocked,
  programBehind,
  programCommands,
  programLinks,
  programNames,
  signInAgain,
  terminals,
  usualTerminal,
  type AppId,
} from './program-guide.ts'
import { started } from './program-hint.ts'
import { ProgramMark, Waiting, Wire } from './program-marks.tsx'
import { usePayer, type PayerInfo } from './program-money-api.ts'
import {
  everywhere,
  reached,
  reachOf,
  selectionOf,
  termsText,
  type Client,
  type Reach,
  type Terms,
} from './program-reach.ts'
import { ReachPicker } from './program-reach-picker.tsx'
import {
  Agreement,
  Block,
  EndChoice,
  FineRow,
  lifetimeOf,
  RightsFields,
  rightsFit,
  type RightsProps,
} from './program-rights.tsx'

type Base = {
  organization: Organization
  tree: readonly Client[]
  connections: readonly Connection[]
  address: string
  // Undefined while this installation sells nothing to programs.
  payer: PayerInfo | undefined
  // Where it works at first. The person can still change that.
  at?: Reach | undefined
  close: () => void
}
const ready = (reach: Reach, tree: readonly Client[]) =>
  reach.everywhere || reach.clients.length > 0 || reached(reach, tree).length > 0

// One program as a tile, also where it has to wait for a public address.
export function ProgramTile({
  id,
  address,
  checked,
  act,
}: {
  id: AppId
  address: string
  // Set where one of several is chosen.
  checked?: boolean
  act: () => void
}) {
  const { t } = useSessionPage()
  const blocked = isBlocked(id, address)
  const choosing = checked !== undefined
  return (
    <Tap
      role={choosing ? 'radio' : undefined}
      aria-checked={checked}
      data-off={blocked || undefined}
      onClick={act}
    >
      <ProgramMark id={id} />
      <span>
        <b>{programNames[id]}</b>
        <small>{t(blocked ? 'vaNeedsPublic' : `vaLine_${id}`)}</small>
      </span>
      {(blocked || !choosing) && <Icon name={blocked ? 'info' : 'plus'} />}
    </Tap>
  )
}
// A program on the internet cannot reach an installation without a public address. Every
// program that works right now stands below the reason.
export function BlockedDialog({
  id,
  address,
  choose,
  close,
}: {
  id: AppId
  address: string
  choose: (id: AppId) => void
  close: () => void
}) {
  const { t } = useSessionPage()
  const program = programNames[id]
  return createPortal(
    <Dialog title={t('vaPublicTitle', { program })} close={close} closeLabel={t('close')} dismissible>
      <div className="stack compact va-window">
        <p>{t('vaPublicText', { program, host: new URL(address).host })}</p>
        <p>{t('vaPublicFix')}</p>
        <Block title={t('vaPublicNow')}>
          <div className="va-apps">
            {apps
              .filter((other) => !isBlocked(other, address))
              .map((other) => (
                <ProgramTile key={other} id={other} address={address} act={() => choose(other)} />
              ))}
          </div>
        </Block>
      </div>
    </Dialog>,
    document.body,
  )
}

// How one program is started: a link that opens it, or a command to paste.
type Start = { kind: 'link'; href: string; external: boolean } | { kind: 'command'; text: string }
type Way = AppId | 'gemini_cli'
function startOf(id: Way, address: string, terminal: (typeof terminals)[number]): Start {
  switch (id) {
    case 'claude':
      return { kind: 'link', href: programLinks.claude(address), external: true }
    case 'chatgpt':
      return { kind: 'link', href: programLinks.chatgpt, external: true }
    case 'grok_build':
      return { kind: 'link', href: programLinks.grokBuild(address), external: false }
    case 'claude_code':
      return { kind: 'command', text: programCommands.claude_code(address, terminal) }
    case 'codex':
    case 'antigravity':
    case 'gemini_cli':
      return { kind: 'command', text: programCommands[id](address) }
  }
}
function follow(start: Start) {
  if (start.kind !== 'link') return
  if (start.external) window.open(start.href, '_blank', 'noopener,noreferrer')
  else window.location.assign(start.href)
}
function steps(t: Translate, id: Way, address: string): ReactNode[] {
  const allow = t('vaStepAllow', { program: programNames[id] })
  switch (id) {
    case 'claude':
      return [t('vaStepAddClaude'), allow]
    case 'claude_code':
      return [allow]
    case 'chatgpt':
      return [
        t('vaStepPlugins'),
        <CopyLine key="name" t={t} what={t('vaStepName')} text={connectorName} />,
        <CopyLine key="address" t={t} what={t('vaStepAddress')} text={address} />,
        `${t('vaStepNotice')} ${allow}`,
      ]
    case 'codex':
      return [allow, <CopyLine key="in" t={t} what={t('vaStepCodex')} text={signInAgain.codex} />]
    case 'grok_build':
      return [t('vaStepInstall'), allow]
    case 'antigravity':
      return [t('vaStepAntigravity'), allow, t('vaStepPaste')]
    case 'gemini_cli':
      return [<CopyLine key="in" t={t} what={t('vaStepGemini')} text={signInAgain.gemini_cli} />, allow]
  }
}
// Some people use the same program another way. Their steps take the place of the usual ones.
const variants = {
  claude: ['vaTeam', 'vaTeamNot'],
  antigravity: ['vaGemini', 'vaGeminiNot'],
} as const
// These load every tool at once. The compact address gives them the most important ones.
const loadsAll: readonly AppId[] = ['chatgpt', 'codex', 'grok_build', 'antigravity']
const hasOwn = <T extends object>(list: T, id: PropertyKey): id is keyof T => id in list

const Summary = ({ terms, reach, tree }: { terms: Terms; reach: Reach; tree: Base['tree'] }) => {
  const { t, locale } = useSessionPage()
  return <p className="va-summary">{termsText(terms, reach, tree, { t, locale })}</p>
}

// Where it works, which program and what it may do, then the way to connect it. The page
// that asks in the browser starts with the same choice.
export function NewProgram({
  first,
  organization,
  tree,
  connections,
  spending,
  address,
  payer,
  at = everywhere,
  close,
}: Base & { first: AppId | undefined; spending: readonly ConnectionSpending[] }) {
  const { t, locale } = useSessionPage()
  const canBuy = !!payer
  const [reach, aim] = useState(at)
  const [choice, set] = useState(() => freshChoice(canBuy ? 'buy' : 'work'))
  const [id, pick] = useState<AppId>(
    () =>
      first ??
      apps.find((app) => !isBlocked(app, address) && !connections.some((c) => isOf(c, app))) ??
      'claude_code',
  )
  const [blocked, block] = useState<AppId>()
  const [other, change] = useState(false)
  const [compact, shorten] = useState(false)
  const [terminal, use] = useState(usualTerminal)
  const [copied, copy] = useState<'vaCopied' | 'vaCopyFailed'>()
  // Whatever connects while this is open.
  const [known] = useState(() => new Set<string>(connections.map((c) => c.id)))
  const [reading, read] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => copy(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [copied])
  const way: Way = other && id === 'antigravity' ? 'gemini_cli' : id
  const team = other && id === 'claude'
  const name = programNames[way]
  const place = compact ? compactAddress(address) : address
  const start = startOf(way, place, terminal)
  const fresh = connections.filter((c) => c.client && !known.has(c.id))
  const connection = fresh.find((c) => isOf(c, id)) ?? fresh.find((c) => !programBehind(c)?.id)
  const done = connection?.client?.ready ? connection : undefined
  const allowed = spending.find((s) => s.connectionId === done?.id)?.budget?.perPeriodCents
  const rights: RightsProps = { choice, set, name, canBuy, shell: { t, locale } }
  const choose = (app: AppId) => {
    if (isBlocked(app, address)) return block(app)
    block(undefined)
    pick(app)
    change(false)
    shorten(false)
  }
  const begin = () => {
    if (start.kind === 'link') return follow(start)
    copyText(start.text)
      .then((ok) => copy(ok ? 'vaCopied' : 'vaCopyFailed'))
      .catch(() => copy('vaCopyFailed'))
  }
  const question = t('vaQuestion', {
    domain: (done?.sites ?? reached(reach, tree))[0]?.domain ?? '',
  })
  const finish = done
    ? { label: t('vaFinish'), run: close }
    : team
      ? {
          label: t(copied ?? 'vaTeamCopy'),
          run: () => {
            copyText(programLinks.claudeTeam(place))
              .then((ok) => copy(ok ? 'vaCopied' : 'vaCopyFailed'))
              .catch(() => copy('vaCopyFailed'))
          },
        }
      : start.kind === 'command'
        ? { label: t(copied ?? 'vaCopyCommand'), icon: 'copy' as const, run: begin }
        : {
            label: t(way === 'chatgpt' ? 'vaOpen' : 'vaOpenIn', { program: name }),
            icon: 'external' as const,
            run: begin,
          }
  return (
    <>
      <StepDialog
        title={t('vaConnect')}
        close={close}
        closeLabel={t('close')}
        settled={reading}
        wide
        finish={finish}
        steps={[
          {
            id: 'reach',
            label: t('vaReach'),
            ready: ready(reach, tree),
            content: <ReachPicker tree={tree} reach={reach} set={aim} shell={{ t, locale }} />,
          },
          {
            id: 'program',
            label: t('vaProgram'),
            ready: rightsFit(choice) && !isBlocked(id, address),
            next: {
              run: (go) => {
                started.write({ organization: organization.organizationId, program: id, reach, choice })
                read(true)
                go()
              },
            },
            content: (
              <>
                <div className="va-apps" role="radiogroup" aria-label={t('vaPrograms')}>
                  {apps.map((app) => (
                    <ProgramTile
                      key={app}
                      id={app}
                      address={address}
                      checked={app === id && !isBlocked(app, address)}
                      act={() => choose(app)}
                    />
                  ))}
                </div>
                <RightsFields {...rights} />
              </>
            ),
          },
          {
            id: 'connect',
            label: t('vaGo'),
            closed: !!done,
            content: done ? (
              <>
                <Wire t={t} id={id} name={done.label} state="done" />
                <div role="status">
                  <h3>{t('vaDoneTitle', { program: done.label })}</h3>
                </div>
                {/* What the person allowed in the browser counts, not what stood here before. */}
                <Summary
                  terms={{
                    program: done.label,
                    writes: choiceOf(done.rights).level !== 'view',
                    asks: mayAsk(done.rights),
                    amount: allowed && limitText(allowed, locale),
                  }}
                  reach={reachOf(done, tree)}
                  tree={tree}
                />
                <Block title={t('vaTry', { program: done.label })}>
                  <span className="va-give">
                    <code>{question}</code>
                    <CopyButton t={t} text={question} about={t('vaTry', { program: done.label })} />
                  </span>
                </Block>
                <p className="sub">{t('vaAlways', { program: done.label })}</p>
              </>
            ) : (
              <>
                <Wire t={t} id={id} name={name} state="waiting" />
                <Summary
                  terms={{
                    program: name,
                    writes: choice.level !== 'view',
                    asks: choice.buys,
                    amount: choice.budget ? limitText(choice.budget.perPeriodCents, locale) : undefined,
                  }}
                  reach={reach}
                  tree={tree}
                />
                {team ? (
                  <p>{t('vaTeamText')}</p>
                ) : (
                  <ol className="va-steps">
                    {start.kind === 'command' && (
                      <li data-n={1}>
                        <div>
                          {t('vaStepTerminal')}
                          <span className="va-give">
                            <code>{start.text}</code>
                          </span>
                          {way === 'claude_code' && (
                            <Segments
                              label={t('vaTerminal')}
                              value={terminal}
                              options={terminals.map((value) => ({
                                value,
                                label: t(`vaTerminal_${value}`),
                              }))}
                              change={use}
                            />
                          )}
                        </div>
                      </li>
                    )}
                    {steps(t, way, place).map((step, i) => (
                      <li key={i} data-n={i + (start.kind === 'command' ? 2 : 1)}>
                        <div>{step}</div>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="va-switches">
                  {hasOwn(variants, id) && (
                    <Button variant="link" onClick={() => change(!other)}>
                      {t(variants[id][other ? 1 : 0])}
                    </Button>
                  )}
                  {loadsAll.includes(id) && (
                    <Button
                      variant="link"
                      title={t('vaCompactHint', { program: name })}
                      onClick={() => shorten(!compact)}
                    >
                      {t(compact ? 'vaCompactNot' : 'vaCompact', { program: name })}
                    </Button>
                  )}
                </div>
                {connection ? (
                  <Waiting title={t('vaAlmost')} text={t('vaAlmostText', { program: name })} />
                ) : (
                  <Waiting title={t('vaWaiting', { program: name })} text={t('vaWaitingText')} />
                )}
              </>
            ),
          },
        ]}
      />
      {blocked && (
        <BlockedDialog id={blocked} address={address} choose={choose} close={() => block(undefined)} />
      )}
    </>
  )
}
export const isOf = (connection: Connection, id: AppId) => guideOf(programBehind(connection)?.id) === id

const example = (api: string, token: string) => `curl ${api}/sites -H "Authorization: Bearer ${token}"`
// The first call with a key, as long as nobody has made one here.
export const FirstCall = ({ address }: { address: string }) => {
  const { t } = useSessionPage()
  const text = example(new URL(address).origin + '/api/v1', t('vaYourKey'))
  return (
    <span className="va-give">
      <code>{text}</code>
      <CopyButton t={t} text={text} about={t('vaFirstCall')} />
    </span>
  )
}

// A key for own code: where it works, what it may do, then the key itself, once.
export function NewKey({
  organization,
  tree,
  connections,
  payer,
  at = everywhere,
  close,
  old,
}: Base & {
  // A key that ends soon. The new one starts with the same reach and rights.
  old?: Connection | undefined
}) {
  const { t, locale, data, feed } = useSessionPage()
  const { api } = usePrograms(organization)
  const command = useProgramCommand('program-key')
  const canBuy = !!payer
  const { refetch } = usePayer(organization)
  const consent = payer?.consent ?? null
  const [missing] = useState(consent)
  const allowing = useAllowing({ t, locale }, data.identity.session, () => {
    refetch().catch(feed.fail)
  })
  const [reach, aim] = useState(() => (old ? reachOf(old, tree) : at))
  const [name, setName] = useState(
    old
      ? t('vaKeyAgain', { name: old.label }).slice(0, 80)
      : t('vaKeyNumber', { number: connections.filter((c) => !c.client).length + 1 }),
  )
  const [choice, set] = useState<Choice>(() =>
    old ? { ...choiceOf(old.rights), end: '90' } : freshChoice('view', '90'),
  )
  // One number per window, so a repeated request never creates two keys.
  const [requestId] = useState(() => crypto.randomUUID())
  const [made, keep] = useState<CreatedConnection>()
  const [copied, copy] = useState(false)
  const [warned, warn] = useState(false)
  const label = name.trim()
  const rights: RightsProps = { choice, set, name: label, canBuy, shell: { t, locale } }
  const used = !!made && connections.some((c) => c.id === made.connection.id && c.lastUsed !== null)
  const budget = agreed(
    choice,
    payer,
    reached(reach, tree).map(({ id }) => id),
    locale,
  )
  const [today] = useState(() => Date.now())
  const lifetime = lifetimeOf(choice.end)
  const create = (go: () => void) =>
    command.run(
      () =>
        api.create({
          kind: 'api',
          label,
          ...selectionOf(reach, tree),
          rights: rightsOf(choice),
          lifetimeDays: lifetime,
          requestId,
          ...(budget && { budget }),
        }),
      (result) => {
        keep(result)
        go()
      },
    )
  // The key is never shown again, so leaving without a copy asks for a second click.
  const leave = () => {
    if (made && !copied && !used && !warned) warn(true)
    else close()
  }
  const curl = made && example(made.resource, made.token)
  return (
    <>
      <StepDialog
        title={old ? t('vaRenewTitle', { name: old.label }) : t('vaMakeKey')}
        close={leave}
        closeLabel={t('close')}
        busy={command.pending}
        settled={!!made}
        wide
        finish={{ label: t('vaFinish'), ready: copied || used || warned, run: close }}
        steps={[
          ...(old
            ? []
            : [
                {
                  id: 'reach',
                  label: t('vaReach'),
                  ready: ready(reach, tree),
                  content: <ReachPicker tree={tree} reach={reach} set={aim} shell={{ t, locale }} />,
                },
              ]),
          {
            id: 'rights',
            label: t('vaRightsStep'),
            ready: !!label && rightsFit(choice) && ready(reach, tree),
            next: {
              label: choice.budget
                ? t('vaMakeKeyBudget', { amount: limitText(choice.budget.perPeriodCents, locale) })
                : t('vaMakeKey'),
              run: create,
            },
            content: (
              <>
                <div className="va-pair">
                  {old ? (
                    <p className="sub">{t('vaRenewText')}</p>
                  ) : (
                    <Field
                      type="text"
                      name="label"
                      label={t('vaKeyName')}
                      value={name}
                      change={setName}
                      maxLength={80}
                      autoComplete="off"
                    />
                  )}
                  <Block
                    title={t('vaEnds')}
                    hint={
                      lifetime
                        ? t('vaEndsHint', {
                            date: new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(
                              today + lifetime * 86400000,
                            ),
                          })
                        : t('vaEndsNever')
                    }
                  >
                    <EndChoice {...rights} />
                  </Block>
                  <RightsFields {...rights} />
                </div>
                <div className="va-rows">
                  <FineRow {...rights} />
                </div>
                <Agreement {...rights} payer={payer} names={[payer?.payerName ?? organization.name]} />
                {allowing.line(missing, consent, mayAsk(rightsOf(choice)))}
                {command.problem}
              </>
            ),
          },
          {
            id: 'key',
            label: t('vaKeyStep'),
            closed: true,
            content: made && (
              <>
                <Block title={t('vaKeyOnce')}>
                  <span className="va-give" onCopy={() => copy(true)}>
                    <code>{made.token}</code>
                    <CopyButton t={t} text={made.token} about={t('vaKeyOnce')} done={() => copy(true)} />
                  </span>
                </Block>
                <Block title={t('vaKeyExample')}>
                  <span className="va-give">
                    <code>{curl}</code>
                    <CopyButton t={t} text={curl ?? ''} about={t('vaKeyExample')} />
                  </span>
                </Block>
                {used ? (
                  <p className="va-wait" role="status">
                    <Icon name="done" />
                    <span>
                      <strong>{t('vaKeyWorks')}</strong> {t('vaKeyWorksText')}
                    </span>
                  </p>
                ) : (
                  <Waiting title={t('vaWaitingOwn')} text={t('vaWaitingKey')} />
                )}
                {warned && !copied && (
                  <Notice alert icon="warning" tone="amber" title={t('vaKeyLeave')} />
                )}
              </>
            ),
          },
        ]}
      />
      {allowing.window}
    </>
  )
}

import './repository.css'
import { useId, useState, type ReactNode } from 'react'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { RepositoryConnection, RepositoryView } from '@crawlfoundry/contracts/repository'
import { Button, ChoiceCard, Dialog, Field, Icon, Notice, Radio, Select } from '@crawlfoundry/ui'
import { AgentProblem } from './agent-problem.tsx'
import { projectOrder } from './github-projects.ts'
import { when } from './agents-labels.ts'
import { useSessionPage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { GithubSetUp } from './github-guide.tsx'
import { ProviderLink } from './provider-link.tsx'
import { serviceLinks } from './provider-links.ts'
import { Paged } from './paged.tsx'
import {
  useGithubAccounts,
  useRepositoryCommands,
  type Account,
  type Choice,
  type LiveAccess,
  type Place,
} from './repository-api.ts'

// Without an access nothing is connected yet, the choice follows later.
function Rights({ access }: { access?: RepositoryConnection['access'] }) {
  const { t } = useSessionPage()
  const labels = [
    'ghMayRead',
    ...(access === 'read' ? [] : (['ghMayPrepare'] as const)),
    ...(access === 'merge' ? (['ghMayMerge'] as const) : []),
  ] as const
  return (
    <ul className="gh-may">
      {labels.map((label) => (
        <li key={label}>
          <Icon name="check" />
          <span>{t(label)}</span>
        </li>
      ))}
    </ul>
  )
}

export function Frame({
  title,
  command,
  close,
  children,
  more,
  actions,
  back,
  backLabel,
}: {
  title: string
  command: { busy: boolean; error: unknown }
  close: () => void
  children: ReactNode
  more?: ReactNode
  actions?: ReactNode
  back?: () => void
  backLabel?: string
}) {
  const { t } = useSessionPage()
  return (
    <Dialog title={title} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack gh">
        {children}
        <AgentProblem error={command.error} />
        <div className="gh-foot">
          {more}
          <div className="actions end">
            <Button disabled={command.busy} onClick={back ?? close}>
              {backLabel ?? t(back ? 'cancel' : 'close')}
            </Button>
            {actions}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

type Part = {
  view: RepositoryView
  // The website and, for its GitHub accounts, the organization it belongs to.
  place: Place
  team: Organization | undefined
  // Where GitHub leads back to. Without it: the website.
  from?: 'settings' | undefined
  close: () => void
}

// The operator registers the app of this installation once. Everybody else waits.
export function SetUp({
  view,
  place,
  from,
  close,
}: Pick<Part, 'place' | 'from' | 'close'> & {
  view: Pick<RepositoryView, 'service' | 'canSetUp'> & { canManage?: boolean }
}) {
  const { t } = useSessionPage()
  if (!view.canSetUp)
    return (
      <Frame
        title={t(view.service === 'off' ? 'ghStill' : 'ghWaitTitle')}
        command={{ busy: false, error: undefined }}
        close={close}
      >
        <p>{t(view.service === 'off' ? 'ghWaitOff' : 'ghWaitText')}</p>
      </Frame>
    )
  return (
    <GithubSetUp
      place={place}
      from={from}
      canInvite={from === 'settings' && !!view.canManage}
      close={close}
    />
  )
}

// Why nothing works right now, and who does what next. Nothing was deleted. Whoever can
// fix it is addressed directly.
export function useOutage(
  view: Pick<RepositoryView, 'service' | 'canSetUp'> | null | undefined,
  lost: boolean,
) {
  const { t } = useSessionPage()
  if (!view) return undefined
  if (view.service === 'off')
    return {
      title: t('ghStill'),
      hint: t(view.canSetUp ? 'ghStillOwn' : 'ghStillHint'),
      next: view.canSetUp ? t('ghStillGo') : undefined,
    }
  if (view.service === 'setup')
    return {
      title: t('ghLostSetup'),
      hint: t(view.canSetUp ? 'ghLostSetupOwn' : 'ghLostSetupHint'),
      next: view.canSetUp ? t('ghLostSetupGo') : undefined,
    }
  return lost ? { title: t('ghLost'), hint: t('ghLostHint'), next: t('gkReconnect') } : undefined
}

function Connected({ view, place, from, close, change }: Part & { change: () => void }) {
  const { t, locale } = useSessionPage()
  const commands = useRepositoryCommands(place, from)
  const command = useCommand('repository-connected')
  const [probe, setProbe] = useState<{ reachable: boolean; checkedAt: number }>()
  const [leaving, leave] = useState(false)
  const connection = view.connection!
  const outage = useOutage(view, view.lost === true)
  if (leaving)
    return (
      <Frame
        title={t('ghDisconnectTitle', { domain: place.domain })}
        command={command}
        close={() => leave(false)}
        back={() => leave(false)}
        actions={
          <Button
            className="danger"
            icon={command.busy ? 'loading' : 'close'}
            disabled={command.busy}
            onClick={() => command.run(() => commands.disconnect(view.revision), close)}
          >
            {t('ghDisconnect')}
          </Button>
        }
      >
        <p>{t('ghDisconnectText')}</p>
        <div className="gp-links">
          <ProviderLink t={t} to={serviceLinks.github} page="grants" />
        </div>
      </Frame>
    )
  const silent = probe?.reachable === false
  return (
    <Frame
      title={t('ghConnected', { domain: place.domain })}
      command={command}
      close={close}
      more={
        <Button variant="link" disabled={command.busy} onClick={() => leave(true)}>
          {t('ghDisconnect')}
        </Button>
      }
      actions={
        outage ? (
          outage.next && (
            <Button variant="primary" icon="plug" disabled={command.busy} onClick={change}>
              {outage.next}
            </Button>
          )
        ) : (
          <>
            <Button
              icon={command.busy ? 'loading' : 'refresh'}
              disabled={command.busy}
              onClick={() => command.run(commands.check, setProbe)}
            >
              {t('ghCheckAccess')}
            </Button>
            <Button icon="edit" disabled={command.busy} onClick={change}>
              {t('ghChange')}
            </Button>
          </>
        )
      }
    >
      {outage && <Notice icon="warning" tone="amber" title={outage.title} description={outage.hint} />}
      {!outage && silent && (
        <Notice icon="offline" tone="amber" title={t('ghSilent')} description={t('ghSilentHint')} />
      )}
      <dl className="ac-rows">
        <div>
          <dt>{t('ghProject')}</dt>
          <dd>{connection.repo}</dd>
        </div>
        <div>
          <dt>{t('ghKind')}</dt>
          <dd>
            {view.projectHint ? (
              <>
                {view.projectHint.kind} <code>{view.projectHint.file}</code>
              </>
            ) : (
              t('ghUnknown')
            )}
          </dd>
        </div>
        <div>
          <dt>{t('ghAccount')}</dt>
          <dd>{connection.owner}</dd>
        </div>
        {!outage && (
          <div>
            <dt>{t('ghAccess')}</dt>
            <dd>
              {probe?.reachable ? (
                <span className="gh-info" data-tone="good">
                  {t('ghAccessOk', { time: when(t, locale, probe.checkedAt) })}
                </span>
              ) : (
                <span className="sub">{t(silent ? 'ghSilent' : 'ghAccessUnchecked')}</span>
              )}
            </dd>
          </div>
        )}
        <div>
          <dt>{t('ghApprovedShort')}</dt>
          <dd>{t(connection.access === 'merge' ? 'ghApprovedOn' : 'ghApprovedOff')}</dd>
        </div>
      </dl>
      {/* Nothing of this is possible during an outage. */}
      {!outage && (
        <>
          <Rights access={connection.access} />
          <p className="sub">{t('ghSafe')}</p>
        </>
      )}
    </Frame>
  )
}

const ways = [
  ['pull_request', 'ghApprovedOff', 'ghApprovedOffHint'],
  ['merge', 'ghApprovedOn', 'ghApprovedOnHint'],
] as const satisfies readonly (readonly [LiveAccess, ...string[]])[]

// Every project of every account in one list.
function Pick({
  view,
  place,
  from,
  close,
  accounts,
  projects: confirmed,
  taken,
  add,
  saved,
}: Part & {
  accounts: Account[]
  projects: Choice[]
  taken: boolean
  add: () => void
  saved: () => void
}) {
  const { t, search: address } = useSessionPage()
  const commands = useRepositoryCommands(place, from)
  const command = useCommand('repository-pick')
  const list = useId()
  const [text, search] = useState('')
  const [gone, lose] = useState(false)
  const current = view.connection
  const same = (project: Choice) =>
    project.repositoryId === current?.repositoryId && project.installationId === current.installationId
  // Whoever manages the website keeps its project, even if a colleague confirmed it.
  const available: Choice[] =
    current &&
    !confirmed.some(same) &&
    accounts.some(({ installationId }) => installationId === current.installationId)
      ? [current, ...confirmed]
      : confirmed
  const { rows: fitting, suggested, compare } = projectOrder(place.domain, available)
  // The current project first, so a long list never hides what is chosen.
  const order = (a: Choice, b: Choice) => Number(same(b)) - Number(same(a)) || compare(a, b)
  const projects = fitting.toSorted(order)
  const refresh = accounts.some(({ state }) => state === 'all')
  // Another project is never chosen silently in place of the current one.
  const [chosen, choose] = useState<Choice | undefined>(() =>
    current
      ? (projects.find(same) ??
        projects.find(({ repositoryId }) => repositoryId === current.repositoryId))
      : suggested,
  )
  // Going live is never the default. A person has to choose it.
  const before: LiveAccess = current?.access === 'merge' ? 'merge' : 'pull_request'
  const [access, setAccess] = useState(before)
  // Renamed at GitHub it is still the same project. Saving takes over the new name.
  const renamed = chosen?.owner !== current?.owner || chosen?.repo !== current?.repo
  const changed = !!chosen && (!same(chosen) || renamed || access !== before)
  const term = text.trim().toLowerCase()
  const nameOf = (project: Choice) => (project.owner + '/' + project.repo).toLowerCase()
  const selected = (row: Choice) =>
    row.repositoryId === chosen?.repositoryId && row.installationId === chosen.installationId
  const groups = accounts
    .flatMap((account) => {
      const rows = projects.filter(
        (row) => row.installationId === account.installationId && nameOf(row).includes(term),
      )
      return rows.length ? [{ account, rows }] : []
    })
    .sort((a, b) => order(a.rows[0]!, b.rows[0]!))
  const entries = groups.flatMap(({ account, rows }) => rows.map((project) => ({ account, project })))
  const owner = ({ repositoryId }: Choice) =>
    accounts
      .flatMap(({ sites }) => sites)
      .find((site) => site.repositoryId === repositoryId && site.workspaceId !== place.workspaceId)
  const more = () => command.run(() => commands.authorize(true))
  const load = () => command.run(() => commands.authorize())
  const occupied = taken && (
    <Notice icon="warning" tone="amber" title={t('ghTaken')} description={t('ghTakenHint')} />
  )
  // GitHub first has to confirm what this person manages. After a sign-in that brought
  // nothing, the usual window says so and offers another account.
  const empty = refresh && !available.length
  if (empty && address.github !== 'choose')
    return (
      <Frame
        title={t('ghPickTitle', { domain: place.domain })}
        command={command}
        close={close}
        back={close}
        actions={
          <Button
            variant="primary"
            icon={command.busy ? 'loading' : 'external'}
            disabled={command.busy}
            onClick={load}
          >
            {t('ghPickLoad')}
          </Button>
        }
      >
        {occupied}
        <p>{t('ghPickLoadText')}</p>
      </Frame>
    )
  return (
    <Frame
      title={t('ghPickTitle', { domain: place.domain })}
      command={command}
      close={close}
      back={close}
      more={
        <>
          <Button
            variant="link"
            icon={refresh ? 'external' : 'plus'}
            disabled={command.busy}
            onClick={refresh ? load : add}
          >
            {t('ghPickMissing')}
          </Button>
          {refresh && (
            <Button variant="link" icon="plus" disabled={command.busy} onClick={add}>
              {t('gkAdd')}
            </Button>
          )}
        </>
      }
      actions={
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : 'check'}
          disabled={command.busy || !changed || !groups.some(({ rows }) => rows.some(selected))}
          onClick={() =>
            chosen &&
            command.run(
              () => commands.choose(chosen, access, view.revision),
              (kept) => (kept ? saved() : lose(true)),
            )
          }
        >
          {t(current ? 'ghPickChange' : 'ghPickSave')}
        </Button>
      }
    >
      {occupied}
      {gone && (
        <Notice
          icon="warning"
          tone="amber"
          alert
          title={t('ghPickGone')}
          action={
            <Button icon="external" disabled={command.busy} onClick={more}>
              {t('ghConnect')}
            </Button>
          }
        />
      )}
      <Field
        label={t('ghPickSearch')}
        placeholder={t('ghPickSearch')}
        value={text}
        change={search}
        maxLength={140}
      />
      <Paged items={entries} most={5} of={term}>
        {(shown) => (
          <div className="gk-list" role="group" aria-label={t('ghProject')}>
            {[...Map.groupBy(shown, ({ account }) => account)].map(([account, rows]) => (
              <fieldset key={account.installationId} className="gk-group">
                <legend>{account.account}</legend>
                {rows.map(({ project }) => {
                  const other = owner(project)
                  return (
                    <Radio
                      key={project.repositoryId}
                      name={list}
                      label={project.repo}
                      note={other && t('ghPickUsed', { domain: other.domain })}
                      checked={selected(project)}
                      change={() => choose(project)}
                    />
                  )
                })}
              </fieldset>
            ))}
            {!shown.length && <p className="gk-none">{t(empty ? 'ghNoAccess' : 'ghPickEmpty')}</p>}
          </div>
        )}
      </Paged>
      <fieldset className="gk-ways">
        <legend>{t('ghApproved')}</legend>
        {ways.map(([value, title, hint]) => (
          <ChoiceCard
            key={value}
            name="access"
            title={t(title)}
            description={t(hint)}
            checked={access === value}
            change={() => setAccess(value)}
          />
        ))}
      </fieldset>
      {current && changed && <p className="sub">{t('ghPickLapse')}</p>}
    </Frame>
  )
}

// The secret of the link is in this window and nowhere else.
function Share({ domain, url, close }: { domain: string; url: string; close: () => void }) {
  const { t } = useSessionPage()
  const command = useCommand('repository-link')
  const [copied, copy] = useState(false)
  return (
    <Frame
      title={t('gkLinkTitle', { domain })}
      command={command}
      close={close}
      backLabel={t('gkDone')}
      actions={
        <Button
          variant="primary"
          icon={copied ? 'check' : 'copy'}
          onClick={() =>
            command.run(
              () => navigator.clipboard.writeText(url),
              () => copy(true),
            )
          }
        >
          {t(copied ? 'gkCopied' : 'gkCopy')}
        </Button>
      }
    >
      <p>{t('gkLinkText')}</p>
      <code className="gk-link">{url}</code>
      <p className="sub">{t('gkLinkNote')}</p>
    </Frame>
  )
}

// Creates the link for one website and shows it once.
export function NewLink({ place, close }: { place: Place; close: () => void }) {
  const { t } = useSessionPage()
  const { invite } = useRepositoryCommands(place)
  const command = useCommand('repository-invite')
  const [url, show] = useState<string | null>(null)
  if (url) return <Share domain={place.domain} url={url} close={close} />
  return (
    <Frame
      title={t('gkLinkTitle', { domain: place.domain })}
      command={command}
      close={close}
      back={close}
      actions={
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : 'link'}
          disabled={command.busy}
          onClick={() => command.run(invite, show)}
        >
          {t('gkCreateLink')}
        </Button>
      }
    >
      <p>{t('gkCustomerHint')}</p>
    </Frame>
  )
}

// Two ways to another account: sign in yourself or let the customer share it.
export function Add({
  places,
  from,
  canInvite,
  inviteOnly = false,
  close,
}: {
  // The first one is chosen. Several only in the settings of the organization.
  places: [Place, ...Place[]]
  from?: 'settings' | undefined
  canInvite: boolean
  inviteOnly?: boolean
  close: () => void
}) {
  const { t } = useSessionPage()
  const [way, go] = useState<'me' | 'customer'>('me')
  const [id, aim] = useState<string>(places[0].workspaceId)
  const [url, show] = useState<string | null>(null)
  const place = places.find((row) => row.workspaceId === id) ?? places[0]
  const { authorize, invite } = useRepositoryCommands(place, from)
  const command = useCommand('repository-add')
  if (url) return <Share domain={place.domain} url={url} close={close} />
  const cards = [
    ['me', 'user', 'gkMe', 'gkMeHint'],
    ['customer', 'mail', 'gkCustomer', 'gkCustomerHint'],
  ] as const
  const mine = !inviteOnly && way === 'me'
  return (
    <Frame
      title={t(inviteOnly ? 'gkCreateLink' : canInvite ? 'gkWho' : 'gkAdd')}
      command={command}
      close={close}
      back={close}
      actions={
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : mine ? 'external' : 'link'}
          disabled={command.busy}
          onClick={() =>
            mine ? command.run(() => authorize(true)) : command.run(invite, (link) => show(link))
          }
        >
          {t(mine ? 'ghSetupGo' : 'gkCreateLink')}
        </Button>
      }
    >
      {inviteOnly ? (
        <p>{t('gkCustomerHint')}</p>
      ) : canInvite ? (
        <fieldset className="gk-ways">
          <legend className="sr">{t('gkWho')}</legend>
          {cards.map(([value, icon, title, hint]) => (
            <ChoiceCard
              key={value}
              name="way"
              icon={icon}
              title={t(title)}
              description={t(hint)}
              checked={way === value}
              change={() => go(value)}
            />
          ))}
        </fieldset>
      ) : (
        <p>{t('gkMeHint')}</p>
      )}
      {!mine && places.length > 1 && (
        <div className="field">
          <span>{t('gkFor')}</span>
          <Select
            label={t('gkFor')}
            value={id}
            options={places.map((row) => ({ value: row.workspaceId, label: row.domain }))}
            change={aim}
          />
        </div>
      )}
    </Frame>
  )
}

// No account yet: one sentence and one button.
function Offer({ place, from, taken, canInvite, close }: Part & { taken: boolean; canInvite: boolean }) {
  const { t } = useSessionPage()
  const { authorize } = useRepositoryCommands(place, from)
  const command = useCommand('repository-offer')
  const [customer, ask] = useState(false)
  if (customer) return <NewLink place={place} close={close} />
  return (
    <Frame
      title={t('ghConnectTitle')}
      command={command}
      close={close}
      backLabel={t('ghLater')}
      more={
        canInvite && (
          <Button variant="link" icon="mail" disabled={command.busy} onClick={() => ask(true)}>
            {t('ghOfferCustomer')}
          </Button>
        )
      }
      actions={
        <Button
          variant="primary"
          icon={command.busy ? 'loading' : 'external'}
          disabled={command.busy}
          onClick={() => command.run(() => authorize())}
        >
          {t('ghConnect')}
        </Button>
      }
    >
      {taken && (
        <Notice icon="warning" tone="amber" title={t('ghTaken')} description={t('ghTakenHint')} />
      )}
      <p>{t('ghOfferText', { domain: place.domain })}</p>
    </Frame>
  )
}

// Everything a website needs for its project. With a connection it starts there,
// `choosing` leads straight to the list.
export function RepositoryDialog({
  choosing = false,
  taken = false,
  ...part
}: Part & { choosing?: boolean; taken?: boolean }) {
  const { t } = useSessionPage()
  const { view, place, team, from, close } = part
  const [step, go] = useState<'view' | 'pick' | 'add'>(choosing ? 'pick' : 'view')
  const query = useGithubAccounts(team, view.service === 'ready')
  const picking = step !== 'view' || !view.connection
  if (!picking) return <Connected {...part} change={() => go('pick')} />
  if (view.service !== 'ready') return <SetUp view={view} place={place} from={from} close={close} />
  if (team && (query.isPending || query.isError))
    return (
      <Frame
        title={t('ghPickTitle', { domain: place.domain })}
        command={{ busy: false, error: query.error ?? undefined }}
        close={close}
      >
        {query.isPending && <Notice icon="loading" title={t('ghAsking')} />}
      </Frame>
    )
  const accounts = (query.data?.accounts ?? []).filter(
    ({ state }) => state === 'ready' || state === 'all',
  )
  const canInvite = query.data?.canManage === true
  if (!accounts.length) return <Offer {...part} taken={taken} canInvite={canInvite} />
  if (step === 'add')
    return (
      <Add
        places={[place]}
        from={from}
        canInvite={canInvite}
        close={() => go(choosing || !view.connection ? 'pick' : 'view')}
      />
    )
  return (
    <Pick
      {...part}
      accounts={accounts}
      projects={query.data?.projects ?? []}
      taken={taken}
      add={() => go('add')}
      // The website shows the result, the list in the settings already names it.
      saved={() => (from ? close() : go('view'))}
    />
  )
}

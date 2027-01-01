import './programs.css'
import './program-access.css'
import './program-consent.css'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Cents } from '@crawlfoundry/contracts/access'
import { programOf, type ConnectRequest, type Program } from '@crawlfoundry/contracts/agent/connections'
import { Brand, Button, Dialog, Icon, Loading, Notice, Panel, Select, State } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { EntryLanguage } from './appearance.tsx'
import { limitText } from './connect-parts.tsx'
import type { Shell } from './context.ts'
import { useExpired } from './evidence.tsx'
import type { Feed } from './live.ts'
import type { Translate } from './messages.ts'
import { oauthConsentLink, OAuthConsentPage } from './oauth-consent.tsx'
import { euro } from './order-money-data.ts'
import { connectApi } from './program-api.ts'
import { Changed, isChanged } from './program-command.tsx'
import { agreed, freshChoice, mayAsk, rightsOf, type Choice } from './program-choice.ts'
import { guideOf, makers, programNames } from './program-guide.ts'
import { started } from './program-hint.ts'
import { Wire } from './program-marks.tsx'
import { useAllowing } from './program-allow.tsx'
import { payerText } from './program-budget.tsx'
import { readPayer, type PayerInfo } from './program-money-api.ts'
import {
  everywhere,
  nowhere,
  openSites,
  reached,
  selectionOf,
  treeOf,
  whereText,
  type Client,
  type Reach,
} from './program-reach.ts'
import { ReachDialog, ReachField } from './program-reach-picker.tsx'
import {
  agreement,
  areaList,
  FineRow,
  lifetimeOf,
  longest,
  longestAgreement,
  OpenRow,
  RightsFields,
  rightsFit,
  Steady,
  type RightsProps,
} from './program-rights.tsx'

type Props = {
  shell: Shell
  token: string
  feed: Feed
  session: string
  person: string
  generation: number
  version: number
}

function Frame({
  shell,
  person,
  session,
  feed,
  wide,
  children,
}: Pick<Props, 'shell' | 'person' | 'session' | 'feed'> & { wide?: boolean; children: ReactNode }) {
  const { t } = shell
  return (
    <main className="entry va-entry" id="main" tabIndex={-1}>
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className={'entry-wrap' + (wide ? ' va-wrap' : '')}>
        <Brand />
        {children}
        <p className="sub va-who">
          {t('vaSignedIn', { name: person })}
          <Button
            variant="link"
            onClick={() => {
              // The address stays, so the next sign-in returns to this request.
              api.logout(session).then(feed.restart).catch(feed.fail)
            }}
          >
            {t('vaSwitch')}
          </Button>
        </p>
      </div>
    </main>
  )
}

// A program asks to sign in. Requests with the former read scope keep their own page.
export function ConsentPage(props: Props) {
  const { shell, token, session, generation, version } = props
  const { t } = shell
  const query = useQuery({
    queryKey: ['program-consent', generation, version],
    queryFn: ({ signal }) => connectApi(session).preview(token, signal),
    enabled: !!token,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const code = query.error instanceof RequestError ? query.error.code : undefined
  if (code === 'not_found') return <OAuthConsentPage {...props} />
  const request = query.data
  if (request)
    return (
      <Request
        {...props}
        request={request}
        renew={() => {
          query.refetch().catch(props.feed.fail)
        }}
      />
    )
  return (
    <Frame {...props}>
      <Panel className="login">
        {!token || code === 'detail_expired' ? (
          <Expired t={t} />
        ) : query.isError ? (
          <State
            kind="error"
            title={t(errorLabel(query.error))}
            action={
              <Button
                icon="refresh"
                onClick={() => {
                  query.refetch().catch(props.feed.fail)
                }}
              >
                {t('retry')}
              </Button>
            }
          />
        ) : (
          <Loading label={t('loading')} />
        )}
      </Panel>
    </Frame>
  )
}
const Expired = ({ t }: { t: Translate }) => (
  <State icon="clock" title={t('vaExpired')} description={t('vaExpiredText')} />
)

type Answer = { kind: 'approved' | 'declined'; back: string; where: string }
function Request(props: Props & { request: ConnectRequest; renew: () => void }) {
  const { request, renew, shell, token, session, feed, generation } = props
  const { t } = shell
  const program = programOf(request.clientName, request.redirectUri)
  const name = program.place !== 'foreign' && program.id ? programNames[program.id] : request.clientName
  const expired = useExpired(request.expiresAt)
  // Every organization pays on its own. Without an answer nothing can be allowed in advance.
  const payers = useQuery({
    queryKey: ['program-payers', generation, token],
    queryFn: async ({ signal }) =>
      new Map(
        await Promise.all(
          request.organizations.map(
            async ({ organizationId: id }) =>
              [id as string, await readPayer(session, id, signal)] as const,
          ),
        ),
      ),
    enabled: !request.missing,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [gone, setGone] = useState(false)
  const [answer, setAnswer] = useState<Answer>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  // The program waits at its address, so the person goes back right after the answer.
  async function send(kind: Answer['kind'], where: string, ask: () => Promise<{ redirectTo: string }>) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const { redirectTo } = await ask()
      oauthConsentLink.clear()
      setAnswer({ kind, back: redirectTo, where })
      window.location.assign(redirectTo)
    } catch (failure) {
      if (failure instanceof RequestError && ['detail_expired', 'not_found'].includes(failure.code))
        setGone(true)
      else setError(failure)
      // Clients, websites or the payer changed meanwhile. The page shows them as they are now.
      if (isChanged(failure)) renew()
      setBusy(false)
    }
  }
  const decline = () => {
    send('declined', '', () => api.oauthDecide(session, { request: token, decision: 'deny' })).catch(
      feed.fail,
    )
  }
  if (answer)
    return (
      <Frame {...props}>
        <Panel className="login va-answer">
          <Wire t={t} id={program.id} name={name} state={answer.kind === 'approved' ? 'done' : 'open'} />
          <h1>{t(answer.kind === 'approved' ? 'vaDoneTitle' : 'vaDeclined', { program: name })}</h1>
          <p>
            {t(answer.kind === 'approved' ? 'vaConfirmed' : 'vaDeclinedText', {
              program: name,
              where: answer.where,
            })}
          </p>
          <Button
            variant="primary"
            href={answer.back}
            onClick={() => window.location.assign(answer.back)}
          >
            {t('vaBackTo', { program: name })}
          </Button>
        </Panel>
      </Frame>
    )
  if (gone || expired)
    return (
      <Frame {...props}>
        <Panel className="login">
          <Expired t={t} />
        </Panel>
      </Frame>
    )
  if (request.missing)
    return (
      <Frame {...props}>
        <Panel className="login va-answer">
          <Missing request={request} name={name} t={t} />
          {error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />}
          <Button disabled={busy} onClick={decline}>
            {t('vaBackTo', { program: name })}
          </Button>
        </Panel>
      </Frame>
    )
  if (payers.isPending)
    return (
      <Frame {...props}>
        <Panel className="login">
          <Loading label={t('loading')} />
        </Panel>
      </Frame>
    )
  return (
    <Frame {...props} wide>
      <Decide
        payers={payers.data}
        session={session}
        askAgain={() => {
          payers.refetch().catch(feed.fail)
        }}
        request={request}
        program={program}
        name={name}
        shell={shell}
        busy={busy}
        error={error}
        decline={decline}
        approve={(input, where) => {
          send('approved', where, () =>
            connectApi(session).approve({ ...input, request: token, confirmed: true }),
          ).catch(feed.fail)
        }}
      />
    </Frame>
  )
}

// Nobody here may connect it. The page says what is missing and whom to ask.
function Missing({ request, name, t }: { request: ConnectRequest; name: string; t: Translate }) {
  const texts = {
    owner: ['vaOwnerOnly', 'vaOwnerOnlyText'],
    site: ['vaNoSite', 'vaNoSiteText'],
    customer: ['vaWrongClient', 'vaWrongClientText'],
  } as const
  const [title, text] = texts[request.missing ?? 'owner']
  return (
    <>
      <h1>{t(title)}</h1>
      <p>{t(text, { program: name })}</p>
      {request.missing === 'owner' && (
        <ul className="va-helpers">
          {request.helpers.map((team) => (
            <li key={team.name}>
              {team.owners.length
                ? t('vaAskPeople', { name: team.name, people: team.owners.join(', ') })
                : t('vaAskContact', { name: team.name })}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

type Approval = Omit<Parameters<ReturnType<typeof connectApi>['approve']>[0], 'request' | 'confirmed'>
// Left: where it works, what it may do and how much money. Right: the whole agreement in
// plain words. Every part keeps its room, so nothing ever moves.
function Decide({
  request,
  program,
  name,
  shell,
  busy,
  error,
  approve,
  decline,
  payers,
  session,
  askAgain,
}: {
  request: ConnectRequest
  program: Program
  name: string
  shell: Shell
  busy: boolean
  error: unknown
  approve: (input: Approval, where: string) => void
  decline: () => void
  payers: ReadonlyMap<string, PayerInfo> | undefined
  session: string
  askAgain: () => void
}) {
  const { t, locale } = shell
  const teams = request.organizations.map((team) => ({ team, tree: treeOf(team.customers, team) }))
  const several = teams.length > 1
  const canBuy = !!payers
  const foreign = program.place === 'foreign'
  // Nobody vouches for an unknown program, so nothing is chosen for it.
  const known = !foreign && !!program.id
  // The usual start. An address of one client chooses among its websites.
  const usual = (tree: readonly Client[]): Reach =>
    !known
      ? nowhere
      : request.customerId
        ? { ...nowhere, sites: openSites(tree).map(({ id }) => id) }
        : everywhere
  // What the person chose in the window before, if that is the program that asks now.
  const [hint] = useState(() => {
    const found = started.read()
    const fits = known && !request.customerId && found?.program === guideOf(program.id)
    return fits && teams.some(({ team }) => team.organizationId === found?.organization)
      ? found
      : undefined
  })
  const [chosen, choose] = useState<string | undefined>(
    hint?.organization ?? (several ? undefined : teams[0]?.team.organizationId),
  )
  const { team, tree = [] } = teams.find((o) => o.team.organizationId === chosen) ?? {}
  const [reach, aim] = useState<Reach>(() => hint?.reach ?? usual(tree))
  const [choice, set] = useState<Choice>(() =>
    hint && (canBuy || !hint.choice.budget)
      ? hint.choice
      : freshChoice(!known ? 'view' : canBuy ? 'buy' : 'work'),
  )
  const [technical, showTechnical] = useState(false)
  const [aiming, openReach] = useState(false)
  const rights: RightsProps = { choice, set, name, canBuy, shell }
  const payer = team && payers?.get(team.organizationId)
  // It is the same for every organization of this installation, only the known name differs.
  const consent = [...(payers?.values() ?? [])][0]?.consent ?? null
  const [missing] = useState(consent)
  const allowing = useAllowing(shell, session, askAgain)
  const sites = reached(reach, tree).map(({ id }) => id)
  const ready = reach.everywhere || reach.clients.length > 0 || sites.length > 0
  const amount = choice.budget?.perPeriodCents && limitText(choice.budget.perPeriodCents, locale)
  const names = [
    ...request.organizations.map((o) => o.name),
    ...[...(payers?.values() ?? [])].map((p) => p.payerName),
  ]
  const where = whereText(reach, tree, shell)
  const page = (
    <form
      className="panel va-two"
      onSubmit={(event) => {
        event.preventDefault()
        if (!team || !ready || busy || !rightsFit(choice)) return
        const budget = agreed(choice, payer, sites, locale)
        approve(
          {
            organizationId: team.organizationId,
            label: name.slice(0, 80),
            ...(request.customerId
              ? { customerId: request.customerId, sites }
              : selectionOf(reach, tree)),
            rights: rightsOf(choice),
            lifetimeDays: lifetimeOf(choice.end),
            ...(budget && { budget }),
          },
          where,
        )
      }}
    >
      <div className="va-left">
        <Origin program={program} name={name} t={t} />
        {several && (
          <div className="field">
            <span>{t('vaTeamOf')}</span>
            <Select
              label={t('vaTeamOf')}
              value={chosen ?? ''}
              options={[
                ...(chosen ? [] : [{ value: '', label: t('vaSitePlease') }]),
                ...teams.map(({ team: o }) => ({ value: o.organizationId, label: o.name })),
              ]}
              change={(id) => {
                choose(id)
                aim(usual(teams.find((o) => o.team.organizationId === id)?.tree ?? []))
              }}
            />
          </div>
        )}
        <ReachField
          tree={tree}
          reach={reach}
          shell={shell}
          disabled={!team}
          open={() => openReach(true)}
        />
        <RightsFields {...rights} />
        <div className="va-rows">
          <FineRow {...rights} withEnd />
          <div className="va-row">
            <OpenRow
              title={t('vaTechnical')}
              text={t('vaTechnicalAbout')}
              open={() => showTechnical(true)}
            />
          </div>
        </div>
        {allowing.line(missing, consent, mayAsk(rightsOf(choice)))}
        <p className="sub va-words">
          <Steady spare={longestAgreement(rights, names)}>
            {team ? agreement(rights, payer) : t('vaTeamFirst')}
          </Steady>
        </p>
      </div>
      <div className="va-right">
        <Wire t={t} id={foreign ? null : program.id} name={name} state="open" />
        <h2>{t('vaYouAllow')}</h2>
        <Allowed
          choice={choice}
          program={program}
          where={where}
          longWhere={longest([
            t('vaSumOn', {
              place: `${longest(teams.flatMap((o) => o.tree.map((c) => c.name)))} (${t('vaSites', { count: 88 })})`,
            }),
            t('vaSumExcept', {
              names: longest(teams.flatMap((o) => openSites(o.tree).map(({ domain }) => domain))),
            }),
          ])}
          shell={shell}
        />
        <Sums choice={choice} payer={team ? payer : null} names={names} shell={shell} />
        {isChanged(error) ? (
          <Changed t={t} />
        ) : (
          error !== undefined && <Notice alert tone="red" title={t(errorLabel(error))} />
        )}
        <div className="va-go">
          <Button
            type="submit"
            variant="primary"
            icon={busy ? 'loading' : undefined}
            disabled={busy || !team || !ready || !rightsFit(choice)}
          >
            {!team
              ? t('vaGoTeam')
              : !ready
                ? t('vaGoSite')
                : amount
                  ? t('vaGoBudget', { amount })
                  : t(choice.budget ? 'vaGoAmount' : 'vaGoAllow')}
          </Button>
          <Button disabled={busy} onClick={decline}>
            {t('cancel')}
          </Button>
        </div>
      </div>
      {technical && <Technical request={request} close={() => showTechnical(false)} t={t} />}
    </form>
  )
  return (
    <>
      {page}
      {aiming && (
        <ReachDialog
          title={t('vaWhere', { program: name })}
          tree={tree}
          reach={reach}
          only={request.customerId ? tree[0] : undefined}
          shell={shell}
          take={(next) => {
            aim(next)
            openReach(false)
          }}
          close={() => openReach(false)}
        />
      )}
      {allowing.window}
    </>
  )
}
// Which program asks and where it leads.
function Origin({ program, name, t }: { program: Program; name: string; t: Translate }) {
  const foreign = program.place === 'foreign'
  const known = program.place === 'known'
  return (
    <header className="va-origin" data-place={program.place} role={foreign ? 'alert' : undefined}>
      <Icon name={foreign ? 'warning' : known ? 'link' : 'monitor'} />
      <div>
        <h1>{foreign ? t('vaForeign') : t('vaAskTitle', { program: name })}</h1>
        <p>
          {foreign
            ? t('vaForeignText', { program: name, host: program.host })
            : t(known ? 'vaAskKnown' : 'vaAskComputer', { host: program.host })}
        </p>
      </div>
    </header>
  )
}
// The raw values of the request, for people who want to compare them.
const Technical = ({
  request,
  close,
  t,
}: {
  request: ConnectRequest
  close: () => void
  t: Translate
}) =>
  createPortal(
    <Dialog title={t('vaTechnical')} close={close} closeLabel={t('close')} dismissible>
      <dl className="va-tech">
        <dt>{t('vaTechName')}</dt>
        <dd>
          <bdi>{request.clientName}</bdi>
        </dd>
        <dt>{t('vaTechBack')}</dt>
        <dd>
          <code>{request.redirectUri}</code>
        </dd>
        <dt>{t('vaTechAddress')}</dt>
        <dd>
          <code>{request.resource}</code>
        </dd>
      </dl>
    </Dialog>,
    document.body,
  )

function Line({ no = false, children }: { no?: boolean; children: ReactNode }) {
  return (
    <li data-no={no || undefined}>
      <Icon name={no ? 'close' : 'check'} />
      <span>{children}</span>
    </li>
  )
}
// Yes and no in plain words, following every choice on the page.
function Allowed({
  choice,
  program,
  where,
  longWhere,
  shell: { t, locale },
}: {
  choice: Choice
  program: Program
  where: string
  // The longest place somebody can choose here.
  longWhere: string
  shell: Shell
}) {
  const areas = Object.entries(choice.areas) as [keyof Choice['areas'], string][]
  const off = areas.filter(([, right]) => right === 'off').map(([area]) => area)
  const maker =
    program.place === 'foreign'
      ? t('vaMakerHost', { host: program.host })
      : program.place === 'known' && program.id && makers[program.id]
        ? t('vaMaker', { maker: makers[program.id]! })
        : t('vaMakerProgram')
  return (
    <ul className="va-may">
      <Line>
        <Steady spare={t('vaCanRead', { where: longWhere })}>
          {off.length
            ? t('vaCanReadExcept', {
                where,
                areas:
                  off.length > 2
                    ? t('vaSomeAreas', { count: off.length })
                    : new Intl.ListFormat(locale).format(areaList(t, off)),
              })
            : t('vaCanRead', { where })}
        </Steady>
      </Line>
      <Line>
        <Steady
          spare={longest(
            [
              maker,
              t('vaMakerProgram'),
              ...Object.values(makers).map((name) => t('vaMaker', { maker: name })),
            ].map((name) => t('vaCanQuestionsTeam', { maker: name })),
          )}
        >
          {t(off.includes('team') ? 'vaCanQuestions' : 'vaCanQuestionsTeam', { maker })}
        </Steady>
      </Line>
      <Line no={!areas.some(([, right]) => right === 'write')}>
        <Steady spare={longest([t('vaCanWork'), t('vaCanTrash')])}>
          {t(choice.trash ? 'vaCanTrash' : 'vaCanWork')}
        </Steady>
      </Line>
      <Line no={!choice.budget?.perPeriodCents}>
        <Steady spare={longest([t('vaCanBuy', { amount: limitText(200, locale) }), t('vaCanAsk')])}>
          {choice.budget?.perPeriodCents
            ? t('vaCanBuy', { amount: limitText(choice.budget.perPurchaseCents, locale) })
            : t('vaCanAsk')}
        </Steady>
      </Line>
      <Line no>{t('vaNever')}</Line>
    </ul>
  )
}
function Sums({
  choice: { budget },
  payer,
  names,
  shell: { t, locale },
}: {
  choice: Choice
  // Undefined while this installation sells nothing to programs, null before it is known who pays.
  payer: PayerInfo | null | undefined
  names: readonly string[]
  shell: Shell
}) {
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const [today] = useState(() => Date.now())
  const from = (info: Omit<PayerInfo, 'consent'>) =>
    payerText(t, info) +
    (info.payer === 'supplier'
      ? ', ' + t('vaSumDollars')
      : info.availableCents === null
        ? ''
        : ': ' + euro(info.availableCents, locale))
  return (
    <dl className="va-sum" data-none={!budget?.perPeriodCents || undefined}>
      <div>
        <dt>{t('vaSumPeriod')}</dt>
        <dd>{limitText(budget?.perPeriodCents ?? 0, locale)}</dd>
      </div>
      <div>
        <dt>{t('vaSumTotal', { date: day.format(today + (budget?.days ?? 90) * 86400000) })}</dt>
        <dd>{limitText(budget?.totalCents ?? 0, locale)}</dd>
      </div>
      <div>
        <dt>{t('vaSumPayer')}</dt>
        <dd>
          <Steady
            spare={longest(
              names.flatMap((payerName) => [
                from({ payer: 'supplier', payerName, availableCents: null }),
                from({ payer: 'wallet', payerName, availableCents: Cents.parse(100000) }),
              ]),
            )}
          >
            {payer ? from(payer) : payer === null ? '–' : t('vaSumNobody')}
          </Steady>
        </dd>
      </div>
    </dl>
  )
}

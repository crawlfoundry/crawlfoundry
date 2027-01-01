// The Prompt Explorer asking the models a website has connected itself: own accounts, the balance
// at Crawl Foundry and a model on the own server. They are bought apart from the assistants.
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type {
  Exploration,
  ExplorationQuote,
  LiveVisibilityProvider,
  VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import {
  Button,
  CheckTile,
  Dialog,
  EmptyState,
  GhostGrid,
  GhostList,
  GhostTable,
  Icon,
  Loading,
  Notice,
  Panel,
  Segments,
  SiteMark,
  Table,
  type SymbolName,
} from '@crawlfoundry/ui'
import { SourceDialog } from './admin-connect.tsx'
import { RequestError } from './api.ts'
import { readBrandInput } from './brand-input.ts'
import { draftPlace } from './checks-data.ts'
import { useConnect } from './connect-api.ts'
import { usePage, useSessionPage } from './context.ts'
import { docsLink } from './docs-links.ts'
import { Lead, Price, Website, type Form, type WebsiteChoice } from './domain-check-form.tsx'
import { bareDomain } from './domain-input.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { shortNames } from './model-names.ts'
import { administered, SiteDialog } from './new-site.tsx'
import { euro } from './order-money.tsx'
import {
  modelName,
  mostOf,
  ownOffers,
  useExplorations,
  type OwnOffer,
} from './visibility-explorations.ts'
import { directPayer } from './visibility-payer.ts'
import './own-models.css'

type Question = Pick<Prompt, 'text' | 'brand' | 'market' | 'language'>
type Order = Question & { providers: LiveVisibilityProvider[] }
type Issue = NonNullable<VisibilityState['issue']>
const issues: Record<Issue, Label> = {
  quota: 'visRunQuota',
  balance: 'visRunBalance',
  limit: 'visRunBudgetLimit',
  unresolved: 'visRunUnresolved',
  busy: 'visRunBusy',
}
const totalOf = (quote: ExplorationQuote) =>
  quote.totalMaximumCents + quote.approval.externalMaximumCents

// One purchase has one payer beside models that cost nothing.
function payerOf(offers: readonly OwnOffer[]): Label | null {
  const paid = offers.filter((offer) => offer.paid)
  if (!offers.length) return null
  if (!paid.length) return 'omFromNobody'
  return paid.some((offer) => offer.payer !== 'operator')
    ? 'omFromTeam'
    : directPayer(paid, 'vsOperator')
}
const wayOf = (offer: OwnOffer): Label =>
  !offer.paid
    ? 'omViaServer'
    : offer.via === 'connect'
      ? 'omViaConnect'
      : offer.payer === 'operator'
        ? 'omViaKey'
        : 'omViaTeam'

// What costs nothing starts switched on, otherwise the cheapest one. The rest is a choice.
function firstChoice(offers: readonly OwnOffer[]) {
  const free = offers.filter((offer) => !offer.paid)
  return free.length ? free : [...offers].sort((a, b) => mostOf(a) - mostOf(b)).slice(0, 1)
}

// The models of one website, which of them are asked and the way from a question to its answers.
export function useOwnModels(show: (row: Exploration) => void, waiting?: Exploration['id']) {
  const { client, site } = usePage()
  const queries = useQueryClient()
  const status = useExplorations(1, '', waiting)
  const command = useCommand('own-models')
  const [picked, pick] = useState<readonly string[]>()
  const [order, confirm] = useState<Order>()
  const [asked, setAsked] = useState<string[]>([])
  const [issue, halt] = useState<Issue>()
  const offers = status.data && ownOffers(status.data.offers)
  const chosen = offers
    ? picked
      ? offers.filter((offer) => picked.includes(offer.provider))
      : firstChoice(offers)
    : []
  async function quoteOf(wanted: Order, signal?: AbortSignal) {
    const reply = await client.visibilityRuns({ action: 'explorer-quote', ...wanted }, signal)
    if (reply.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    if (!reply.explorationQuote) throw new RequestError('conflict')
    return reply.explorationQuote
  }
  function send(wanted: Order, agreed?: ExplorationQuote) {
    // Kept for a repeated send after a lost answer, so nothing is ever bought twice.
    let quote = agreed
    confirm(undefined)
    halt(undefined)
    setAsked(
      wanted.providers.flatMap((provider) =>
        (offers ?? []).filter((offer) => offer.provider === provider).map(modelName),
      ),
    )
    command.run(
      async () => {
        quote ??= await quoteOf(wanted)
        // What was free at the click and has a price now needs its own confirmation.
        if (!agreed && totalOf(quote)) return null
        const reply = await client.visibilityRuns({
          action: 'explorer-run',
          ...wanted,
          approval: quote.approval,
          request: quote.approval.request,
          profiles: quote.lines.map((line) => line.profile),
          maximumCents: quote.totalMaximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true,
        })
        if (reply.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return reply
      },
      (reply) => {
        if (!reply) return confirm(wanted)
        if (reply.exploration) show(reply.exploration)
        else halt(reply.issue ?? 'busy')
        for (const key of ['visibility-explorer', 'available', 'feature'])
          queries.invalidateQueries({ queryKey: [key] }).catch(() => undefined)
      },
    )
  }
  return {
    status,
    offers,
    chosen,
    // Who may only read sees the models and their earlier answers.
    mayAsk: status.data?.canBuy === true,
    // Questions already asked to single models.
    any: (status.data?.explorationTotal ?? status.data?.explorations?.length ?? 0) > 0,
    busy: command.pending,
    flip: (provider: string) => {
      const on = chosen.map((offer): string => offer.provider)
      pick(on.includes(provider) ? on.filter((item) => item !== provider) : [...on, provider])
    },
    // A price needs a second look, a free question does not.
    ask: (question: Question, providers = chosen.map((offer) => offer.provider)) => {
      const wanted = { ...question, providers }
      const paid = offers?.some((offer) => offer.paid && providers.includes(offer.provider))
      command.clear()
      if (paid) confirm(wanted)
      else send(wanted)
    },
    dialog: order && (
      <AskDialog
        order={order}
        quoteOf={quoteOf}
        close={() => confirm(undefined)}
        buy={(quote) => send(order, quote)}
      />
    ),
    // Stands where the answers will be.
    below: command.pending ? (
      <Answering models={shortNames(asked)} />
    ) : command.error ? (
      command.problem
    ) : issue ? (
      <Stopped issue={issue} close={() => halt(undefined)} />
    ) : null,
  }
}
export type OwnModels = ReturnType<typeof useOwnModels>

// Who answers a question: the assistants every organization can ask or the models of a website.
export type Asking = {
  own: boolean
  show: (own: boolean) => void
  // Null without a website.
  models: OwnModels | null
}

export function WhoAnswers({ asking, payer }: { asking: Asking; payer: Label | null }) {
  const { t } = useSessionPage()
  const paying = asking.own ? payerOf(asking.models?.chosen ?? []) : payer
  return (
    <div className="om-who">
      <Segments
        label={t('omWho')}
        value={asking.own ? 'own' : 'assistants'}
        change={(who) => asking.show(who === 'own')}
        options={[
          { value: 'assistants', label: t('omAssistants') },
          { value: 'own', label: t('omOwn') },
        ]}
      />
      {paying && (
        <span className="om-payer">
          <Icon name={paying === 'omFromNobody' ? 'monitor' : 'wallet'} />
          {paying !== 'omFromNobody' && <span>{t('ckPayer')}:</span>}
          <strong>{t(paying)}</strong>
        </span>
      )}
    </div>
  )
}

// What the answers are read for: the typed brand, otherwise the one of the website.
function questionOf(form: Form, locale: 'de' | 'en'): Question | null {
  const { draft, sites, websites } = form
  const home = websites?.chosen?.domain
  const text = draft.lead.trim()
  const read = home ? (readBrandInput(draft.brand, sites) ?? readBrandInput(home, sites)) : null
  if (!home || !text || !read || (read.domain && read.domain !== bareDomain(home))) return null
  return { text, brand: read.brand, ...draftPlace('prompt', draft, locale) }
}

// The same field and button as for the assistants, with the price of the chosen models.
export function OwnLead({
  form,
  models,
  primary,
}: {
  form: Form
  models: OwnModels | null
  primary: boolean
}) {
  const { t, locale } = useSessionPage()
  const question = questionOf(form, locale)
  const cents = models?.chosen.reduce((sum, offer) => sum + mostOf(offer), 0) ?? 0
  const word: Label | null = !models
    ? 'omPickSite'
    : !models.chosen.length
      ? 'omPickModel'
      : cents
        ? null
        : 'omFreePrice'
  return (
    <Lead
      form={form}
      submit={() => {
        if (question) models?.ask(question)
      }}
      label="ckAsk"
      primary={primary}
      offer={{
        ready: !!question && !!models?.chosen.length && models.mayAsk && !models.busy,
        price: word ? <span className="dc-price">{t(word)}</span> : <Price cents={cents} />,
      }}
    />
  )
}

export function OwnTiles({
  models,
  websites,
  form,
}: {
  models: OwnModels | null
  websites: WebsiteChoice | undefined
  form: Form
}) {
  const { t, locale } = useSessionPage()
  if (!models) return <ForWebsite websites={websites} form={form} />
  const { status, offers, chosen } = models
  if (status.isError && !offers) return <LoadProblem query={status} />
  if (!offers)
    return (
      <div className="om-wait">
        <Loading label={t('loading')} />
      </div>
    )
  if (!offers.length)
    return (
      <Ways
        connected={() => {
          status.refetch().catch(() => undefined)
        }}
      />
    )
  const short = shortNames(offers.map(modelName))
  return (
    <div className="dc-tiles asked" role="group" aria-label={t('omOwn')}>
      {offers.map((offer, i) => {
        const name = modelName(offer)
        return (
          <CheckTile
            key={offer.provider}
            checked={chosen.includes(offer)}
            name={name}
            short={short[i]}
            price={offer.paid ? t('ckAtMostShort', { price: euro(mostOf(offer), locale) }) : t('omFree')}
            hint={[
              name !== offer.model && offer.model,
              t(wayOf(offer)),
              offer.webSearch && t('omSearches'),
            ]
              .filter(Boolean)
              .join(', ')}
            disabled={models.busy || !models.mayAsk}
            change={() => models.flip(offer.provider)}
          />
        )
      })}
    </div>
  )
}

const Box = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => (
  <div className="om-box">
    <div>
      <strong>{title}</strong>
      <p>{text}</p>
    </div>
    {children && <div className="om-ways">{children}</div>}
  </div>
)

// More websites than this are a list to choose from.
const cards = 8
// Without a website: it is chosen right here and keeps what is already typed.
function ForWebsite({ websites, form }: { websites: WebsiteChoice | undefined; form: Form }) {
  const page = useSessionPage()
  const { t } = page
  const [adding, add] = useState(false)
  const sites = websites?.sites ?? []
  return (
    <Box title={t(sites.length ? 'omForSite' : 'omNoSite')} text={t('omForSiteText')}>
      {sites.length > cards ? (
        <Website form={form} />
      ) : sites.length ? (
        sites.map((site) => (
          <Button
            key={site.workspaceId}
            variant="row"
            onClick={() => websites?.choose(site, form.draft)}
          >
            <SiteMark domain={site.domain} />
            <strong>{site.domain}</strong>
            <Icon name="next" />
          </Button>
        ))
      ) : administered(page).length ? (
        <Button variant="row" icon="plus" onClick={() => add(true)}>
          <strong>{t('addSite')}</strong>
          <Icon name="next" />
        </Button>
      ) : null}
      {adding && <SiteDialog page={page} close={() => add(false)} />}
    </Box>
  )
}

// No model yet. Only who runs the installation can connect one, without leaving the question.
function Ways({ connected }: { connected: () => void }) {
  const { t, data, locale, formerConnect } = useSessionPage()
  const [open, setOpen] = useState<'connect' | 'key'>()
  const connect = useConnect()
  const close = () => {
    setOpen(undefined)
    connected()
  }
  if (!data.directory?.operator) return <Box title={t('omNone')} text={t('omNoneOthers')} />
  const way = (icon: SymbolName, name: Label, text: Label) => (
    <>
      <Icon name={icon} />
      <span>
        <strong>{t(name)}</strong>
        <small>{t(text)}</small>
      </span>
      <Icon name="next" />
    </>
  )
  return (
    <Box title={t('omNone')} text={t('omNoneText')}>
      {connect.view && !formerConnect && (
        <Button variant="row" onClick={() => setOpen('connect')}>
          {way('link', 'omViaConnect', 'omWayConnect')}
        </Button>
      )}
      <Button variant="row" onClick={() => setOpen('key')}>
        {way('plug', 'omViaKey', 'omWayKey')}
      </Button>
      <a className="btn row" href={docsLink('localModel', locale)} target="_blank" rel="noreferrer">
        {way('monitor', 'omViaServer', 'omWayServer')}
      </a>
      {open === 'connect' && <SourceDialog connect={connect} area="answers" close={close} />}
      {open === 'key' && <ProviderSetUp kind="openrouter" close={close} />}
    </Box>
  )
}

export function OwnLocked() {
  const { t } = usePage()
  const { ask } = useLocked(true)
  return <EmptyState tool state="locked" backdrop={<Shape />} title={t('ckLocked')} ask={ask} />
}

function Shape({ models = [] }: { models?: string[] }) {
  const { t } = useSessionPage()
  return (
    <GhostGrid columns="2fr 1fr">
      <GhostTable label={t('ckGhostAnswers')} columns={[t('tpBrand'), ...models.slice(0, 3)]} />
      <GhostList label={t('ckGhostSources')} />
    </GhostGrid>
  )
}

function Answering({ models }: { models: string[] }) {
  const { t } = useSessionPage()
  return (
    <EmptyState
      tool
      state="running"
      backdrop={<Shape models={models} />}
      title={t('omAnswering', { count: models.length })}
      note={t('omSoon')}
    />
  )
}

function Stopped({ issue, close }: { issue: Issue; close: () => void }) {
  const { t, site, go } = usePage()
  return (
    <Panel>
      <Notice
        alert
        tone="amber"
        icon={issue === 'balance' ? 'wallet' : 'warning'}
        title={t(issues[issue])}
        action={
          issue === 'balance' ? (
            <Button icon="wallet" onClick={() => go('/org/guthaben', { org: site.organizationId })}>
              {t('ckTopUp')}
            </Button>
          ) : (
            <Button onClick={close}>{t('close')}</Button>
          )
        }
      />
    </Panel>
  )
}

// The last step before money leaves: every model with its price, one sum, one button.
function AskDialog({
  order,
  quoteOf,
  close,
  buy,
}: {
  order: Order
  quoteOf: (order: Order, signal?: AbortSignal) => Promise<ExplorationQuote>
  close: () => void
  buy: (quote: ExplorationQuote) => void
}) {
  const { t, site, generation } = usePage()
  const query = useQuery({
    queryKey: ['own-models-price', generation, site.workspaceId, site.accessRevision, order],
    queryFn: ({ signal }) => quoteOf(order, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  })
  return (
    <Dialog title={t('ckAskTitle')} close={close} closeLabel={t('close')}>
      <div className="dc-dialog">
        {query.isError ? (
          <LoadProblem query={query} />
        ) : !query.data || query.isFetching ? (
          <Loading label={t('loading')} />
        ) : (
          <Offer
            quote={query.data}
            close={close}
            buy={buy}
            renew={() => {
              query.refetch().catch(() => undefined)
            }}
          />
        )}
      </div>
    </Dialog>
  )
}

function Offer({
  quote,
  close,
  buy,
  renew,
}: {
  quote: ExplorationQuote
  close: () => void
  buy: (quote: ExplorationQuote) => void
  renew: () => void
}) {
  const { t, locale, site, go } = usePage()
  const expired = useExpired(quote.approval.expiresAt)
  const lines = ownOffers(quote.lines)
  const names = shortNames(lines.map(modelName))
  const total = totalOf(quote)
  const wallet = quote.totalMaximumCents > 0
  const missing = wallet ? Math.max(0, total - quote.availableCents) : 0
  const short = !quote.affordable && !missing
  const payer = payerOf(lines)
  const sums: [string, string, string?][] = [
    ...(payer ? [[t('ckPayer'), t(payer)] as [string, string]] : []),
    [
      t('ckValidUntil'),
      new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(quote.approval.expiresAt),
    ],
    ...(wallet
      ? [
          [
            t('ckBalance', { name: site.organization }),
            euro(quote.availableCents, locale),
            missing ? 'tl-bad' : '',
          ] as [string, string, string],
        ]
      : []),
    ...(quote.limitRemainingCents === null
      ? []
      : [
          [t('omLimitLeft'), euro(quote.limitRemainingCents, locale), short ? 'tl-bad' : ''] as [
            string,
            string,
            string,
          ],
        ]),
  ]
  return (
    <>
      <p>
        <bdi>{quote.text}</bdi>
      </p>
      <div className="dc-table">
        <Table caption={t('ckAskTitle')}>
          <thead>
            <tr>
              <th>{t('ckPart')}</th>
              <th>{t('ckQuantity')}</th>
              <th className="num">{t('ckMaximum')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((offer, i) => (
              <tr key={offer.provider}>
                <td className="om-model">
                  <bdi>{names[i]}</bdi>
                  <span className="sub">
                    {[names[i] !== offer.model && offer.model, t(wayOf(offer))]
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                </td>
                <td>{t('ckOnce')}</td>
                <td className="num">{offer.paid ? euro(mostOf(offer), locale) : t('omFree')}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      <dl className="dc-sum">
        <div className="big">
          <dt>{t('ckSum')}</dt>
          <dd>{euro(total, locale)}</dd>
        </div>
        {sums.map(([name, value, tone]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className={tone ?? ''}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="sub">{t(wallet || payer !== 'vsOperator' ? 'kvOnlyDelivered' : 'omBilledDirect')}</p>
      {(missing > 0 || short) && (
        <p role="alert" className="tl-bad">
          {missing ? t('ckMissing', { price: euro(missing, locale) }) : t('visRunBudgetLimit')}
        </p>
      )}
      <div className="dc-actions">
        <Button onClick={close}>{t('cancel')}</Button>
        {missing > 0 ? (
          <Button
            variant="primary"
            icon="wallet"
            onClick={() => go('/org/guthaben', { org: site.organizationId })}
          >
            {t('ckTopUp')}
          </Button>
        ) : expired ? (
          <Button variant="primary" onClick={renew}>
            {t('ckRenew')}
          </Button>
        ) : (
          <Button
            review={quote.totalMaximumCents}
            variant="primary"
            disabled={!quote.affordable}
            onClick={() => buy(quote)}
          >
            {t('omConfirm', { price: euro(total, locale) })}
          </Button>
        )}
      </div>
    </>
  )
}

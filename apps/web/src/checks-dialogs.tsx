import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { aiEngines } from '@crawlfoundry/contracts/ai-tools'
import {
  partCents,
  roundUp,
  type CheckAdopted,
  type CheckEntry,
  type CheckOffer,
  type CheckRequest,
  type CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, ChoiceCard, Dialog, Loading, Select, Table } from '@crawlfoundry/ui'
import { ConnectTopUp } from './admin-connect.tsx'
import { api } from './api.ts'
import { adoptCheck } from './checks-api.ts'
import { leadOf, linkAmounts, longerLists, partAmount, partLabel, payerLabel } from './checks-data.ts'
import { useChecksApi } from './checks-query.ts'
import { competitorPoolApi } from './competitor-pool-api.ts'
import { useSessionPage } from './context.ts'
import { bareDomain } from './domain-input.ts'
import { useExpired, LoadProblem, ProblemReference } from './evidence.tsx'
import { RequestError } from './api.ts'
import { useCommand } from './feature-state.tsx'
import { administered, SiteDialog } from './new-site.tsx'
import { euro } from './order-money.tsx'
import { Paged } from './paged.tsx'
import { useEngineName } from './tools-parts.tsx'
import { useBinned } from './trash-api.ts'

export const day = (date: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(date))

export function usePartName() {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  return (id: string) => {
    const label = partLabel(id)
    const engine = aiEngines.find((name) => name === id)
    return label ? t(label) : engine ? engineName(engine) : id
  }
}

// The questions are bought already, but this search has to wait or may not use them.
function HeldCheck({
  held,
  view,
  close,
}: {
  held: Extract<CheckOffer, { state: 'held' }>
  view: (number: number) => void
  close: () => void
}) {
  const { t } = useSessionPage()
  const { number, reason } = held
  return (
    <>
      <p>{t(reason === 'running' ? 'ckHeldRunning' : 'ckHeldShared')}</p>
      <div className="dc-actions">
        <Button onClick={close}>{t('close')}</Button>
        {number !== undefined && (
          <Button variant="primary" icon="right" onClick={() => view(number)}>
            {t('ckToCheck')}
          </Button>
        )}
      </div>
    </>
  )
}

function ExistingCheck({
  current,
  again,
  show,
  search,
}: {
  current: Extract<CheckOffer, { state: 'current' }>
  again: (() => void) | undefined
  show: (number: number) => void
  // Asked for a search of questions, which has them now.
  search: boolean
}) {
  const { t, locale } = useSessionPage()
  if (search)
    return (
      <>
        <p>{t(current.running ? 'ckAlreadyRunning' : 'ckForSearch')}</p>
        <div className="dc-actions">
          <Button variant="primary" onClick={() => show(current.number)}>
            {t('close')}
          </Button>
        </div>
      </>
    )
  return (
    <>
      <div>
        <strong>
          {current.running ? t('ckAlreadyRunning') : t('ckCurrent', { date: day(current.day, locale) })}
        </strong>
        {!current.running && <p className="sub">{t('ckCurrentHint')}</p>}
      </div>
      <div className="dc-actions">
        {again && <Button onClick={again}>{t('ckBuyFresh')}</Button>}
        <Button variant="primary" onClick={() => show(current.number)}>
          {t('ckOpenFree')}
        </Button>
      </div>
    </>
  )
}

function fundsOf(offer: Extract<CheckOffer, { state: 'offer' }> | undefined, terms: CheckTerms) {
  const available = offer?.quote.availableCents ?? terms.availableCents
  const wallet = offer?.payer === 'wallet'
  const linked = offer?.payer === 'connect'
  const missing =
    offer && (wallet || linked) && available !== null ? Math.max(0, offer.cents - available) : 0
  const short = offer?.payer === 'operator' && !offer.quote.affordable
  return { available, wallet, linked, missing, short }
}

// The last step before money leaves: every part with its price, one sum, one button.
// Opening it asks the server for a price that stays valid for five minutes.
export function OfferDialog({
  title,
  request,
  team,
  terms,
  client,
  open,
  close,
  children,
}: {
  title: string
  request: CheckRequest
  team: Organization
  terms: CheckTerms
  // The name of the client the check is for.
  client?: string | undefined
  // Shows the check of this number, a stored one or the one just bought.
  open: (number: number) => void
  close: () => void
  children?: ReactNode
}) {
  const { t, locale, go, generation, data } = useSessionPage()
  const service = useChecksApi(team)
  const partName = usePartName()
  const command = useCommand('check-buy')
  const queries = useQueryClient()
  const [again, setAgain] = useState(false)
  const wanted: CheckRequest = again ? { ...request, fresh: true } : request
  const query = useQuery({
    queryKey: ['check-offer', generation, team.organizationId, team.accessRevision, wanted],
    queryFn: ({ signal }) => service.offer(wanted, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  })
  const offer = query.data?.state === 'offer' ? query.data : undefined
  const expired = useExpired(offer?.quote.expiresAt ?? Number.MAX_SAFE_INTEGER)
  const show = (number: number) => {
    close()
    open(number)
  }
  const dismiss = () => {
    if (!command.pending) close()
  }
  const { available, wallet, linked, missing, short } = fundsOf(offer, terms)
  const { check } = request
  const search = check.kind === 'mentions' && check.research !== undefined
  function offerSummary(offer: Extract<CheckOffer, { state: 'offer' }>) {
    return (
      <>
        <dl className="dc-sum">
          <div className="big">
            <dt>{t('ckSum')}</dt>
            <dd>{euro(offer.cents, locale)}</dd>
          </div>
          <div>
            <dt>{t(linked ? 'ckPayer' : payerLabel(offer.payer))}</dt>
            <dd>{linked ? t('cnName') : team.name}</dd>
          </div>
          {client && (
            <div>
              <dt>{t('siteCustomer')}</dt>
              <dd>{client}</dd>
            </div>
          )}
          {offer.free.length > 0 && (
            <div>
              <dt>{t('ckReused')}</dt>
              <dd>{offer.free.map((part) => partName(part.id)).join(', ')}</dd>
            </div>
          )}
          <div>
            <dt>{t('ckValidUntil')}</dt>
            <dd>
              {new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(offer.quote.expiresAt)}
            </dd>
          </div>
          {available !== null && (
            <div>
              <dt>
                {linked
                  ? t('cnBalanceAt')
                  : wallet
                    ? t('ckBalance', { name: team.name })
                    : t('ckLimitLeft')}
              </dt>
              <dd className={missing || short ? 'tl-bad' : ''}>{euro(available, locale)}</dd>
            </div>
          )}
        </dl>
        <p className="sub">
          {terms.simulated
            ? t('ckSimulated')
            : linked
              ? t('ckConnectPays', { percent: offer.markupPercent! })
              : t(wallet ? 'ckBilled' : 'ckOperatorPays')}
        </p>
        {offer.emptyCents !== undefined && (
          <p className="sub">
            {offer.emptyCents
              ? t('kdEmptyCost', { price: euro(offer.emptyCents, locale) })
              : t('kdEmptyFree')}
          </p>
        )}
        {missing > 0 && (
          <p role="alert" className="tl-bad">
            {t('ckMissing', { price: euro(missing, locale) })}
          </p>
        )}
        {short && (
          <p role="alert" className="tl-bad">
            {t('ckLimitShort')}
          </p>
        )}
        {offer.quote.blocked !== null && (
          <p role="alert" className="tl-bad">
            {t('ckClosedNote')}
          </p>
        )}
      </>
    )
  }

  const smaller = [query.error, command.error].find(
    (error) => error instanceof RequestError && error.reason === 'already_running',
  )
  const nothing = query.error instanceof RequestError && query.error.code === 'conflict'
  return (
    <Dialog title={title} close={dismiss} closeLabel={t('close')}>
      <div className="dc-dialog">
        {children}
        {smaller ? (
          <div role="alert">
            <p>{t('ckSmallerRunning')}</p>
            <ProblemReference error={smaller} />
            <Button onClick={dismiss}>{t('close')}</Button>
          </div>
        ) : nothing ? (
          <p className="sub">{t('ckNothing')}</p>
        ) : query.isError ? (
          <LoadProblem query={query} />
        ) : !query.data || query.isFetching ? (
          <Loading label={t('loading')} />
        ) : query.data.state === 'current' ? (
          <ExistingCheck
            current={query.data}
            again={request.extends ? undefined : () => setAgain(true)}
            show={show}
            search={search}
          />
        ) : query.data.state === 'held' ? (
          <HeldCheck
            held={query.data}
            close={dismiss}
            view={(number) => {
              const site = request.site && { site: request.site }
              go('/tools', { org: team.organizationId, ...site, check: number })
            }}
          />
        ) : (
          offer && (
            <>
              <Paged items={offer.lines} most={8}>
                {(shown) => (
                  <div className="dc-table">
                    <Table caption={title}>
                      <thead>
                        <tr>
                          <th>{t('ckPart')}</th>
                          <th>{t('ckQuantity')}</th>
                          <th className="num">{t('ckMaximum')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((line) => (
                          <tr key={line.id}>
                            <td>{partName(line.id)}</td>
                            <td>{t(...partAmount(line.id, line.rows))}</td>
                            <td className="num">{euro(line.cents, locale)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                )}
              </Paged>
              {offerSummary(offer)}
              {command.problem}
              <div className="dc-actions">
                <Button onClick={dismiss}>{t(missing || short ? 'ckSmaller' : 'cancel')}</Button>
                {missing && linked && data.directory?.operator ? (
                  <ConnectTopUp />
                ) : missing && wallet ? (
                  <Button
                    variant="primary"
                    icon="wallet"
                    onClick={() => go('/org/guthaben', { org: team.organizationId })}
                  >
                    {t('ckTopUp')}
                  </Button>
                ) : expired || (command.error && !command.pending) ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      command.clear()
                      query.refetch().catch(() => undefined)
                    }}
                  >
                    {t('ckRenew')}
                  </Button>
                ) : (
                  <Button
                    review={offer.quote.id}
                    variant="primary"
                    icon={command.pending ? 'loading' : undefined}
                    disabled={
                      command.pending ||
                      !!missing ||
                      !offer.quote.affordable ||
                      offer.quote.blocked !== null
                    }
                    onClick={() => {
                      const { id, maximumCents, priceVersion } = offer.quote
                      command.run(
                        () => service.buy({ id, maximumCents, priceVersion }),
                        ({ number }) => {
                          // More of a check that is open already keeps its address.
                          queries.invalidateQueries({ queryKey: ['checks'] }).catch(() => undefined)
                          if (number) show(number)
                          else close()
                        },
                      )
                    }}
                  >
                    {t('ckConfirm', { price: euro(offer.cents, locale) })}
                  </Button>
                )}
              </div>
            </>
          )
        )}
      </div>
    </Dialog>
  )
}

// A longer list of the same links. What is there stays and costs nothing.
export function MoreDialog({
  entry,
  team,
  terms,
  open,
  close,
}: {
  entry: CheckEntry
  team: Organization
  terms: CheckTerms
  open: (number: number) => void
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  const lists = longerLists(entry)
  const have = Math.min(...lists.map((module) => entry.modules![module]!.rows))
  const options = linkAmounts.filter((amount) => amount > have)
  const [amount, setAmount] = useState<number>(options[0] ?? linkAmounts[0])
  if (!entry.domain || !lists.length) return null
  const label = lists.length === 2 ? 'ckUpToBoth' : lists[0] === 'links' ? 'ckUpTo' : 'ckUpToDomains'
  const modules = lists.map((module) => ({ module, rows: amount }))
  const cost = (rows: number) =>
    roundUp(
      lists.reduce((sum, module) => {
        const held = entry.modules?.[module]
        const rest = Math.max(0, Math.min(rows, held?.total ?? rows) - (held?.rows ?? 0))
        return sum + partCents(terms.prices, module, rest, held?.next)
      }, 0),
    )
  return (
    <OfferDialog
      title={t('ckMore')}
      team={team}
      terms={terms}
      open={open}
      close={close}
      request={{
        check: { kind: 'links', domain: entry.domain, modules },
        extends: entry.number,
      }}
    >
      <fieldset className="dc-choices">
        <legend className="sr">{t('ckAmount')}</legend>
        {options.map((rows) => (
          <ChoiceCard
            key={rows}
            name="amount"
            title={t(label, { count: rows.toLocaleString(locale) })}
            description={t('ckAtMost', { price: euro(cost(rows), locale) })}
            checked={rows === amount}
            change={() => setAmount(rows)}
          />
        ))}
      </fieldset>
    </OfferDialog>
  )
}

export function RemoveDialog({
  entry,
  team,
  close,
  removed,
}: {
  entry: CheckEntry
  team: Organization
  close: () => void
  removed: () => void
}) {
  const { t } = useSessionPage()
  const service = useChecksApi(team)
  const command = useCommand('check-remove')
  const binned = useBinned()
  return (
    <Dialog
      title={t('ckRemove')}
      close={() => {
        if (!command.pending) close()
      }}
      closeLabel={t('close')}
    >
      <div className="dc-dialog">
        <p>{t('ckTrashAsk', { name: leadOf(entry), team: team.name })}</p>
        {command.problem}
        <div className="dc-actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon="trash"
            disabled={command.pending}
            onClick={() =>
              command.run(
                () => service.remove(entry.number),
                () => {
                  binned({
                    kind: entry.kind === 'links' ? 'backlinks.check' : 'ai_visibility.check',
                    items: [String(entry.number)],
                    name: leadOf(entry),
                    at: { org: team.organizationId },
                  })
                  removed()
                },
              )
            }
          >
            {t('ckTrash')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// Takes the domain along: as a competitor, into a website that exists or as a new one.
// The lists of a link check come with it, so nothing is bought twice.
type Way = 'rival' | 'own' | 'new'
export function useAdoption(entry: CheckEntry, team: Organization) {
  const page = useSessionPage()
  const name = entry.domain && bareDomain(entry.domain)
  const mine = page.data.sites.filter((s) => s.organizationId === team.organizationId && s.canStart)
  const own = mine.find((s) => bareDomain(s.domain) === name)
  const rivals = mine.filter((s) => s !== own && s.modules?.includes('competition'))
  const mayAdd = !own && administered(page).some((org) => org.organizationId === team.organizationId)
  // Only the lists of a link check can move into a website that exists.
  const copies = entry.kind === 'links' && own?.modules?.includes('backlinks')
  const ways: Way[] = [
    ...(!own && rivals.length ? ['rival' as const] : []),
    ...(copies ? ['own' as const] : []),
    ...(mayAdd ? ['new' as const] : []),
  ]
  return { own, rivals, ways: name && entry.kind !== 'prompt' ? ways : [] }
}
// What stayed behind. Lost links always do, the dialog says so before.
const missingText = {
  erased: 'ckAdoptErased',
  expired: 'ckAdoptExpired',
  unproven: 'ckAdoptUnproven',
} as const
type Missing = { module: string; reason: keyof typeof missingText; rows: number }[]
export const missingOf = (taken: CheckAdopted | undefined): Missing =>
  (taken?.missing ?? []).flatMap(({ module, reason, rows }) =>
    reason === 'lost' ? [] : [{ module, reason, rows }],
  )

// Missing null: the website exists, but taking over the lists failed as a whole.
type MissingResult = { missing: Missing | null; go: () => void }
export function MissingDialog(props: MissingResult) {
  const { t } = useSessionPage()
  return (
    <Dialog title={t('ckAdoptMissing')} close={props.go} closeLabel={t('close')} settled>
      <MissingNotice {...props} />
    </Dialog>
  )
}

function MissingNotice({ missing, go }: MissingResult) {
  const { t, locale } = useSessionPage()
  const partName = usePartName()
  return (
    <div className="dc-dialog">
      <p className="sub" role="status">
        {t(missing ? 'ckAdoptMissingText' : 'ckAdoptFailed')}
      </p>
      {missing && (
        <div className="dc-table">
          <Table caption={t('ckAdoptMissing')}>
            <thead>
              <tr>
                <th>{t('ckPart')}</th>
                <th className="num">{t('ckAdoptRows')}</th>
              </tr>
            </thead>
            <tbody>
              {missing.map(({ module, reason, rows }) => (
                <tr key={module + reason}>
                  <td>
                    {partName(module)}
                    <div className="sub">{t(missingText[reason])}</div>
                  </td>
                  <td className="num">{rows.toLocaleString(locale)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <div className="dc-actions">
        <Button variant="primary" onClick={go}>
          {t('ckAdoptGo')}
        </Button>
      </div>
    </div>
  )
}

export function AdoptDialog({
  entry,
  domain,
  team,
  stored,
  close,
}: {
  entry: CheckEntry
  domain: string
  team: Organization
  // The lists themselves are still there. After 183 days only their figures are.
  stored: boolean
  close: () => void
}) {
  const page = useSessionPage()
  const { t, data, openSite } = page
  const { session } = data.identity
  const { own, rivals, ways } = useAdoption(entry, team)
  const command = useCommand('check-adopt')
  const [way, setWay] = useState<Way | undefined>(ways[0])
  const [chosen, choose] = useState<string>(rivals[0]?.workspaceId ?? '')
  const [adding, add] = useState(false)
  const [left, setLeft] = useState<MissingResult>()
  const links = entry.kind === 'links'
  const site = rivals.find((s) => s.workspaceId === chosen)
  const texts = {
    rival: ['ckAdoptRival', 'ckAdoptRivalHint', 'ckAdoptSaveRival', 'compare'],
    own: ['ckAdoptOwn', 'ckAdoptOwnHint', 'ckAdoptSaveOwn', 'globe'],
    new: ['ckAdoptNew', 'ckAdoptNewHint', 'ckAdoptSaveNew', 'plus'],
  } as const
  // The website opens at once, or after the person has read what is missing.
  const finish = (taken: CheckAdopted | undefined, go: () => void) => {
    const missing = missingOf(taken)
    if (missing.length) setLeft({ missing, go })
    else go()
  }
  const result = left && {
    title: t('ckAdoptMissing'),
    content: <MissingNotice {...left} />,
    close: left.go,
  }
  if (adding)
    return (
      <SiteDialog
        page={page}
        result={result}
        organizationId={team.organizationId}
        fixed
        domain={domain}
        {...(links && {
          // The new website has its own access mark, which only a fresh list knows.
          added: async (workspaceId) => {
            const take = async () => {
              const fresh = await api.dashboard(new AbortController().signal)
              const made = fresh.sites.find((s) => s.workspaceId === workspaceId)
              return made?.modules?.includes('backlinks')
                ? missingOf(await adoptCheck(session, made, entry.number))
                : []
            }
            const missing = await take().catch(() => null)
            if (!missing || missing.length)
              await new Promise<void>((go) => {
                setLeft({ missing, go })
              })
          },
        })}
        close={close}
      />
    )
  if (result)
    return (
      <Dialog title={result.title} close={result.close} closeLabel={t('close')} settled>
        {result.content}
      </Dialog>
    )
  const save = () => {
    if (way === 'new') return add(true)
    if (way === 'own' && own)
      return command.run(
        () => adoptCheck(session, own, entry.number),
        (taken) => finish(taken, () => openSite(own, '/backlinks')),
      )
    if (site)
      command.run(
        async () => {
          await competitorPoolApi(session, site).change({ domain, state: 'confirmed' })
          return links && site.modules?.includes('backlinks')
            ? adoptCheck(session, site, entry.number)
            : undefined
        },
        (taken) => finish(taken, () => openSite(site, '/domains')),
      )
  }
  return (
    <Dialog
      title={t('ckAdoptTitle', { name: domain })}
      close={() => {
        if (!command.pending) close()
      }}
      closeLabel={t('close')}
    >
      <div className="dc-dialog">
        <fieldset className="dc-choices">
          <legend className="sr">{t('ckAdoptAs')}</legend>
          {ways.map((id) => (
            <ChoiceCard
              key={id}
              name="adopt"
              icon={texts[id][3]}
              title={t(texts[id][0])}
              description={t(texts[id][1], { name: domain })}
              checked={way === id}
              change={() => setWay(id)}
            />
          ))}
        </fieldset>
        {way === 'rival' && rivals.length > 1 && (
          <div className="dc-label">
            <span aria-hidden="true">{t('ckRivalOf')}</span>
            <Select
              label={t('ckRivalOf')}
              value={chosen}
              options={rivals.map((s) => ({ value: s.workspaceId, label: s.domain }))}
              change={choose}
            />
          </div>
        )}
        {links &&
          stored &&
          (way === 'new' || (way === 'own' ? own : site)?.modules?.includes('backlinks')) && (
            <p className="sub">
              {t('ckAdoptFree')}
              {entry.modules?.lostLinks && ' ' + t('ckAdoptLost')}
            </p>
          )}
        {command.problem}
        <div className="dc-actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={command.pending ? 'loading' : undefined}
            disabled={command.pending || !way}
            onClick={save}
          >
            {t(way ? texts[way][2] : 'ckAdopt')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

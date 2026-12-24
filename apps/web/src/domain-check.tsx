import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { aiEngines, type AiEngine } from '@crawlfoundry/contracts/ai-tools'
import {
  CheckRequest,
  partCents,
  placeKey,
  placeOf,
  roundUp,
  type CheckEntry,
  type CheckKind,
  type CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  Button,
  CheckTile,
  Dialog,
  EmptyState,
  Field,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  GhostRing,
  GhostTable,
  Loading,
  Notice,
  Pager,
  Panel,
  Select,
  Table,
} from '@crawlfoundry/ui'
import { AccessRequestDialog } from './access-request-dialog.tsx'
import { useAccessRequest } from './access-request.ts'
import { SourceDialog } from './admin-connect.tsx'
import {
  brandOf,
  checkPlaces,
  checkTeams,
  payerLabel,
  draftOf,
  draftPlace,
  emptyDraft,
  engineCents,
  estimate,
  leadOf,
  linkAmounts,
  linkPartCents,
  linkParts,
  placeLabel,
  placeName,
  progressOf,
  reasonLabel,
  requestOf,
  scopeOf,
  valueOf,
  type Draft,
  type LinkPart,
} from './checks-data.ts'
import {
  AdoptDialog,
  day,
  MoreDialog,
  OfferDialog,
  RemoveDialog,
  useAdoption,
  usePartName,
} from './checks-dialogs.tsx'
import {
  useCheckEntry,
  useCheckList,
  useCheckResult,
  useChecksApi,
  useBuyer,
  useCheckTerms,
} from './checks-query.ts'
import { useConnect } from './connect-api.ts'
import { useSessionPage, type Search } from './context.ts'
import type { KnownSite } from './brand-input.ts'
import { CheckResultView } from './domain-check-result.tsx'
import { DomainAnswer } from './domain-field.tsx'
import { foundDomain } from './domain-input.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { ProviderSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { PromptTracking } from './prompt-tracking.tsx'
import { SiteField } from './site-field.tsx'
import { useEngineName } from './tools-parts.tsx'

export const checkTabs = {
  mentions: 'checker',
  brand: 'check',
  prompt: 'prompts',
  links: 'links',
} as const satisfies Record<CheckKind, NonNullable<Search['tool']>>

const leads: Record<CheckKind, { label: Label; hint: Label; empty: Label; value: Label }> = {
  links: { label: 'blDomain', hint: 'ckDomainHint', empty: 'ckEmptyLinks', value: 'ckValueLinks' },
  mentions: {
    label: 'blDomain',
    hint: 'ckDomainHint',
    empty: 'ckEmptyMentions',
    value: 'ckValueMentions',
  },
  brand: {
    label: 'tlBrandOrSite',
    hint: 'tlBrandOrSite',
    empty: 'ckEmptyBrand',
    value: 'ckValueBrand',
  },
  prompt: {
    label: 'ckQuestion',
    hint: 'ckQuestionHint',
    empty: 'ckEmptyPrompt',
    value: 'ckValuePrompt',
  },
}

function useBackdrop(kind: CheckKind): ReactNode {
  const { t } = useSessionPage()
  const engineName = useEngineName()
  switch (kind) {
    case 'links':
      return (
        <>
          <GhostKpis
            labels={[
              t('ckGhostStrength'),
              t('ckGhostDomains'),
              t('ckGhostLinks'),
              t('ckGhostSuspicious'),
            ]}
          />
          <GhostGrid columns="2fr 1fr">
            <GhostChart label={t('ckGhostGrowth')} />
            <GhostList label={t('ckGhostAnchors')} />
          </GhostGrid>
          <GhostTable
            label={t('ckGhostDomains')}
            columns={[t('blDomain'), t('ckValueLinks'), t('ckGhostLinks'), t('ckGhostAnchor')]}
          />
        </>
      )
    case 'mentions':
      return (
        <>
          <GhostGrid columns="1fr 1fr">
            <GhostList label={t('ckGhostQuestions')} />
            <GhostList label={t('ckGhostCited')} />
          </GhostGrid>
          <GhostTable
            label={t('ckGhostAnswers')}
            columns={[t('ckQuestion'), t('ckGhostVolume'), t('ckValueMentions')]}
          />
        </>
      )
    case 'brand':
      return (
        <>
          <GhostGrid columns="1fr 2fr">
            <GhostRing label={t('ckGhostImage')} />
            <GhostTable
              label={t('ckGhostAnswers')}
              columns={[t('ckQuestion'), ...aiEngines.slice(0, 3).map((engine) => engineName(engine))]}
            />
          </GhostGrid>
          <GhostGrid columns="1fr 1fr">
            <GhostList label={t('ckGhostPraise')} />
            <GhostList label={t('ckGhostWrong')} />
          </GhostGrid>
        </>
      )
    case 'prompt':
      return (
        <>
          <GhostGrid columns="2fr 1fr">
            <GhostTable
              label={t('ckGhostAnswers')}
              columns={aiEngines.slice(0, 3).map((engine) => engineName(engine))}
            />
            <GhostList label={t('ckGhostBrands')} />
          </GhostGrid>
          <GhostList label={t('ckGhostSources')} />
        </>
      )
  }
}

const Labeled = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="dc-label">
    <span aria-hidden="true">{name}</span>
    {children}
  </div>
)
function Price({ cents }: { cents: number }) {
  const { t, locale } = useSessionPage()
  const price = euro(cents, locale)
  return (
    <span className="dc-price">
      <span className="dc-long">{t('ckAtMost', { price })}</span>
      <span className="dc-short" aria-hidden="true">
        {t('ckAtMostShort', { price })}
      </span>
    </span>
  )
}
// Where the checks stand: all of an organization under Tools or those of one website.
type Area = {
  site: WorkspaceOverview | null
  route: '/tools' | '/ki/explorer'
  query: (number: number) => Search
  open: (number: number) => void
  back: () => void
}
// The websites of the paying organization come first in every field.
function useOwnSites(team: Organization): KnownSite[] {
  const { data } = useSessionPage()
  return data.sites.filter((site) => site.organizationId === team.organizationId)
}

type Form = {
  sites: KnownSite[]
  kind: CheckKind
  draft: Draft
  change: (part: Partial<Draft>) => void
  terms: CheckTerms
  tried: boolean
}

// The one field of a tool with its button. Both stay in one row, so the empty state keeps
// its height.
function Lead({
  form: { kind, draft, change, terms, sites },
  submit,
  label,
  primary,
}: {
  form: Form
  submit: () => void
  label: Label
  primary: boolean
}) {
  const { t } = useSessionPage()
  const texts = leads[kind]
  return (
    <form
      className="dc-lead"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      {kind === 'prompt' ? (
        <Field
          type="text"
          label={t(texts.label)}
          placeholder={t(texts.hint)}
          value={draft.lead}
          maxLength={500}
          change={(lead) => change({ lead })}
        />
      ) : (
        <SiteField
          label={t(texts.label)}
          placeholder={t(texts.hint)}
          value={draft.lead}
          change={(lead) => change({ lead, name: '' })}
          sites={sites}
        />
      )}
      <Button
        type="submit"
        variant={primary ? 'primary' : 'plain'}
        disabled={!draft.lead.trim() || terms.blocked !== null || !terms.mayBuy}
      >
        {t(label)}
        <Price cents={estimate(terms.prices, kind, draft)} />
      </Button>
    </form>
  )
}

function Options({ form, payers, children }: { form: Form; payers: Payers; children?: ReactNode }) {
  const { t, locale } = useSessionPage()
  const engineName = useEngineName()
  const { kind, draft, change, terms, sites } = form
  const { prices } = terms
  const place = draftPlace(kind, draft, locale)
  const price = (cents: number) => t('ckAtMostShort', { price: euro(roundUp(cents), locale) })
  // The last tile stays on. A check without a part has no result.
  const flip = <T,>(list: T[], item: T) =>
    list.includes(item)
      ? list.length > 1
        ? list.filter((entry) => entry !== item)
        : list
      : [...list, item]
  const field = (key: 'topic' | 'facts', name: Label, hint: Label) => (
    <Field
      type="text"
      label={t(name)}
      placeholder={t(hint)}
      value={draft[key]}
      maxLength={key === 'facts' ? 2000 : 80}
      change={(value) => change({ [key]: value })}
    />
  )
  return (
    <Panel className="dc-query">
      {children}
      <div className="dc-options">
        {kind === 'mentions' && field('topic', 'ckTopic', 'ckTopicHint')}
        {kind === 'prompt' && (
          <Labeled name={t('tlBrandOrSite')}>
            <SiteField
              label={t('tlBrandOrSite')}
              placeholder={t('ckOptional')}
              value={draft.brand}
              change={(brand) => change({ brand, name: '' })}
              sites={sites}
            />
          </Labeled>
        )}
        {kind === 'brand' && field('facts', 'ckFacts', 'ckFactsHint')}
        {kind === 'links' ? (
          <Labeled name={t('ckAmount')}>
            <Select
              label={t('ckAmount')}
              value={String(draft.amount)}
              options={linkAmounts.map((amount) => ({
                value: String(amount),
                label: t('ckUpTo', { count: amount.toLocaleString(locale) }),
              }))}
              change={(value) => change({ amount: Number(value) })}
            />
          </Labeled>
        ) : (
          <Labeled name={t('ckPlace')}>
            <Select
              label={t('ckPlace')}
              value={placeKey(place)}
              options={checkPlaces.map((item) => ({
                value: placeKey(item),
                label: placeName(item, locale),
              }))}
              change={(value) =>
                change({ place: checkPlaces.find((item) => placeKey(item) === value) ?? null })
              }
            />
          </Labeled>
        )}
        <Payer {...payers} payer={terms.payer} />
      </div>
      {kind === 'links' && (
        <div className="dc-tiles" role="group" aria-label={t('ckAmount')}>
          {linkParts.map((part: LinkPart) => (
            <CheckTile
              key={part}
              disabled={part === 'overview'}
              checked={draft.parts.includes(part)}
              name={t(
                (
                  {
                    overview: 'ckOverview',
                    referrers: 'ckReferrers',
                    links: 'ckLinks',
                    pages: 'ckPages',
                  } as const
                )[part],
              )}
              hint={t(
                (
                  {
                    overview: 'ckOverviewHint',
                    referrers: 'ckReferrersHint',
                    links: 'ckLinksHint',
                    pages: 'ckPagesHint',
                  } as const
                )[part],
              )}
              price={price(linkPartCents(prices, part, draft.amount))}
              change={() => change({ parts: flip(draft.parts, part) })}
            />
          ))}
        </div>
      )}
      {(kind === 'brand' || kind === 'prompt') && (
        <div
          className={'dc-tiles engines' + (kind === 'brand' ? ' seven' : '')}
          role="group"
          aria-label={t('ckEngines')}
        >
          {aiEngines.map((engine: AiEngine) => (
            <CheckTile
              key={engine}
              checked={draft.engines.includes(engine)}
              name={engineName(engine)}
              price={price(engineCents(prices, kind, engine))}
              change={() => change({ engines: flip(draft.engines, engine) })}
            />
          ))}
          {kind === 'brand' && (
            <CheckTile
              checked={draft.mood}
              name={t('ckMood')}
              price={price(partCents(prices, 'webMood'))}
              change={() => change({ mood: !draft.mood })}
            />
          )}
        </div>
      )}
    </Panel>
  )
}

function useText() {
  const { t } = useSessionPage()
  return (value: ReturnType<typeof valueOf>) => (typeof value === 'string' ? value : t(...value))
}

function Earlier({
  kind,
  list,
  area,
  page,
  turn,
}: {
  kind: CheckKind
  list: NonNullable<ReturnType<typeof useCheckList>['data']>
  area: Area
  page: number
  turn: (page: number) => void
}) {
  const { t, locale, href } = useSessionPage()
  const said = useText()
  const texts = leads[kind]
  return (
    <Panel title={t('ckEarlier')}>
      <div className="dc-table">
        <Table caption={t('ckEarlier')}>
          <thead>
            <tr>
              <th>{t(texts.label)}</th>
              <th className="dc-hide">{t(kind === 'mentions' ? 'ckTopic' : 'ckScope')}</th>
              <th className="num">{t(texts.value)}</th>
              <th className="num dc-hide">{t('ckCost')}</th>
              <th className="num">{t('ckDate')}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((entry) => (
              <tr key={entry.number}>
                <td>
                  <Button
                    variant="link"
                    href={href(area.route, area.query(entry.number))}
                    onClick={() => area.open(entry.number)}
                  >
                    {leadOf(entry)}
                  </Button>
                </td>
                <td className="dc-hide">{said(scopeOf(entry, locale))}</td>
                <td className="num">
                  <strong>{said(valueOf(entry))}</strong>
                </td>
                <td className="num dc-hide">{entry.cost ? euro(entry.cost.spentCents, locale) : '–'}</td>
                <td className="num">
                  {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(entry.createdAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {list.total > 25 && (
        <Pager
          page={page}
          pageSize={25}
          sizes={[25]}
          total={list.total}
          change={(next) => turn(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </Panel>
  )
}

function AskAccess({ team }: { team: Organization }) {
  const { t } = useSessionPage()
  const request = useAccessRequest({ organizationId: team.organizationId }, 'edit')
  const [open, setOpen] = useState(false)
  const name = request.contact?.name
  return (
    <>
      <p className="es-note">{name ? t('esAskName', { name }) : t('esAskAdmin')}</p>
      {name && request.status !== 'unavailable' && (
        <Button icon="bell" disabled={request.status === 'loading'} onClick={() => setOpen(true)}>
          {t(request.status === 'pending' ? 'rqAsked' : 'rqAsk', { name })}
        </Button>
      )}
      {open && <AccessRequestDialog request={request} minimum="edit" close={() => setOpen(false)} />}
    </>
  )
}

// An own account replaces the balance, so the operator changes the source here.
// The form for a new account would be refused while the connection supplies the data.
function SwitchSource({ done }: { done: () => void }) {
  const { t } = useSessionPage()
  const connect = useConnect()
  const [open, setOpen] = useState(false)
  if (connect.query.isError) return <LoadProblem query={connect.query} />
  return (
    <>
      <Button icon="plug" disabled={!connect.view} onClick={() => setOpen(true)}>
        {t('cnSource')}
      </Button>
      {open && (
        <SourceDialog
          connect={connect}
          area="data"
          close={() => {
            setOpen(false)
            done()
          }}
        />
      )}
    </>
  )
}

// Why nobody can check here: no right, no supplier account or a closed channel.
function Blocked({
  kind,
  terms,
  team,
  done,
}: {
  kind: CheckKind
  terms: CheckTerms
  team: Organization
  done: () => void
}) {
  const { t, data, linked, formerConnect } = useSessionPage()
  const backdrop = useBackdrop(kind)
  const [open, setOpen] = useState(false)
  if (!terms.mayBuy)
    return (
      <EmptyState
        tool
        state="locked"
        backdrop={backdrop}
        title={t('ckLocked')}
        ask={<AskAccess team={team} />}
      />
    )
  const offline = terms.blocked === 'offline'
  if (offline && (linked || formerConnect)) {
    // A former pairing has no second source to change to.
    const canSwitch = linked && data.directory?.operator
    return (
      <EmptyState
        tool
        state="connect"
        backdrop={backdrop}
        title={t('ckOffline')}
        note={t(canSwitch ? 'ckConnectOwn' : 'ckConnectNote')}
        action={canSwitch ? <SwitchSource done={done} /> : undefined}
      />
    )
  }
  return (
    <EmptyState
      tool
      state="connect"
      backdrop={backdrop}
      title={t('ckOffline')}
      note={t(offline ? 'ckOfflineNote' : 'ckClosedNote')}
      action={
        offline && data.directory?.operator ? (
          <>
            <Button variant="primary" icon="plug" onClick={() => setOpen(true)}>
              {t('ckSetUp')}
            </Button>
            {open && (
              <ProviderSetUp
                kind="dataforseo"
                close={() => {
                  setOpen(false)
                  done()
                }}
              />
            )}
          </>
        ) : undefined
      }
    />
  )
}

// Everything between the form and the confirmed price.
function usePurchase(form: Form, team: Organization, area: Area, setTried: (on: boolean) => void) {
  const { t, locale } = useSessionPage()
  const { kind, draft, change, terms, sites } = form
  const [step, setStep] = useState<'topic' | 'name' | CheckRequest>()
  const [guess, setGuess] = useState('')
  const close = () => setStep(undefined)
  const request = requestOf(kind, draft, locale, sites, area.site?.workspaceId)
  const about = brandOf(kind, draft, sites)
  const start = () => {
    setTried(!request)
    setGuess(about?.brand ?? '')
    setStep(
      kind === 'mentions' && !draft.topic.trim() && foundDomain(draft.lead)
        ? 'topic'
        : // A name read from an address is a guess, so the person sees it once.
          request && kind === 'brand' && about?.guessed && !draft.name
          ? 'name'
          : request,
    )
  }
  const name = kind === 'brand' ? about?.brand : foundDomain(draft.lead)
  const title = kind === 'prompt' ? t('ckAskTitle') : t('ckTitle', { name: name ?? draft.lead })
  const dialog =
    step === 'topic' || step === 'name' ? (
      <Dialog title={title} close={close} closeLabel={t('close')}>
        <form
          className="dc-dialog"
          onSubmit={(event) => {
            event.preventDefault()
            if (step === 'topic') return setStep(request)
            change({ name: guess })
            setStep(requestOf(kind, { ...draft, name: guess }, locale, sites, area.site?.workspaceId))
          }}
        >
          {step === 'topic' ? (
            <>
              <p>{t('ckTopicAsk')}</p>
              <Field
                type="text"
                label={t('ckTopic')}
                placeholder={t('ckTopicHint')}
                maxLength={80}
                value={draft.topic}
                change={(topic) => change({ topic })}
              />
            </>
          ) : (
            <Field type="text" label={t('tlBrandName')} maxLength={80} value={guess} change={setGuess} />
          )}
          <div className="dc-actions">
            <Button onClick={close}>{t('cancel')}</Button>
            <Button
              type="submit"
              variant="primary"
              disabled={step === 'topic' ? !request : !guess.trim()}
            >
              {t('ckContinue')}
            </Button>
          </div>
        </form>
      </Dialog>
    ) : step ? (
      <OfferDialog title={title} request={step} {...{ team, terms, close }} open={area.open} />
    ) : null
  return { start, dialog }
}

function LeadAnswer({ form }: { form: Form }) {
  const { t } = useSessionPage()
  const { kind, draft, change, tried } = form
  return tried && (kind === 'links' || kind === 'mentions') ? (
    <DomainAnswer t={t} value={draft.lead} tried change={(lead) => change({ lead })} />
  ) : null
}

type Payers = {
  teams: Organization[]
  team: Organization
  // Neither the address nor the person named the organization.
  open: boolean
  choose: (id: OrganizationId) => void
}
export type FillQuestion = (
  asked: Pick<Prompt, 'market' | 'language'> & { question: string; brand: string | null },
) => void
type Below = (fill: FillQuestion) => ReactNode
type Listed = NonNullable<ReturnType<typeof useCheckList>['data']>

function Payer({ teams, team, choose, payer }: Payers & Pick<CheckTerms, 'payer'>) {
  const { t } = useSessionPage()
  const label = t(payerLabel(payer))
  if (teams.length < 2) return null
  return (
    <Labeled name={label}>
      <Select
        label={label}
        value={team.organizationId}
        options={teams.map((item) => ({ value: item.organizationId, label: item.name }))}
        change={choose}
      />
    </Labeled>
  )
}

function Start({
  kind,
  area,
  payers,
  question,
  below,
}: {
  kind: CheckKind
  area: Area
  payers: Payers
  question: string
  below?: Below | undefined
}) {
  const { t } = useSessionPage()
  const { team, teams, open, choose } = payers
  const sites = useOwnSites(team)
  const [draft, setDraft] = useState<Draft>({
    ...emptyDraft,
    lead: question,
    brand: area.site?.domain ?? '',
  })
  const [tried, setTried] = useState(false)
  const [page, turn] = useState(1)
  const terms = useCheckTerms(team, kind)
  const list = useCheckList(team, kind, page, area.site?.workspaceId ?? null)
  // Who may not buy here starts with an organization where it works. Nothing is typed yet.
  const refused = open && teams.length > 1 && terms.data?.mayBuy === false
  const buyer = useBuyer(
    teams.filter((item) => item !== team),
    kind,
    refused,
  )
  useEffect(() => {
    if (refused && buyer) choose(buyer)
  }, [refused, buyer, choose])
  if (terms.isError) return <LoadProblem query={terms} />
  if (refused && buyer !== null) return <Loading label={t('loading')} />
  if (list.isError && !list.data) return <LoadProblem query={list} />
  if (!terms.data || !list.data) return <Loading label={t('loading')} />
  const form: Form = {
    kind,
    sites,
    draft,
    change: (part) => {
      setDraft((before) => ({ ...before, ...part }))
      setTried(false)
    },
    terms: terms.data,
    tried,
  }
  return (
    <>
      <StartView
        {...{ form, area, payers, page, turn, setTried }}
        list={list.data}
        reload={() => {
          terms.refetch().catch(() => undefined)
        }}
      />
      {below?.(({ question: lead, brand, market, language }) =>
        form.change({
          lead,
          ...(brand && { brand }),
          place: checkPlaces.find((p) => p.market === market && p.language === language) ?? null,
        }),
      )}
    </>
  )
}
function StartView({
  form,
  area,
  payers,
  list,
  page,
  turn,
  setTried,
  reload,
}: {
  form: Form
  area: Area
  payers: Payers
  list: Listed
  page: number
  turn: (page: number) => void
  setTried: (on: boolean) => void
  reload: () => void
}) {
  const { t } = useSessionPage()
  const { kind, terms } = form
  const { team } = payers
  const backdrop = useBackdrop(kind)
  const { start, dialog } = usePurchase(form, team, area, setTried)
  const blocked = terms.blocked !== null || !terms.mayBuy
  const lead = (
    <Lead form={form} submit={start} label={kind === 'prompt' ? 'ckAsk' : 'ckCheck'} primary />
  )
  return (
    <>
      {blocked ? (
        <>
          {payers.teams.length > 1 && (
            <Panel className="dc-query">
              <Payer {...payers} payer={terms.payer} />
            </Panel>
          )}
          <Blocked kind={kind} terms={terms} team={team} done={reload} />
        </>
      ) : list.total ? (
        <Options form={form} payers={payers}>
          {lead}
          <LeadAnswer form={form} />
        </Options>
      ) : (
        <>
          <EmptyState
            tool
            state="start"
            backdrop={backdrop}
            title={t(leads[kind].empty)}
            action={lead}
            fine={<LeadAnswer form={form} />}
          />
          <Options form={form} payers={payers} />
        </>
      )}
      {list.total > 0 && <Earlier {...{ kind, list, area, page, turn }} />}
      {dialog}
    </>
  )
}

type Shown = {
  entry: CheckEntry
  team: Organization
  area: Area
  ask?: ((question: string) => void) | undefined
}
// One check: running, ended without data or with its result.
function Check(props: Shown) {
  const { entry, team } = props
  const { t } = useSessionPage()
  const terms = useCheckTerms(team, entry.kind)
  const queries = useQueryClient()
  // The balance in the header changes once the check ends.
  useEffect(() => {
    if (entry.state === 'running') return
    queries.invalidateQueries({ queryKey: ['available'] }).catch(() => undefined)
  }, [entry.state, queries])
  if (entry.state === 'running') return <Running {...props} />
  if (terms.isError) return <LoadProblem query={terms} />
  if (!terms.data) return <Loading label={t('loading')} />
  return <Ended {...props} terms={terms.data} />
}

// The other checks stay in reach while one runs or after it failed.
function Others({ entry, team, area }: Shown) {
  const [page, turn] = useState(1)
  const { data } = useCheckList(team, entry.kind, page, area.site?.workspaceId ?? null)
  return data && data.total > 1 ? (
    <Earlier kind={entry.kind} list={data} {...{ area, page, turn }} />
  ) : null
}

function Running(props: Shown) {
  const { entry, team } = props
  const { t, locale } = useSessionPage()
  const backdrop = useBackdrop(entry.kind)
  const partName = usePartName()
  const service = useChecksApi(team)
  const queries = useQueryClient()
  const command = useCommand('check-stop')
  const { done, total, module } = progressOf(entry)
  const spent = entry.cost?.spentCents
  const stop = () =>
    command.run(
      () => service.stop(entry.number),
      () => {
        queries.invalidateQueries({ queryKey: ['checks'] }).catch(() => undefined)
      },
    )
  return (
    <>
      <EmptyState
        tool
        state="running"
        backdrop={backdrop}
        title={entry.kind === 'prompt' ? t('ckBusyQuestion') : t('ckBusy', { name: leadOf(entry) })}
        progress={{
          done,
          total,
          label: partName(module),
          ...(spent && { eta: t('ckSpent', { price: euro(spent, locale) }) }),
        }}
        cancel={
          entry.manages || entry.own ? (
            <Button variant="link" disabled={command.pending} onClick={stop}>
              {t('ckStop')}
            </Button>
          ) : undefined
        }
        fine={t('ckLeave')}
      />
      {command.problem}
      <Others {...props} />
    </>
  )
}

function Ended(props: Shown & { terms: CheckTerms }) {
  const { entry, team, area, terms, ask } = props
  const { t, locale } = useSessionPage()
  const backdrop = useBackdrop(entry.kind)
  const sites = useOwnSites(team)
  const { kind, modules } = entry
  const [draft, setDraft] = useState(() => draftOf(entry))
  const [tried, setTried] = useState(false)
  const form: Form = {
    kind,
    sites,
    draft,
    change: (part) => {
      setDraft((before) => ({ ...before, ...part }))
      setTried(false)
    },
    terms,
    tried,
  }
  const { start, dialog } = usePurchase(form, team, area, setTried)
  const buys = terms.mayBuy && terms.blocked === null
  const again = buys && <Lead form={form} submit={start} label="ckAgain" primary={false} />
  if (modules && Object.keys(modules).length)
    return (
      <>
        <Result
          {...{ entry, team, area, terms, ask, buys }}
          again={
            <>
              {again}
              {dialog}
            </>
          }
          answer={<LeadAnswer form={form} />}
          modules={modules}
        />
      </>
    )
  const stopped = entry.state === 'cancelled'
  const spent = entry.cost?.spentCents
  const reference = 'checks/' + entry.number
  return (
    <>
      <EmptyState
        tool
        state={stopped ? 'empty' : 'failed'}
        backdrop={backdrop}
        title={t(stopped ? 'ckStoppedTitle' : 'ckFailedTitle')}
        note={stopped ? undefined : t(reasonLabel(entry.reason))}
        action={
          buys ? (
            <Button variant="primary" onClick={start}>
              {t('ckRetry')}
              <Price cents={estimate(terms.prices, kind, draft)} />
            </Button>
          ) : undefined
        }
        fine={
          spent === undefined
            ? undefined
            : spent
              ? t('ckCharged', { price: euro(spent, locale) })
              : t('esNothingCharged')
        }
        reference={
          stopped
            ? undefined
            : {
                text: t('fvReference', { id: reference }),
                value: reference,
                copyLabel: t('fvCopyReference'),
              }
        }
      />
      <div className="dc-back">
        <Button variant="link" icon="left" onClick={area.back}>
          {t('ckAll')}
        </Button>
      </div>
      {dialog}
    </>
  )
}

// How far a check of links got and what else can be loaded for it.
function linkState(entry: CheckEntry, modules: NonNullable<CheckEntry['modules']>) {
  const held = modules.links ?? modules.referrers
  const have = held?.rows ?? 0
  const total = held?.total ?? have
  const asked = entry.wanted.find((item) => item.module === (modules.links ? 'links' : 'referrers'))
  const request = (list: CheckEntry['wanted']) =>
    CheckRequest.safeParse({
      check: {
        kind: 'links',
        domain: entry.domain,
        modules: list.map(({ module, rows }) => ({ module, rows })),
      },
      extends: entry.number,
    }).data
  return {
    have,
    // What the supplier has, never more than was asked for.
    goal: Math.min(held?.total ?? Infinity, asked?.rows ?? 0),
    longer: total > have && have < (linkAmounts.at(-1) ?? 0),
    wanted: request(entry.wanted),
    lost:
      entry.kind === 'links' && !modules.lostLinks
        ? request([{ module: 'lostLinks', rows: 1000 }])
        : undefined,
  }
}

function Result({
  entry,
  team,
  area,
  terms,
  ask,
  buys,
  again,
  answer,
  modules,
}: Shown & {
  terms: CheckTerms
  buys: boolean
  again: ReactNode
  answer: ReactNode
  modules: NonNullable<CheckEntry['modules']>
}) {
  const { t, locale, data } = useSessionPage()
  const [open, setOpen] = useState<'more' | 'adopt' | 'remove' | 'rest' | 'lost'>()
  const backdrop = useBackdrop(entry.kind)
  const { result, gone, loadingRest, failed } = useCheckResult(team, entry)
  const { kind, domain } = entry
  const close = () => setOpen(undefined)
  const spent = entry.cost?.spentCents
  const asked = draftOf(entry)
  const adoptable = useAdoption(entry, team).ways.length > 0

  const partial = entry.state !== 'complete'
  const { have, goal, longer, lost, wanted } = linkState(entry, modules)
  const rest =
    kind === 'links' ? wanted : requestOf(kind, asked, locale, data.sites, area.site?.workspaceId)
  const place = placeOf(entry.market)
  const days = Object.values(modules).map((part) => part.day)
  const date = day(days.toSorted().at(-1) ?? '', locale)
  const stand = loadingRest
    ? t('ckLoadingRest')
    : kind === 'links'
      ? t(longer ? 'ckStandLinksPart' : 'ckStandLinks', { date })
      : kind === 'mentions'
        ? t('ckStandMentions', { date, topic: asked.topic, place: placeLabel(entry, locale) })
        : t('ckStandLive', { date, place: placeLabel(entry, locale) })
  const view = (track?: (() => void) | 'done') =>
    result && (
      <CheckResultView
        result={result}
        actions={{
          ...(kind === 'links' && {
            ...(buys &&
              longer &&
              !partial && {
                more: <Button onClick={() => setOpen('more')}>{t('ckMore')}</Button>,
              }),
            ...(buys &&
              lost && {
                checkLost: (
                  <Button onClick={() => setOpen('lost')}>
                    {t('ckCheckLost')}
                    <Price cents={roundUp(partCents(terms.prices, 'lostLinks', 1000))} />
                  </Button>
                ),
              }),
          }),
          ...(ask && { ask }),
          // One main step at a time: a missing part comes first.
          ...(track && !partial && { track }),
        }}
      />
    )
  return (
    <>
      <Panel className="dc-query">
        <div className="dc-back">
          <Button variant="link" icon="left" onClick={area.back}>
            {t('ckAll')}
          </Button>
          {entry.manages && (
            <Button
              variant="ghost"
              className="icon-only"
              icon="trash"
              aria-label={t('ckRemove')}
              title={t('ckRemove')}
              onClick={() => setOpen('remove')}
            />
          )}
        </div>
        <div className="dc-result-row">
          {again}
          {adoptable && (
            <Button variant={partial ? 'plain' : 'primary'} onClick={() => setOpen('adopt')}>
              {t('ckAdopt')}
            </Button>
          )}
        </div>
        {answer}
      </Panel>
      {partial && (
        <Panel>
          <div className="dc-verdict">
            <div role="status">
              <h2>
                {have < goal
                  ? t('ckPartLinks', {
                      part: have.toLocaleString(locale),
                      count: goal.toLocaleString(locale),
                    })
                  : t('ckPartMissing')}
              </h2>
              {spent !== undefined && <p>{t('ckPartNote', { price: euro(spent, locale) })}</p>}
            </div>
            {buys && rest && (
              <Button variant="primary" onClick={() => setOpen('rest')}>
                {t('ckRest')}
              </Button>
            )}
          </div>
        </Panel>
      )}
      {failed && <LoadProblem query={failed} />}
      {result === undefined && !failed && <Loading label={t('loading')} />}
      {result === null && (
        <EmptyState tool state="empty" backdrop={backdrop} title={t('ckGone')} note={t('ckGoneNote')} />
      )}
      {kind === 'prompt' && place ? (
        <PromptTracking
          asked={{ question: leadOf(entry), brand: asked.brandName, ...place }}
          domain={domain}
          tied={!!area.site}
        >
          {view}
        </PromptTracking>
      ) : (
        view()
      )}
      {result && (
        <p className="dc-stand" role="status">
          {stand}
          {gone && ' ' + t('ckGoneNote')}
        </p>
      )}
      {open === 'more' && <MoreDialog {...{ entry, team, terms, have, close }} open={area.open} />}
      {open === 'remove' && <RemoveDialog {...{ entry, team, close }} removed={area.back} />}
      {open === 'adopt' && domain && <AdoptDialog {...{ entry, domain, team, close }} />}
      {open === 'rest' && rest && (
        <OfferDialog title={t('ckRest')} request={rest} {...{ team, terms, close }} open={area.open} />
      )}
      {open === 'lost' && lost && (
        <OfferDialog
          title={t('ckCheckLost')}
          request={lost}
          {...{ team, terms, close }}
          open={area.open}
        />
      )}
    </>
  )
}

function useArea(team: Organization | undefined, kind: CheckKind, tied: boolean): Area {
  const { go, site } = useSessionPage()
  const own = tied && site ? site : null
  const route = own ? '/ki/explorer' : '/tools'
  const query = (check: number): Search =>
    own ? { site: own.workspaceId, check } : { ...(team && { org: team.organizationId }), check }
  return {
    site: own,
    route,
    query,
    open: (number) => go(route, query(number)),
    back: () => go(route, own ? { site: own.workspaceId } : { tool: checkTabs[kind] }),
  }
}

export type CheckTarget = { team: Organization; number: number }
// The check the address names, or nothing when this person cannot open it.
export function useCheckTarget(): CheckTarget | undefined {
  const { data, search } = useSessionPage()
  const team = checkTeams(data.directory).find((item) => item.organizationId === search.org)
  return team && search.check ? { team, number: search.check } : undefined
}
export function OpenCheck({
  target: { team, number },
  tied = false,
  opened,
  ask,
}: {
  target: CheckTarget
  tied?: boolean
  opened?: (kind: CheckKind) => void
  ask?: (question: string) => void
}) {
  const { t, site } = useSessionPage()
  const query = useCheckEntry(team, number, tied && site ? site.workspaceId : null)
  const entry = query.data
  const kind = entry?.kind
  const area = useArea(team, kind ?? 'links', tied)
  useEffect(() => {
    if (kind) opened?.(kind)
  }, [kind, opened])
  if (query.isError && !entry) return <LoadProblem query={query} />
  if (!entry) return <Loading label={t('loading')} />
  return <Check key={entry.number} {...{ entry, team, area, ask }} />
}

// One tool with its form and what was checked with it before. `tied` keeps it to the
// opened website, `below` adds what only the page around it knows.
export function DomainCheck({
  kind,
  tied = false,
  question = '',
  below,
}: {
  kind: CheckKind
  tied?: boolean
  question?: string
  below?: Below
}) {
  const { t, data, search, site } = useSessionPage()
  const teams = checkTeams(data.directory).filter(
    (item) => !tied || item.organizationId === site?.organizationId,
  )
  const [first] = useState(data.sites[0]?.organizationId)
  const [chosen, choose] = useState<string | undefined>(search.org)
  const named = teams.find((item) => item.organizationId === chosen)
  const team = named ?? teams.find((item) => item.organizationId === first) ?? teams[0]
  const area = useArea(team, kind, tied)
  if (!team) return <Notice icon="shield" title={t('ckNoTeam')} />
  if (tied && search.check)
    return <OpenCheck key={search.check} target={{ team, number: search.check }} tied />
  return (
    <Start
      key={[kind, team.organizationId, team.accessRevision, question].join('/')}
      payers={{ teams, team, open: !named, choose }}
      {...{ kind, area, question, below }}
    />
  )
}

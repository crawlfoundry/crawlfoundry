import { unreadable } from './input-issues.ts'
// The form of a check: the field, its options, who pays and the way to the confirmed price.
import { useState, type ReactNode } from 'react'
import { aiEngines, type AiEngine } from '@crawlfoundry/contracts/ai-tools'
import {
  type CheckRequest,
  partCents,
  placeKey,
  roundUp,
  type CheckKind,
  type CheckTerms,
} from '@crawlfoundry/contracts/domain-checks'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, CheckTile, Dialog, Field, Panel, Select } from '@crawlfoundry/ui'
import {
  brandOf,
  checkPlaces,
  payerLabel,
  draftPlace,
  engineCents,
  estimate,
  linkAmounts,
  linkPartCents,
  linkParts,
  placeName,
  requestOf,
  type Draft,
  type LinkPart,
} from './checks-data.ts'
import { OfferDialog } from './checks-dialogs.tsx'
import { useSessionPage, type Search } from './context.ts'
import { customerLabels, type Customer } from './customers-data.ts'
import type { KnownSite } from './brand-input.ts'
import { DomainAnswer } from './domain-field.tsx'
import { bareDomain, foundDomain, normalizeDomainInput } from './domain-input.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { useSiteClients } from './organization-views.ts'
import { SiteField } from './site-field.tsx'
import { useEngineName } from './tools-parts.tsx'

export const leads: Record<CheckKind, { label: Label; hint: Label; empty: Label; value: Label }> = {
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

const Labeled = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="dc-label">
    <span aria-hidden="true">{name}</span>
    {children}
  </div>
)

export function Price({ cents }: { cents: number }) {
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

// Whose checks stand here: those of an organization or those of one website.
export type Area = {
  site: WorkspaceOverview | null
  query: (number: number) => Search
  open: (number: number) => void
  back: () => void
}

// The websites of the paying organization come first in every field.
export function useOwnSites(team: Organization): KnownSite[] {
  const { data } = useSessionPage()
  return data.sites.filter((site) => site.organizationId === team.organizationId)
}
// The clients a check of this area can be for. A question of one website needs no choice.
export function useCheckClients(team: Organization, area: Area) {
  const clients = useSiteClients(team.organizationId)
  return area.site ? [] : clients
}

// The website a question belongs to. Another one keeps what is already typed.
export type WebsiteChoice = {
  sites: WorkspaceOverview[]
  chosen: WorkspaceOverview | null
  choose: (site: WorkspaceOverview | null, draft: Draft) => void
}

export type Form = {
  sites: KnownSite[]
  websites?: WebsiteChoice | undefined
  // Whom a check can be for. None inside the area of one website.
  clients: Customer[]
  kind: CheckKind
  draft: Draft
  change: (part: Partial<Draft>) => void
  terms: CheckTerms
  tried: boolean
}

// The one field of a tool with its button. Both stay in one row, so the empty state keeps
// its height.
export function Lead({
  form: { kind, draft, change, terms, sites },
  submit,
  label,
  primary,
  offer,
}: {
  form: Form
  submit: () => void
  label: Label
  primary: boolean
  // Someone else than the shared check answers, at an own price.
  offer?: { ready: boolean; price: ReactNode } | undefined
}) {
  const { t } = useSessionPage()
  const texts = leads[kind]
  return (
    <form
      className={'dc-lead' + (kind === 'prompt' ? ' steady' : '')}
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
        disabled={!draft.lead.trim() || (offer ? !offer.ready : terms.blocked !== null || !terms.mayBuy)}
      >
        {t(label)}
        {offer ? offer.price : <Price cents={estimate(terms.prices, kind, draft)} />}
      </Button>
    </form>
  )
}

export function Website({ form: { websites, draft } }: { form: Form }) {
  const { t } = useSessionPage()
  if (!websites?.sites.length) return null
  const { sites, chosen, choose } = websites
  return (
    <Labeled name={t('site')}>
      <Select
        label={t('site')}
        value={chosen?.workspaceId ?? ''}
        options={[
          { value: '', label: t('ckNoSite') },
          ...sites.map((site) => ({ value: site.workspaceId, label: site.domain })),
        ]}
        change={(id) => choose(sites.find((site) => site.workspaceId === id) ?? null, draft)}
      />
    </Labeled>
  )
}

export function LeadAnswer({ form }: { form: Form }) {
  const { t } = useSessionPage()
  const { kind, draft, change, tried } = form
  if ([draft.lead, draft.brand, draft.facts, draft.topic, draft.name].some(unreadable))
    return (
      <span role="alert" className="tl-bad">
        {t('badCharacters')}
      </span>
    )
  if (tried && (kind === 'brand' || kind === 'prompt'))
    return (
      <span role="alert" className="tl-bad">
        {t('invalid')}
      </span>
    )
  return tried && (kind === 'links' || kind === 'mentions') ? (
    <DomainAnswer t={t} value={draft.lead} tried change={(lead) => change({ lead })} />
  ) : null
}

export function Options({
  form,
  payers,
  who,
  tiles,
  children,
}: {
  form: Form
  payers: Payers
  // The switch between the assistants and the models of a website, above the tiles.
  who?: ReactNode
  // In the place of the assistants. Null shows none.
  tiles?: ReactNode
  children?: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const engineName = useEngineName()
  const { kind, draft, change, terms, sites, clients } = form
  const clientName = customerLabels(clients)
  const { prices } = terms
  const place = draftPlace(kind, draft, locale)
  const home = form.websites?.chosen?.domain
  const address = normalizeDomainInput(draft.brand)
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
        <Website form={form} />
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
            {home && address && bareDomain(address) !== bareDomain(home) && (
              <span role="alert" className="tl-bad">
                {t('ckOtherDomain', { domain: home })}
              </span>
            )}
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
        {clients.length > 0 && (
          <Labeled name={t('ckClient')}>
            <Select
              label={t('ckClient')}
              value={clients.some(({ id }) => id === draft.customer) ? draft.customer : ''}
              options={[
                { value: '', label: t('ckNoClient') },
                ...clients.map((client) => ({ value: client.id, label: clientName(client) })),
              ]}
              change={(customer) => change({ customer })}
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
      {who}
      {tiles}
      {tiles === undefined && (kind === 'brand' || kind === 'prompt') && (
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

export type Payers = {
  teams: Organization[]
  team: Organization
  // Neither the address nor the person named the organization.
  open: boolean
  choose: (id: OrganizationId) => void
}

export function Payer({ teams, team, choose, payer }: Payers & Pick<CheckTerms, 'payer'>) {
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

// Everything between the form and the confirmed price.
export function usePurchase(
  form: Form,
  team: Organization,
  area: Area,
  setTried: (on: boolean) => void,
) {
  const { t, locale } = useSessionPage()
  const { kind, change, terms, sites, clients } = form
  // A client that is gone since an earlier check is no choice any more.
  const client = clients.find(({ id }) => id === form.draft.customer)
  const draft = { ...form.draft, customer: client?.id ?? '' }
  const [step, setStep] = useState<'topic' | 'name' | CheckRequest>()
  const [guess, setGuess] = useState('')
  const close = () => setStep(undefined)
  const request = requestOf(kind, draft, locale, sites, area.site)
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
            setStep(requestOf(kind, { ...draft, name: guess }, locale, sites, area.site))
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
      <OfferDialog
        title={title}
        request={step}
        {...{ team, terms, close }}
        client={client && customerLabels(clients)(client)}
        open={area.open}
      />
    ) : null
  return { start, dialog }
}

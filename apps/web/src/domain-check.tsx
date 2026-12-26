import { useEffect, useState, type ReactNode } from 'react'
import type { CheckKind } from '@crawlfoundry/contracts/domain-checks'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { EmptyState, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { checkPlaces, checkTeams, emptyDraft, type Draft } from './checks-data.ts'
import { useCheckEntry, useCheckList, useBuyer, useCheckTerms } from './checks-query.ts'
import { useSessionPage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import {
  leads,
  type Area,
  useCheckClients,
  useOwnSites,
  type Form,
  Lead,
  LeadAnswer,
  Options,
  type Payers,
  Payer,
  usePurchase,
} from './domain-check-form.tsx'
import { useBackdrop, Earlier, Blocked } from './domain-check-states.tsx'
import { Check } from './domain-check-run.tsx'

export const checkTabs = {
  mentions: 'checker',
  brand: 'check',
  prompt: 'prompts',
  links: 'links',
} as const satisfies Record<CheckKind, NonNullable<Search['tool']>>

export type FillQuestion = (
  asked: Pick<Prompt, 'market' | 'language'> & { question: string; brand: string | null },
) => void

// Without a form to fill, nothing can be bought here right now.
type Below = (fill: FillQuestion | null) => ReactNode

// The same market in the language the checks know. Null lets the ending of the domain decide.
const knownPlace = ({ market, language }: Pick<Prompt, 'market' | 'language'>) => {
  const places = checkPlaces.filter((place) => place.market === market)
  return places.find((place) => place.language === language) ?? places[0] ?? null
}

type Listed = NonNullable<ReturnType<typeof useCheckList>['data']>

function Start({
  kind,
  area,
  payers,
  question,
  place,
  below,
}: {
  kind: CheckKind
  area: Area
  payers: Payers
  question: string
  place?: Pick<Prompt, 'market' | 'language'> | undefined
  below?: Below | undefined
}) {
  const { t } = useSessionPage()
  const { team, teams, open, choose } = payers
  const sites = useOwnSites(team)
  const clients = useCheckClients(team, area)
  const [draft, setDraft] = useState<Draft>({
    ...emptyDraft,
    lead: question,
    brand: area.site?.domain ?? '',
    place: place ? knownPlace(place) : null,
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
    clients,
    draft,
    change: (part) => {
      setDraft((before) => ({ ...before, ...part }))
      setTried(false)
    },
    terms: terms.data,
    tried,
  }
  const blocked = terms.data.blocked !== null || !terms.data.mayBuy
  const fill: FillQuestion = ({ question: lead, brand, market, language }) =>
    form.change({ lead, ...(brand && { brand }), place: knownPlace({ market, language }) })
  return (
    <>
      <StartView
        {...{ form, area, payers, page, turn, setTried, blocked }}
        list={list.data}
        reload={() => {
          terms.refetch().catch(() => undefined)
        }}
      />
      {below?.(blocked ? null : fill)}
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
  blocked,
  reload,
}: {
  form: Form
  area: Area
  payers: Payers
  list: Listed
  page: number
  turn: (page: number) => void
  setTried: (on: boolean) => void
  blocked: boolean
  reload: () => void
}) {
  const { t } = useSessionPage()
  const { kind, terms } = form
  const { team } = payers
  const backdrop = useBackdrop(kind)
  const { start, dialog } = usePurchase(form, team, area, setTried)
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
  place,
  below,
}: {
  kind: CheckKind
  tied?: boolean
  question?: string
  // The market the form starts with instead of the one the domain suggests.
  place?: Pick<Prompt, 'market' | 'language'>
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
      {...{ kind, area, question, place, below }}
    />
  )
}

import { useEffect, useState, type ReactNode } from 'react'
import { placeOf, type CheckEntry, type CheckKind } from '@crawlfoundry/contracts/domain-checks'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, EmptyState, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { AiCheckerResult } from './ai-checker-result.tsx'
import { checkPlaces, checkTeams, emptyDraft, previousOffer, type Draft } from './checks-data.ts'
import { useCheckEntry, useCheckList, useCheckResult, useBuyer, useCheckTerms } from './checks-query.ts'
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
  Website,
  type WebsiteChoice,
} from './domain-check-form.tsx'
import { useBackdrop, Earlier, Blocked } from './domain-check-states.tsx'
import { Check } from './domain-check-run.tsx'
import { OwnLead, OwnLocked, OwnTiles, WhoAnswers, type Asking } from './own-models.tsx'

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

function FoundQuestions({ team, area }: { team: Organization; area: Area }) {
  const { t } = useSessionPage()
  const [page, turn] = useState(1)
  const [number, choose] = useState('')
  const list = useCheckList(team, 'mentions', page, area.site?.workspaceId ?? null)
  if (list.isError) return <LoadProblem query={list} />
  if (!list.data?.total) return null
  const { items, total } = list.data
  const entry =
    items.find((item) => String(item.number) === number) ??
    items.find((item) => item.modules?.storedAnswers) ??
    items[0]
  if (!entry) return null
  return (
    <Panel
      title={t('tcFoundQuestions')}
      tools={
        <>
          <Select
            label={t('ckTopic')}
            value={String(entry.number)}
            change={choose}
            options={items.map((item) => ({
              value: String(item.number),
              label: '#' + item.number + ' · ' + String(item.asked.topic) + ' · ' + item.domain,
            }))}
          />
          {total > 25 && (
            <>
              <Button
                icon="left"
                aria-label={t('tcEarlier')}
                disabled={page === 1}
                onClick={() => turn(page - 1)}
              />
              <Button
                icon="right"
                aria-label={t('tcLater')}
                disabled={page * 25 >= total}
                onClick={() => turn(page + 1)}
              />
            </>
          )}
        </>
      }
    >
      {entry.modules?.storedAnswers && entry.state !== 'running' ? (
        <TopicResult key={entry.number} {...{ team, area, entry }} />
      ) : (
        <Button onClick={() => area.open(entry.number)}>{t('tcOpenCheck')}</Button>
      )}
    </Panel>
  )
}

function TopicResult({ team, area, entry }: { team: Organization; area: Area; entry: CheckEntry }) {
  const { t } = useSessionPage()
  const { result, failed } = useCheckResult(team, entry)
  if (failed) return <LoadProblem query={failed} />
  if (result === undefined) return <Loading label={t('loading')} />
  if (result?.kind !== 'mentions') return <Notice title={t('ckGone')} />
  const place = placeOf(entry.market)
  const watch =
    area.site?.canStart && area.site.modules?.includes('visibility') && place
      ? { sites: [area.site], place }
      : undefined
  return (
    <AiCheckerResult report={result.data.report} domain={result.data.domain} watch={watch} compact />
  )
}

function Start({
  kind,
  area,
  payers,
  begin,
  websites,
  place,
  below,
  asking,
  result,
}: {
  kind: CheckKind
  area: Area
  payers: Payers
  begin: Partial<Draft>
  websites?: WebsiteChoice | undefined
  place?: Pick<Prompt, 'market' | 'language'> | undefined
  below?: Below | undefined
  asking?: Asking | undefined
  result?: ReactNode
}) {
  const { t } = useSessionPage()
  const { team, teams, open, choose } = payers
  const sites = useOwnSites(team)
  const clients = useCheckClients(team, area)
  const [draft, setDraft] = useState<Draft>({
    ...emptyDraft,
    ...begin,
    brand: area.site?.domain ?? begin.brand ?? '',
    place: place ? knownPlace(place) : (begin.place ?? null),
  })
  const [edited, edit] = useState(begin.facts !== undefined)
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
    websites,
    clients,
    draft:
      kind === 'brand' && !edited
        ? { ...draft, facts: t('ckOffer') + ': ' + previousOffer(draft, list.data.items) }
        : draft,
    change: (part) => {
      if (part.facts !== undefined) edit(true)
      setDraft((before) => ({ ...before, ...part }))
      setTried(false)
    },
    terms: terms.data,
    tried,
  }
  const blocked = terms.data.blocked !== null || !terms.data.mayBuy
  const mute = asking?.own ? !asking.models?.mayAsk : blocked
  const fill: FillQuestion = ({ question: lead, brand, market, language }) =>
    form.change({ lead, ...(brand && { brand }), place: knownPlace({ market, language }) })
  return (
    <>
      <StartView
        {...{ form, area, payers, page, turn, setTried, blocked, asking, result }}
        list={list.data}
        reload={() => {
          terms.refetch().catch(() => undefined)
        }}
      />
      {!result && below?.(mute ? null : fill)}
      {kind === 'prompt' && !result && <FoundQuestions {...{ team, area }} />}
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
  asking,
  result,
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
  asking: Asking | undefined
  // The answers of single models. They stand below the question and take the place of the lists.
  result: ReactNode
  reload: () => void
}) {
  const { t } = useSessionPage()
  const { kind, terms, websites } = form
  const { team } = payers
  const backdrop = useBackdrop(kind)
  const { start, dialog } = usePurchase(form, team, area, setTried)
  const own = !!asking?.own
  const models = asking?.models ?? null
  const primary = !result && (own || !blocked)
  const lead = own ? (
    <OwnLead {...{ form, models, primary }} />
  ) : (
    <Lead
      form={form}
      submit={start}
      label={kind === 'prompt' ? 'ckAsk' : 'ckCheck'}
      primary={primary}
      offer={blocked ? { ready: false, price: null } : undefined}
    />
  )
  const options = {
    ...{ form, payers },
    who: asking && (
      <WhoAnswers
        asking={asking}
        payer={
          blocked
            ? null
            : terms.payer === 'wallet'
              ? 'omFromTeam'
              : terms.payer === 'connect'
                ? 'cnFromFoundry'
                : 'vsOperator'
        }
      />
    ),
    tiles: own ? <OwnTiles {...{ models, websites, form }} /> : blocked ? null : undefined,
  }
  // The card keeps its place in both views, so changing between them moves nothing.
  const onTop = !!asking && (blocked || !!result || models?.any || models?.mayAsk === false)
  return (
    <>
      {onTop || (list.total && !blocked) ? (
        <Options {...options}>
          {lead}
          <LeadAnswer form={form} />
        </Options>
      ) : blocked ? (
        <>
          {(payers.teams.length > 1 || !!websites?.sites.length) && (
            <Panel className="dc-query">
              <div className="dc-options">
                <Website form={form} />
                <Payer {...payers} payer={terms.payer} />
              </div>
            </Panel>
          )}
          <Blocked kind={kind} terms={terms} team={team} done={reload} />
        </>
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
          <Options {...options} />
        </>
      )}
      {result ??
        (own
          ? models?.mayAsk === false && <OwnLocked />
          : onTop && blocked && <Blocked kind={kind} terms={terms} team={team} done={reload} />)}
      {list.total > 0 && !result && <Earlier {...{ kind, list, area, page, turn }} />}
      {models?.dialog}
      {dialog}
    </>
  )
}

function useArea(team: Organization | undefined, kind: CheckKind, tied: boolean): Area {
  const { go, site } = useSessionPage()
  const own = tied && site ? site : null
  const of = own && { site: own.workspaceId }
  const query = (check: number): Search => ({
    ...(team && { org: team.organizationId }),
    ...of,
    check,
  })
  return {
    site: own,
    query,
    open: (number) => go('/tools', query(number)),
    back: () => go('/tools', { tool: checkTabs[kind], ...of }),
  }
}

export type CheckTarget = { team: Organization; number: number }

// The check the address names, or nothing when this person cannot open it. A question of a
// website names the website too.
export function useCheckTarget(): CheckTarget | undefined {
  const { data, search } = useSessionPage()
  const team = checkTeams(data.directory).find((item) => item.organizationId === search.org)
  return team && search.check ? { team, number: search.check } : undefined
}

export function OpenCheck({
  target: { team, number },
  tied,
  render,
  ask,
}: {
  target: CheckTarget
  tied: boolean
  render: (kind: CheckKind, check: ReactNode) => ReactNode
  ask?: (question: string) => void
}) {
  const { t, site } = useSessionPage()
  const query = useCheckEntry(team, number, tied && site ? site.workspaceId : null)
  const entry = query.data
  const kind = entry?.kind
  const area = useArea(team, kind ?? 'links', tied)
  if (query.isError && !entry) return <LoadProblem query={query} />
  if (!entry) return <Loading label={t('loading')} />
  return render(entry.kind, <Check key={entry.number} {...{ entry, team, area, ask }} />)
}

const nothing: Partial<Draft> = {}
// One tool with its form and what was checked with it before. `tied` keeps it to the
// chosen website, `below` adds what only the page around it knows.
export function DomainCheck({
  kind,
  tied = false,
  begin = nothing,
  websites,
  place,
  below,
  asking,
  result,
}: {
  kind: CheckKind
  tied?: boolean
  // What the form starts with.
  begin?: Partial<Draft>
  websites?: WebsiteChoice
  // The market the form starts with instead of the one the domain suggests.
  place?: Pick<Prompt, 'market' | 'language'>
  below?: Below
  // Questions only: the models of the website may answer instead of the assistants.
  asking?: Asking
  // The answers of those models, in the place of everything below the form.
  result?: ReactNode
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
  return (
    <Start
      key={[kind, team.organizationId, team.accessRevision, begin.lead].join('/')}
      payers={{ teams, team, open: !named, choose }}
      {...{ kind, area, begin, websites, place, below, asking, result }}
    />
  )
}

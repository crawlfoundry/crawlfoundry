import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import type { BacklinkCheck } from '@crawlfoundry/contracts/backlinks'
import {
  domainLimit,
  type DomainSuggestion,
  type ModuleStatus,
  type OverviewModule,
  type ProfileGroup,
} from '@crawlfoundry/contracts/domain-profile'
import { blocks, emptyDocs, lineKey, regularBlocks } from '@crawlfoundry/contracts/domain-view'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetText, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { useBacklinkChecks } from './backlinks-state.ts'
import { usePoolMembers } from './competitor-pool.tsx'
import { usePage } from './context.ts'
import { readDomainInput } from './domain-input.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { moduleLabel, type BuyScope } from './domain-view-buy.tsx'
import type { Line } from './domain-view-model.ts'
import { blockLabel } from './domain-view-parts.tsx'
import type { Label } from './messages.ts'
import { useLeading } from './supplied-data.ts'
import { readAgain, type FieldScope, type TargetEntry } from './target-search.ts'

// What a person chooses when they look at another domain: the suggestions, the chosen domain with
// its scope and market, what is saved of it and what the rest costs. How it looks stands in
// domain-chooser.tsx, so another picture needs no change here.

export type ChosenDomain = { domain: string; part: MarketTarget | undefined; market: Market }
// The domain overview, or the link profile that knows neither market nor device.
export type ChooserKind = 'domain' | 'links'
export type SuggestionFrom = 'own' | 'rival' | 'recent'
export type Suggestion = {
  domain: string
  from: SuggestionFrom
  day: string | undefined
  visits?: number | null
  trend?: number[]
  // Strength of 100 in the link profile.
  score?: number | null
  // An earlier fetch of links that can go to the trash.
  check?: BacklinkCheck
}
// One line of the preview: saved with its day, on its way, or missing with its highest price.
export type ChoicePart = {
  key: string
  label: Label
  day: string | undefined
  running: boolean
  cents: number | undefined
  lines: Line[]
}

const groups = {
  domain: ['keywords', 'backlinks'],
  links: ['backlinks'],
} as const satisfies Record<ChooserKind, readonly ProfileGroup[]>
const linkModules = ['linkTotals', 'referrers', 'anchors', 'linkPages', 'linkHistory'] as const
type PartOf = { key: string; label: Label; modules: readonly OverviewModule[] }
const partsOf: Record<ChooserKind, PartOf[]> = {
  domain: regularBlocks.map((block) => ({
    key: block,
    label: blockLabel[block],
    modules: blocks[block],
  })),
  links: linkModules.map((module) => ({
    key: module,
    label: moduleLabel[module],
    modules: [module],
  })),
}

// A value that stays the same for a moment, so typing does not ask for every letter.
function useSettled<T>(value: T, ms: number) {
  const [settled, set] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => set(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

const unique = (domains: string[]) => [...new Set(domains)]

function useSuggestions(kind: ChooserKind, market: Market, words: string, room: number) {
  const { data, site, generation } = usePage()
  const api = useProfileApi()
  const members = usePoolMembers()
  const checks = useBacklinkChecks(kind === 'links')
  const scope = [generation, site.workspaceId, site.accessRevision]
  const recent = useQuery({
    queryKey: ['dc-recent', ...scope, market],
    enabled: kind === 'domain',
    retry: false,
    queryFn: ({ signal }) => api.recent({ market }, signal),
  })
  const home = marketDomain(site.domain)
  const all = useMemo(() => {
    const own = unique([
      home,
      ...data.sites
        .filter((other) => other.organizationId === site.organizationId)
        .map((other) => marketDomain(other.domain)),
    ])
    const rival = unique([...members.hosts].map((host) => marketDomain(host))).filter(
      (domain) => !own.includes(domain),
    )
    const seen = new Set([...own, ...rival])
    const latest = new Map(
      (checks.data?.checks ?? []).filter((check) => check.latest).map((check) => [check.domain, check]),
    )
    const viewed = new Map(recent.data?.items.map((item) => [item.domain, item]))
    const entry = (domain: string, from: SuggestionFrom): Suggestion => {
      const check = latest.get(domain)
      const item = viewed.get(domain)
      return {
        domain,
        from,
        day: item?.day ?? check?.date,
        ...(item && { visits: item.visits, trend: item.trend }),
        ...(check && { score: check.score, check }),
      }
    }
    return [
      ...own.map((domain) => entry(domain, 'own')),
      ...rival.map((domain) => entry(domain, 'rival')),
      ...unique([...viewed.keys(), ...latest.keys()])
        .filter((domain) => !seen.has(domain))
        .map((domain) => entry(domain, 'recent')),
    ]
  }, [data.sites, site.organizationId, home, [...members.hosts].join(), recent.data, checks.data])
  const found = words ? all.filter((item) => item.domain.includes(words)) : all
  // Without a hit the suggestions stay, so nothing turns empty.
  const none = !found.length
  const hits = none ? all : found
  const flat = !!words && !none
  // Each group gets its share of the room, what one leaves goes to the others.
  const shown = useMemo(() => {
    if (flat) return hits.slice(0, room)
    const queues = (['own', 'rival', 'recent'] as const)
      .map((from) => hits.filter((item) => item.from === from))
      .filter((queue) => queue.length)
    const rows = room + 1 - queues.length
    const taken = new Set<Suggestion>()
    for (let i = 0; taken.size < Math.min(rows, hits.length); i++)
      for (const queue of queues) if (queue[i] && taken.size < rows) taken.add(queue[i]!)
    return hits.filter((item) => taken.has(item))
  }, [hits, flat, room])
  const details = useSummaries(
    shown.filter((item) => item.visits === undefined).map((item) => item.domain),
    market,
    kind === 'domain',
  )
  return {
    all,
    hits,
    none,
    flat,
    shown: shown.map((item) => ({ ...item, ...details.get(item.domain) })),
    checks,
    loading: members.pending || (kind === 'links' ? checks.isPending : recent.isPending),
    failed: kind === 'links' ? checks.isError : recent.isError,
  }
}

type Summary = z.infer<typeof DomainSuggestion>
// Saved day, visits and their course for the rows on screen.
function useSummaries(domains: string[], market: Market, enabled: boolean) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const asked = domains.slice(0, domainLimit)
  const summaries = useQuery({
    queryKey: ['dc-summaries', generation, site.workspaceId, site.accessRevision, market, asked],
    enabled: enabled && asked.length > 0 && !!site.modules?.includes('keywords'),
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api.modules({ domains: asked, group: 'keywords', market, summaryOnly: true }, signal),
  })
  const items: Summary[] = summaries.data?.items ?? []
  return new Map(
    items.map(({ domain, day, visits, trend }) => [domain, { day: day ?? undefined, visits, trend }]),
  )
}

const presentDay = (modules: readonly ModuleStatus[]) =>
  modules
    .flatMap((m) => m.day ?? [])
    .toSorted()
    .at(-1)

// What is saved of the chosen domain and the price of what is not.
function useSaved(kind: ChooserKind, domain: string | undefined, market: Market) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const settled = useSettled(domain, 350)
  const asked = groups[kind].filter((group) => site.modules?.includes(group))
  const statuses = useQueries({
    queries: asked.map((group) => ({
      queryKey: [
        ...['dv-status', generation, site.workspaceId, site.accessRevision],
        ...[settled, market, group, []],
      ],
      enabled: !!settled,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.status({ domain: settled!, group, market, rivals: [] }, signal),
    })),
  })
  const checking = domain !== settled || statuses.some((q) => q.isFetching && !q.data)
  const answers = statuses.flatMap((q) => q.data ?? [])
  const modules = checking ? [] : answers.flatMap((answer) => answer.modules)
  // Links are sold in packages on their own page, and so are the values of the other supplier
  // when that one leads. The window then only shows what is saved.
  const other = useLeading('domainSnapshot') === 'seranking'
  const canBuy = kind === 'domain' && !other && answers.some((answer) => answer.canBuy)
  const parts = partsOf[kind]
    .filter((part) => kind === 'links' || asked.length > 1 || part.key !== 'links')
    .map(({ key, label, modules: names }): ChoicePart => {
      const own = modules.filter((m) => names.includes(m.module))
      const day = presentDay(own)
      const running = own.some((m) => m.state === 'running')
      const due = day || running || !canBuy ? [] : own.filter((m) => m.price)
      return {
        key,
        label,
        day,
        running,
        cents: due.length ? due.reduce((sum, m) => sum + (m.price?.maximumCents ?? 0), 0) : undefined,
        lines: due.map((m) => ({ module: m.module })),
      }
    })
  return {
    parts,
    modules,
    checking,
    error: checking ? undefined : statuses.find((q) => q.isError)?.error,
    // Without a status nothing is known, so the page asks as before.
    opened: answers.some((answer) => answer.opened.domainOverview),
    refetch: () => {
      for (const q of statuses) q.refetch().catch(() => undefined)
    },
  }
}

export function useDomainChoice({
  kind,
  current,
  room,
  open,
}: {
  kind: ChooserKind
  // What the page shows now. The field opens with it.
  current: ChosenDomain
  // Rows of the list that fit under one heading.
  room: number
  open: (chosen: ChosenDomain) => void
}) {
  const [entry, setEntry] = useState<TargetEntry>({
    text: targetText(current.domain, current.part),
    scope: current.part?.scope,
  })
  // What narrows the list. Without typing it shows everything.
  const [typed, setTyped] = useState('')
  const [market, setMarket] = useState(current.market)
  const [order, setOrder] = useState<Line[]>()
  const input = readDomainInput(entry.text)
  const read = input.kind === 'domain' ? readAgain(entry, current.domain, current.part) : undefined
  const list = useSuggestions(kind, market, typed.trim().toLowerCase(), room)
  const domain = read && !read.refused ? read.domain : undefined
  const saved = useSaved(kind, domain, market)
  const listed = list.shown.find((item) => item.domain === domain)
  const known = listed ?? list.all.find((item) => item.domain === domain)
  const extra = useSummaries(
    domain && !listed && !saved.checking ? [domain] : [],
    market,
    kind === 'domain',
  ).get(domain ?? '')
  const missing = saved.parts.filter((part) => !part.day && !part.running)
  const due = missing.flatMap((part) => part.lines)
  const chosen = domain ? { domain, part: read?.target, market } : undefined
  const byKey = new Map(saved.modules.map((m) => [lineKey(m), m]))
  const regular = new Set<string>(partsOf[kind].flatMap((part) => part.modules))
  const profile = useProfileApi()
  const queries = useQueryClient()
  const [opening, setOpening] = useState(false)
  const [wish, setWish] = useState<{ domain: string; act: 'show' | 'enter' }>()
  // Looking at saved parts opens them for good and remembers the visit. A domain without any
  // data keeps the first offer of the page.
  const show = async () => {
    if (!chosen || opening) return
    if (saved.checking) return setWish({ domain: chosen.domain, act: 'show' })
    if (kind === 'domain' && saved.parts.some((part) => part.day)) {
      setOpening(true)
      const visit = profile
        .opened({ domain: chosen.domain, surface: 'domainOverview' })
        .then(() => queries.invalidateQueries({ queryKey: ['dv-status'] }))
        .catch(() => undefined)
      if (!saved.opened) await visit
    }
    open(chosen)
  }
  const buy = due.length ? () => setOrder(due) : undefined
  // Nothing is saved yet and nothing is on its way.
  const fresh = missing.length === saved.parts.length
  const enter = () => {
    if (saved.checking) setWish(domain ? { domain, act: 'enter' } : undefined)
    else if (fresh && buy) buy()
    else show().catch(() => undefined)
  }
  // Someone who is faster than the check goes on as soon as its answer is there.
  const waiting = !!domain && wish?.domain === domain
  useEffect(() => {
    if (!waiting || saved.checking) return
    setWish(undefined)
    if (wish.act === 'enter') enter()
    else show().catch(() => undefined)
  })
  const buyScope: BuyScope | undefined = order &&
    chosen && {
      domain: chosen.domain,
      market,
      today: new Date().toISOString().slice(0, 10),
      docs: emptyDocs(),
      order,
      modules: saved.modules.filter((m) => regular.has(m.module)),
      price: (line) =>
        regular.has(line.module) ? byKey.get(lineKey(line))?.price?.maximumCents : undefined,
      rowsOf: (line) => byKey.get(lineKey(line))?.price?.rows,
      isDue: (line) => !!byKey.get(lineKey(line))?.price,
      savedOn: (module) => byKey.get(lineKey({ module }))?.day ?? undefined,
      closeOrder: () => setOrder(undefined),
      ordered: () => open(chosen),
      refresh: saved.refetch,
    }
  return {
    kind,
    entry,
    input,
    read,
    market,
    setMarket,
    ...{ list, known: known && { ...known, ...extra }, extra },
    ...{ parts: saved.parts, checking: !!domain && saved.checking, error: saved.error },
    missing: missing.length,
    fresh,
    dueCents: due.length ? missing.reduce((sum, part) => sum + (part.cents ?? 0), 0) : undefined,
    retry: saved.refetch,
    typed,
    type: (text: string) => {
      setEntry({ text })
      setTyped(text)
      setWish(undefined)
    },
    pick: (domain: string) => {
      setEntry({ text: domain })
      setWish(undefined)
    },
    scope: (scope: FieldScope) => setEntry({ ...entry, scope }),
    opening: opening || waiting,
    enter,
    show:
      chosen &&
      (() => {
        show().catch(() => undefined)
      }),
    buy,
    buyScope,
  }
}
export type DomainChoice = ReturnType<typeof useDomainChoice>

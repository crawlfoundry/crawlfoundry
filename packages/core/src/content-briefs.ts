import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BriefId,
  BriefPreview,
  BriefRequest,
  BriefsQuery,
  ContentBrief,
  ContentBriefBody,
  ContentBriefs,
  ContentGap,
} from '@crawlfoundry/contracts/agent/content'
import { linkable, readablePath, words } from '@crawlfoundry/contracts/content-signals'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  agentContext,
  content,
  domainProfile,
  keywordInsights,
  keywords,
  serpLookups,
  knowledge,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { inventory, optional, pagePath, siteUrl, type Inventory } from './content.ts'
import { finder } from './content-links.ts'
import { readingMetrics } from './keyword-discovery-sources.ts'
import { fold } from './keyword-discovery-text.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { newestPage, subjectOf } from './result-pages.ts'
import type { LookupHit } from './serp-lookups.ts'
import { trashService } from './trash.ts'

// A briefing gathers what is already stored about one keyword, with source and date. It
// fetches nothing, buys nothing and writes no text. What is missing is named, so the
// result pages can be ordered separately and a new briefing can be made afterwards.

type Body = ContentBriefBody
const chars = 3000

// Volume and intent wherever this website keeps them: at the saved keyword, in earlier research
// or in the keyword list of a domain. The first source that knows a figure answers.
async function storedFigures(tx: Tx, s: Scope, { market, keyword }: Pick<Body, 'market' | 'keyword'>) {
  const [saved] = await keywords.existing(tx, s, market, [keyword])
  const detail = saved && (await keywords.detail(tx, s, saved.id))
  const found: { value: unknown; at: number; source: string }[] = []
  const metrics = detail?.entry.metrics
  if (metrics) found.push({ value: metrics.value, at: metrics.observedAt, source: metrics.source })
  // Those two know whole countries only.
  if (market.location === null) {
    const normalized = normalize(keyword)
    const key = fold(keyword)
    const phrases = [{ normalized, key }]
    const known = (await keywordInsights.stored(tx, s, { ...market, phrases })).get(normalized)
    if (known) found.push({ value: known.value, at: known.at, source: 'research' })
    const listed = await domainProfile.phraseStats(tx, s, { ...market, key })
    if (listed) found.push({ value: listed.value, at: listed.observed_at, source: 'domain_list' })
  }
  const figure = <K extends 'volume' | 'intent'>(name: K) => {
    for (const { value: stored, at, source } of found) {
      const value = readingMetrics(stored)?.[name]
      if (value != null) return { value, at, source, purchased: source !== 'file' }
    }
    return null
  }
  return { id: saved?.id, any: found.length > 0, volume: figure('volume'), intent: figure('intent') }
}

async function searchResults(tx: Tx, s: Scope, body: Body) {
  const read = await optional(tx, s, 'keywords', async (part) => {
    const figures = await storedFigures(part, s, body)
    const subject = subjectOf({ ...body.market, phrase: body.keyword })
    const results = await newestPage(part, s, subject, figures.id)
    return {
      ...figures,
      results,
      hidden: !results && (await serpLookups.withheld(part)),
      // Bought figures that stay in the app. Buying them again would not help.
      withheld: await agentContext.withheldKeywordData(part, s),
    }
  })
  const gap = (part: ContentGap['part'], reason: ContentGap['reason']) => {
    body.missing.push({ part, reason })
  }
  if (!read) {
    for (const part of ['volume', 'intent', 'results', 'questions'] as const) gap(part, 'no_right')
    return
  }
  const { results, withheld, hidden, any, volume, intent } = read.value
  const kept = { metrics: withheld.includes('metrics'), serp: hidden || withheld.includes('serp') }
  body.volume = volume
  body.intent = intent
  const figures = { volume, intent }
  for (const part of ['volume', 'intent'] as const) {
    const figure = figures[part]
    if (figure) body.sources.push({ part, source: figure.source, at: figure.at })
    else gap(part, any ? 'not_delivered' : kept.metrics ? 'not_shared' : 'not_measured')
  }
  // Fetched figures without a volume would come back without one.
  if (!any && !kept.metrics) body.open.push('fetch_metrics')
  if (!results || results.expired) {
    gap('results', kept.serp ? 'not_shared' : 'not_measured')
    gap('questions', kept.serp ? 'not_shared' : 'not_measured')
    if (!kept.serp) body.open.push('fetch_results')
    return
  }
  const { at, source, lookup, hits, questions, related, types } = results
  const origin = { at, source, purchased: lookup !== null || source === 'provider' }
  body.results = {
    items: hits
      .flatMap(({ position, url, title }: LookupHit) =>
        url ? [{ position, url: url.slice(0, 1100), title }] : [],
      )
      .slice(0, 20),
    types,
    ...(lookup && { lookupId: lookup }),
    ...origin,
  }
  body.sources.push({ part: 'results', source, at })
  body.related = related
  if (questions.length) {
    body.questions = { items: questions, ...origin }
    body.sources.push({ part: 'questions', source, at })
    body.open.push('answer_questions')
  } else gap('questions', 'not_delivered')
}

async function companyFacts(tx: Tx, s: Scope, body: Body) {
  const read = await optional(tx, s, 'knowledge', async (part) => ({
    facts: await knowledge.facts(part, s, 100, body.keyword, 'brief'),
    unreviewed: await knowledge.unreviewed(part, s),
  }))
  if (!read) {
    body.missing.push({ part: 'facts', reason: 'no_right' })
    return
  }
  const { facts, unreviewed } = read.value
  const subject = new Set(words(body.keyword).filter((word) => word.length > 2))
  // Facts somebody entered for this keyword or one of its questions (content-plan.ts).
  const asked = new Set([body.keyword, ...(body.questions?.items ?? [])].map(normalize))
  const profile: Body['facts'] = []
  const rules: Body['facts'] = []
  const notes: { row: Body['facts'][number]; rank: number }[] = []
  for (const { id, title, updatedAt, body: value } of facts) {
    const base = { documentId: id, title, at: updatedAt }
    if (value.kind === 'profile')
      for (const category of ['brand', 'offer', 'audience', 'tone'] as const) {
        const text = value[category]
        if (text) profile.push({ ...base, category, text: text.slice(0, chars), origin: null })
      }
    else {
      const { category = 'other', content, origin } = value
      if (category === 'rule' || category === 'tone') {
        rules.push({ ...base, category, text: content, origin })
        continue
      }
      const about = new Set(words([title, ...value.tags, value.content].join(' ')))
      const shared = [...subject].filter((word) => about.has(word)).length
      notes.push({
        row: { ...base, category, text: content.slice(0, chars), origin },
        rank: shared * 2 + (category === 'fact' && asked.has(normalize(title)) ? 1000 : 0),
      })
    }
  }
  notes.sort((a, b) => b.rank - a.rank || b.row.at - a.row.at)
  const slots = 30 - profile.length
  const reserved = Math.min(Math.floor(slots / 2), notes.filter(({ rank }) => rank > 0).length)
  const guidance = rules.slice(0, slots - reserved)
  body.facts = [
    ...profile,
    ...guidance,
    ...notes.slice(0, slots - guidance.length).map(({ row }) => row),
  ]
  const newest = Math.max(0, ...body.facts.map(({ at }) => at))
  if (newest) body.sources.push({ part: 'facts', source: 'knowledge', at: newest })
  else body.missing.push({ part: 'facts', reason: 'not_measured' })
  if (!profile.length) body.open.push('confirm_company')
  if (unreviewed) body.open.push('review_facts')
}

// Own pages about the words of the keyword, the closest first. Endings and compounds count,
// as in "Hochbeet" and "Hochbeete". Words on nearly every page lead nowhere.
const folded = (value: string) => fold(value).split(' ').filter(Boolean)
const sameTopic = (a: string, b: string) => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return short === long || (short.length >= 5 && long.startsWith(short))
}
function relatedPages(site: Inventory, keyword: string, own: string | undefined): Body['linkTargets'] {
  const find = finder(site)
  const wanted = words(keyword)
    .filter((word) => word.length > 2 && !find.generic([word]))
    .map(fold)
  return site.pages
    .flatMap((page) => {
      if (page.path === own || !linkable(page)) return []
      const said = [...find.wordsOf(page)].flatMap(folded)
      const queries = find.queries(page)
      const asked = queries.flatMap((row) => row.words.flatMap(folded))
      const [inPage = 0, inSearch = 0] = [said, asked].map(
        (known) => wanted.filter((word) => known.some((other) => sameTopic(word, other))).length,
      )
      if (!inPage && !inSearch) return []
      const title = page.facts?.title ?? null
      const query = queries.find((row) => row.words.length && !find.generic(row.words))
      const anchor = query?.query.query ?? title ?? pageName(page.path)
      return [{ page, rank: inPage * 2 + inSearch, target: { url: page.url, title, anchor } }]
    })
    .sort(
      (a, b) =>
        b.rank - a.rank || b.page.incoming - a.page.incoming || a.page.path.localeCompare(b.page.path),
    )
    .slice(0, 5)
    .map(({ target }) => target)
}
// The last part of an address in words, where a page has no title.
const pageName = (path: string) =>
  words(readablePath(path).split('/').filter(Boolean).at(-1) ?? '').join(' ') || path

function ownPages(site: Inventory, body: Body, own: string | undefined) {
  const { audit, search, missing } = site.basis
  const reasons = new Map(missing.map(({ part, reason }) => [part, reason]))
  body.missing.push(...missing)
  if (!audit) body.open.push('run_audit')
  if (reasons.get('search') === 'not_connected') body.open.push('connect_search')
  const wanted = words(body.keyword)
  const covers = (query: string) => {
    const known = new Set(words(query))
    return wanted.every((word) => known.has(word))
  }
  // Own pages that are found for the keyword or a longer form of it.
  body.overlaps = site.search
    .landings()
    .flatMap(({ path, matches }) => {
      const [best] = matches
        .filter(({ query }) => query.impressions > 0 && covers(query.name))
        .sort((a, b) => b.query.impressions - a.query.impressions)
      if (!best || path === own) return []
      const { name, clicks, impressions, position } = best.query
      return [{ url: siteUrl(site, path), query: name, clicks, impressions, position }]
    })
    .sort((a, b) => b.impressions - a.impressions || a.url.localeCompare(b.url))
    .slice(0, 20)
  if (search && body.overlaps.length)
    body.sources.push({ part: 'overlaps', source: 'search_console', at: search.fetchedAt })
  if (body.overlaps.length && own === undefined) body.open.push('choose_page')

  body.linkTargets = relatedPages(site, body.keyword, own)
  if (audit && body.linkTargets.length)
    body.sources.push({ part: 'links', source: 'site_audit', at: audit.checkedAt })
}

export function prepareBrief(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: BriefRequest,
) {
  const { keyword, url, market, notes, outline } = BriefRequest.parse(input)
  return moduleQuery('content', db, actor, workspace, BriefPreview, async (tx, s) => {
    const site = await inventory(tx, s)
    const own = url === undefined ? undefined : pagePath(site, url)
    if (own?.startsWith('//'))
      throw new Fault('invalid_request', { fields: [{ path: 'url', issue: 'invalid_value' }] })
    const address = own === undefined ? null : siteUrl(site, own)
    // A path fits the request and can still be too long together with its website.
    if (!ContentBriefBody.shape.url.safeParse(address).success)
      throw new Fault('invalid_request', { fields: [{ path: 'url', issue: 'invalid_value' }] })
    const body: Body = {
      keyword,
      url: address,
      market: market ?? {
        ...(await content.place(tx, s)),
        device: 'desktop',
        engine: 'google',
        location: null,
      },
      ...{ notes: notes ?? null, outline: outline ?? [] },
      ...{
        volume: null,
        intent: null,
        questions: null,
        related: [],
        results: null,
        facts: [],
        linkTargets: [],
      },
      ...{ overlaps: [], open: [], missing: [], sources: [] },
    }
    await searchResults(tx, s, body)
    await companyFacts(tx, s, body)
    ownPages(site, body, own)
    return { workspaceId: s.site, body }
  })
}
// Stores what prepareBrief shows at this moment.
export async function createBrief(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: BriefRequest,
  id = BriefId.parse(randomUUID()),
) {
  const { body } = await prepareBrief(db, actor, workspace, input)
  await moduleCommand('content', db, actor, workspace, async (tx, s) => {
    const result = await content.saveBrief(tx, s, id, body)
    if (result !== 'saved') throw new Fault(result)
  })
  return readBrief(db, actor, workspace, id)
}
export function removeBriefTopic(db: Database, actor: Principal, site: WorkspaceId, id: BriefId) {
  return trashService(db).putFound(actor, site, 'content.brief', async (tx, s) => {
    const { items } = await content.briefs(tx, s, { limit: 5000, offset: 0 })
    const selected = items.find((item) => item.briefId === id)
    if (!selected) throw new Fault('not_found')
    const topic = normalize(selected.keyword)
    return items.filter((item) => normalize(item.keyword) === topic).map((item) => item.briefId)
  })
}

export function listBriefs(db: Database, actor: Principal, workspace: WorkspaceId, input: BriefsQuery) {
  const query = BriefsQuery.parse(input)
  return moduleQuery('content', db, actor, workspace, ContentBriefs, async (tx, s) => ({
    workspaceId: s.site,
    ...(await content.briefs(tx, s, query)),
  }))
}
export function readBrief(db: Database, actor: Principal, workspace: WorkspaceId, id: BriefId) {
  return moduleQuery('content', db, actor, workspace, ContentBrief, async (tx, s) => {
    const row = await content.brief(tx, s, BriefId.parse(id))
    if (!row) return undefined
    const { withheld, body, ...rest } = row
    // Only a saved keyword proves by its order what may leave the app. Every other figure
    // is looked up again, so the caller gets it where the list itself is open to them.
    const again = (['volume', 'intent'] as const).filter((part) => withheld[part] === 'not_shared')
    const now = again.length
      ? await optional(tx, s, 'keywords', (part) => storedFigures(part, s, body))
      : undefined
    for (const part of again) {
      const figure = now?.value[part]
      const kept = body.sources.find((source) => source.part === part)
      if (!figure || !kept || figure.at !== kept.at || figure.source !== kept.source) continue
      Object.assign(body, { [part]: figure })
      delete withheld[part]
    }
    const missing = Object.entries(withheld).map(([part, reason]) => ({
      part: part === 'overlaps' ? ('search' as const) : ContentGap.shape.part.parse(part),
      reason,
    }))
    return { ...rest, body: { ...body, missing: [...missing, ...body.missing] } }
  })
}

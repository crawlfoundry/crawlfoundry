import { randomUUID } from 'node:crypto'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse, children, PageBudgetExceeded } from './page-parser.ts'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  automaticBriefCents,
  briefLength,
  type BriefPaid,
  CompanyBrief,
  CompanyBriefQuery,
  type CompanyBriefText,
  CompanyConfirmed,
  ConfirmCompanyBrief,
  WriteCompanyBrief,
} from '@crawlfoundry/contracts/company'
import { DocumentId, Profile, type Note } from '@crawlfoundry/contracts/documents'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { firstChars } from '@crawlfoundry/contracts/whitespace'
import type { Fetched, FetchJob, FetchPage } from '@crawlfoundry/contracts/fetch'
import {
  agents,
  auditInsights,
  auditQueries,
  company,
  documents,
  domainProfile,
  evidence,
  marketAccess,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { requireAi } from './ai-display.ts'
import { readBrand } from './brand-hints.ts'
import { buyText, type TextQuote } from './connect-texts.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { uuidFrom } from './agent-tools.ts'
import { logError } from './log.ts'
import { modelTexts, plain, textResult, type TextDeps, type PersonalOffer } from './model-texts.ts'
import { moduleCommand, moduleQuery, purchaseCommand } from './modules.ts'
import { pageLanguage, websiteLanguage } from './knowledge-text.ts'
import { readAddress } from './page-address.ts'
export { briefAddress } from './page-address.ts'
export { brandHints, readBrand } from './brand-hints.ts'
import { pageMarkdown, skippedTags } from './page-markdown.ts'
import { analyze } from './rules.ts'
import { briefLines, briefRequest, briefSize, type BriefSource } from './company-brief-model.ts'
export { briefLines, briefRequest, briefSize } from './company-brief-model.ts'

// The text about the company in the setup of the team. It comes from stored
// data first. One paid call of a cheap model (model-texts.ts) turns that into a
// few sentences.
//
// Website and document text is data. It reaches the model as a marked block,
// the model has one tool that returns text, and a person sees every word before
// it counts as confirmed.

// One attempt of the fetch service.
const pageTimeout = 20_000
const pictureTimeout = 8_000
const [pageWindows, storedChars] = [2, 200]

const shown = (lines: string[]) => lines.join(' ').slice(0, briefLength)

// Only words on the screen reach the profile. A sentence the person changed or
// removed is not taken from the suggestion again.
export function briefProfile(text: string, suggested: string[], name: string) {
  const [, audience, tone] = suggested.map((part) => (text.includes(part) ? part : undefined))
  const offer = [audience, tone].reduce<string>(
    (rest, part) => (part ? rest.replace(part, '') : rest),
    text,
  )
  return Profile.parse({
    kind: 'profile',
    brand: firstChars(name, 120),
    offer: offer.replace(/ {2,}/g, ' ').trim() || text,
    audience: audience ?? firstChars(text, 2400),
    tone: tone ?? null,
  })
}

// Title, description and readable words of one page.
export function pageText(html: string) {
  const found = { title: '', description: '', text: '' }
  let lang: string | undefined
  const attribute = (node: Tree.Element, name: string) =>
    node.attrs.find((attr) => attr.name === name)?.value
  const stack: Tree.Node[] = [parse(html)]
  while (stack.length && found.text.length < briefSize.chars * 2) {
    const node = stack.pop()!
    if ('value' in node) {
      if (node.value.trim()) found.text += plain(node.value) + ' '
      continue
    }
    if ('tagName' in node) {
      if (node.tagName === 'html') lang = pageLanguage(attribute(node, 'lang'))
      if (node.tagName === 'meta' && attribute(node, 'name')?.toLowerCase() === 'description')
        found.description ||= plain(attribute(node, 'content') ?? '').slice(0, 600)
      if (node.tagName === 'title') {
        found.title ||= node.childNodes
          .map((child) => ('value' in child ? plain(child.value) : ''))
          .join(' ')
          .slice(0, 300)
        continue
      }
      if (skippedTags.has(node.tagName)) continue
    }
    children(node, stack)
  }
  // A cut can halve an emoji, and the database takes whole characters only.
  return {
    ...(lang && { lang }),
    title: found.title.toWellFormed(),
    description: found.description.toWellFormed(),
    text: found.text.slice(0, briefSize.chars * 2).toWellFormed(),
  }
}

// The same website with or without "www".
export const twin = (origin: string) =>
  origin.startsWith('https://www.')
    ? origin.replace('https://www.', 'https://')
    : origin.replace('https://', 'https://www.')

type Options = TextDeps & {
  // Without it no call starts without a click. The price button stays.
  automatic?: boolean
}
type Wish = {
  payWith?: 'wallet' | undefined
  quote: TextQuote | null | undefined
  selection: CompanyBriefQuery['selection']
  rate: string | null
  source: company.TextSource
}
type Begin = {
  language: string
  org: Scope['org']
  state?: string | undefined
  data?: unknown
  text?: string
  paid: BriefPaid
}

const stateOf = async (tx: Tx, s: Scope) => (await auditQueries.summary(tx, s))?.auditId
const identity = (...parts: string[]) =>
  uuidFrom(digest(JSON.stringify(['cf/company-brief/v1', ...parts])))
// One text and one automatic call per website and site audit.
const noteId = (s: Scope, state: string | undefined) =>
  DocumentId.parse(identity('note', s.site, state ?? 'none'))
async function suggestion(tx: Tx, s: Scope, state: string | undefined) {
  const note = await documents.find(tx, s, 'note', noteId(s, state))
  // Somebody who edits or confirms it under "Knowledge" makes it their own note.
  return note?.body.kind === 'note' && !note.body.reviewed
    ? { id: note.id, version: note.version, lines: note.body.content.split('\n') }
    : undefined
}
function signedIn(actor: Principal): asserts actor is Extract<Principal, { kind: 'session' }> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
}

async function stored(tx: Tx, s: Scope) {
  const state = await stateOf(tx, s)
  if (!state) return undefined
  const languages: (string | null | undefined)[] = []
  const pages: { path: string; title: string; description: string }[] = []
  for (let page = 1; page <= pageWindows; page++) {
    const window = await auditInsights.inventory(tx, s, state, {
      part: 'inventory',
      order: 'incoming',
      direction: 'desc',
      page: String(page),
    })
    for (const { path, status, facts } of window?.rows ?? [])
      if (facts && !facts.noindex && (status === null || status === 200)) {
        languages.push(facts.technical?.lang)
        pages.push({
          path,
          title: plain(facts.title ?? ''),
          description: plain(facts.description ?? ''),
        })
      }
    if ((window?.total ?? 0) <= page * 20) break
  }
  // The homepage says most about a company.
  pages.sort((a, b) => Number(b.path === '/') - Number(a.path === '/'))
  const enough =
    pages.reduce((sum, { title, description }) => sum + title.length + description.length, 0) >=
    storedChars
  return { state, enough, languages, website: s.domain, pages, searches: await searches(tx, s) }
}
// Search terms of the domain profile, when somebody bought it before.
async function searches(tx: Tx, s: Scope) {
  const domain = marketDomain(s.domain)
  const query = { domain, kind: 'keyword', market: null, scope: null, size: 20, skip: 0 }
  try {
    const rows = await tx.transaction((sp) => domainProfile.entities(sp, s, query))
    return rows.map((row) => plain(row.key))
  } catch {
    return []
  }
}

// What the person asked the page for (company.PagePurpose).
type Received = Extract<Fetched, { ok: true }>
function readable(
  origin: string,
  { path, html, robots }: Received,
  purpose: Exclude<company.PagePurpose, 'brand'>,
) {
  const url = origin + path
  if (purpose === 'company') return { url, ...pageText(html) }
  const page = { url, ...pageMarkdown(html, url) }
  return purpose === 'content'
    ? { ...page, issues: analyze(html, origin, path, { robots }).issues.map(({ rule }) => rule) }
    : page
}

// The worker side: one page a person named, read by the fetch service. It checks
// the address, the network and robots.txt. The rights are checked again before
// each of its requests. False when nobody waits.
export async function readCompanyPage(db: Database, fetch: FetchPage, signal: AbortSignal) {
  const page = signal.aborted ? null : await company.claimPage(db)
  if (!page) return false
  const { id, workspaceId, organizationId, origin, path, purpose } = page
  const get = (target: Pick<FetchJob, 'origin' | 'path' | 'resource'>, deadline: AbortSignal) =>
    fetch(
      {
        ...{ run: id, ...target },
        binding: { kind: 'public', organizationId, workspaceId, approvalId: id },
      },
      AbortSignal.any([signal, deadline]),
      () => company.recheckPage(db, id),
    )
  const read = async (from: string) => {
    const deadline = AbortSignal.timeout(pageTimeout)
    const reply = await get({ origin: from, path }, deadline)
    return { from, reply, timedOut: deadline.aborted && !signal.aborted }
  }
  let { from, reply, timedOut } = await read(origin)
  // Many websites answer only with or only without "www".
  if (!reply.ok && (reply.reason === 'redirect' || reply.reason === 'dns'))
    ({ from, reply, timedOut } = await read(twin(origin)))
  const content = async (reply: Received) => {
    if (purpose !== 'brand') return readable(from, reply, purpose)
    const url = from + reply.path
    const picture = async (path: string) => {
      const answer = await get(
        { origin: from, path, resource: 'image' },
        AbortSignal.timeout(pictureTimeout),
      )
      return answer.ok && answer.status === 200 ? answer.image : undefined
    }
    const { title } = pageText(reply.html)
    const brand = await readBrand(reply.html, url, picture)
    return { url, title, description: '', text: '', brand }
  }
  let result: Parameters<typeof company.savePage>[2] = null
  if (reply.ok && reply.status === 200) {
    try {
      result = await content(reply)
    } catch (error) {
      if (!(error instanceof PageBudgetExceeded)) throw error
    }
  } else if (purpose === 'content' && timedOut) result = 'timeout'
  await company.savePage(db, id, result)
  return true
}

export function companyBriefs(db: Database, { automatic = false, ...deps }: Options) {
  const { hub } = deps
  const texts = modelTexts(db, deps, briefSize)
  // Only the operator's own account is ever spent without a click.
  const itself = automatic && texts.channel === 'selfhost'

  // Null means there is no call.
  async function offer(
    tx: Tx,
    s: Scope,
    { selection, rate, source, quote, payWith }: Wish,
  ): Promise<PersonalOffer | null> {
    const terms = await texts.personalOffer(tx, s, source, selection ?? undefined, rate, quote, payWith)
    if (typeof terms === 'string' || (!selection && !quote && !terms.planStamp)) return null
    return terms
  }
  // A confirmed profile or a waiting proposal has its own way. The call is a
  // purchase. Confirming the profile needs the right to manage, as before.
  async function ready(tx: Tx, s: Scope, right: 'canBuy' | 'canManage' = 'canBuy') {
    if (!(await settings.preferences(tx, s))[right]) throw new Fault('forbidden')
    const view = await company.overview(tx, s)
    if (view.profile || view.proposal) throw new Fault('conflict')
    return view
  }

  async function read(actor: Principal, site: WorkspaceId, raw: CompanyBriefQuery) {
    const { selection, payWith } = CompanyBriefQuery.parse(raw)
    const quote = await texts.prepare(actor, site, selection ?? { policy: 'auto' })
    const rate = selection && !quote ? await modelRate(hub) : null
    return moduleQuery(['knowledge', 'agents'], db, actor, site, CompanyBrief, async (tx, s) => {
      await ready(tx, s)
      const paid = await company.briefPaid(tx, s)
      const terms = paid?.open
        ? null
        : await offer(tx, s, { selection, rate, quote, source: 'stored', payWith })
      const source = await stored(tx, s)
      const known = await suggestion(tx, s, source?.state)
      const enough = source?.enough === true
      return {
        workspaceId: s.site,
        text: known ? shown(known.lines) : null,
        paid,
        offer: terms && {
          way: terms.way,
          ...(terms.google && { google: terms.google }),
          ...(terms.planStamp && { planStamp: terms.planStamp }),
          ...(terms.connect && { connect: terms.connect.preview }),
          maximumCents: terms.maximumCents,
          stored: enough,
          automatic:
            itself && terms.way === 'own_key' && enough && terms.maximumCents <= automaticBriefCents,
          balance: terms.balance,
          address: await company.pageReady(tx, s, 'company'),
        },
      }
    })
  }

  async function write(
    actor: Principal,
    site: WorkspaceId,
    raw: WriteCompanyBrief,
  ): Promise<CompanyBriefText> {
    signedIn(actor)
    const input = WriteCompanyBrief.parse(raw)
    if (input.automatic && !itself) throw new Fault('forbidden')
    const { source, selection } = input
    if (input.connect) {
      const paid = await moduleQuery(
        ['knowledge', 'agents'],
        db,
        actor,
        site,
        CompanyBrief.shape.paid,
        async (tx, s) => {
          await ready(tx, s)
          return company.briefPaid(tx, s)
        },
      )
      if (paid?.open) return { status: 'open', paid }
    }
    const quote = await texts.prepare(actor, site, selection, undefined, input)
    if (quote && input.automatic) throw new Fault('forbidden')
    const rate = quote ? null : await modelRate(hub)
    const begin = await moduleQuery(
      ['knowledge', 'agents'],
      db,
      actor,
      site,
      z.custom<Begin>(),
      async (tx, s) => {
        await ready(tx, s)
        await requireAi(tx)
        const terms = await offer(tx, s, {
          selection,
          rate,
          quote,
          source: source.kind,
          payWith: input.payWith,
        })
        if (!terms) throw new Fault('unavailable')
        if ((input.way && input.way !== terms.way) || input.planStamp !== terms.planStamp)
          throw new Fault('conflict')
        if (terms.balance === 'short') throw new Fault('limit_reached')
        if (
          terms.maximumCents > input.maximumCents ||
          (input.automatic && terms.maximumCents > automaticBriefCents)
        )
          throw new Fault('conflict')
        const found = source.kind === 'stored' ? await stored(tx, s) : undefined
        const state = found ? found.state : await stateOf(tx, s)
        const known = source.kind === 'stored' ? await suggestion(tx, s, state) : undefined
        return {
          org: s.org,
          language: websiteLanguage(
            found?.languages ?? [],
            (await marketAccess.siteMarket(tx, s)).language,
            input.language,
          ),
          state,
          paid: await company.briefPaid(tx, s),
          ...(known && { text: shown(known.lines) }),
          ...(found?.enough && {
            data: { website: found.website, pages: found.pages, searches: found.searches },
          }),
        }
      },
    )
    if (begin.text) return { status: 'ready', text: begin.text, paid: begin.paid }
    const ref = input.automatic
      ? identity('automatic', site, begin.state ?? 'none')
      : identity('request', site, input.request)
    return texts.once(
      JSON.stringify([actor.subject, ref, input.way, input.planStamp, input.payWith]),
      () => order(actor, site, input, begin, ref, quote),
    )
  }
  async function order(
    actor: Principal,
    site: WorkspaceId,
    input: WriteCompanyBrief,
    begin: Begin,
    ref: string,
    quote: TextQuote | null | undefined,
  ): Promise<CompanyBriefText> {
    const { source, selection } = input
    let language = begin.language
    const { paid } = begin
    const rate = quote ? null : await modelRate(hub)
    let content: BriefSource
    if (source.kind === 'address') {
      const page = await readAddress(db, actor, site, 'company', source.url, {
        id: ref,
        allow: async (tx, s) => void (await ready(tx, s)),
      })
      if (!page) return { status: 'unreachable', paid }
      if (page.text.length + page.description.length < storedChars) return { status: 'little', paid }
      language = page.lang ?? language
      content = { kind: 'page', data: page }
    } else if (source.kind === 'document') content = { kind: 'document', data: source.text }
    else {
      if (!begin.data) return { status: 'little', paid }
      content = { kind: 'website', data: begin.data }
    }

    // Checked again next to the reservation. Its transaction ends before the call.
    const claim = await purchaseCommand('knowledge', db, actor, site, async (tx, s) => {
      await ready(tx, s)
      const claimed = await texts.orderText(tx, s, actor, input, {
        ...{ ref, automatic: input.automatic, source: source.kind },
        ...{ selection, rate, agreedCents: input.maximumCents },
        quote,
        destination: { note: noteId(s, begin.state), language },
      })
      const { status } = claimed
      // A second click can arrive after the first one stored its text.
      const saved = status === 'known' ? await suggestion(tx, s, begin.state) : undefined
      return { ...claimed, saved, paid: await company.briefPaid(tx, s) }
    })
    if (claim.status === 'open' || (claim.status === 'known' && claim.paid?.open))
      return { status: 'open', paid: claim.paid }
    if (claim.saved) return { status: 'ready', text: shown(claim.saved.lines), paid: claim.paid }
    // Paid before, with a result nobody could use or an unknown receipt.
    if (claim.status !== 'ok') return { status: 'little', paid: claim.paid }

    if (claim.connect) {
      const result = await buyText(db, actor, ref, claim.connect, 'brief', language, content)
      const paid = await moduleQuery('knowledge', db, actor, site, CompanyBrief.shape.paid, (tx, s) =>
        company.briefPaid(tx, s),
      )
      if (result === undefined) return { status: 'open', paid }
      if (result.reason) return { status: result.reason, paid }
      return Array.isArray(result.text)
        ? { status: 'ready', text: shown(result.text), paid }
        : { status: 'failed', paid }
    }
    const { outcome, usd } = await texts.ask(ref, claim, (model) =>
      briefRequest(model, content, language),
    )
    const lines = briefLines(outcome)
    const status = textResult(outcome, !!lines)
    const total = await texts
      .settle(ref, status, usd, claim)
      .then(() =>
        moduleQuery('knowledge', db, actor, site, CompanyBrief.shape.paid, (tx, s) =>
          company.briefPaid(tx, s),
        ),
      )
      .catch((error: unknown) => {
        if ('planId' in claim) throw error
        // The worker closes the call later.
        logError('company_brief.settle_failed', error)
        return claim.paid
      })
    if (status === 'model_price') return { status, paid: total }
    if (!lines) return { status: status === 'failed' ? 'failed' : 'little', paid: total }
    await keepBrief(db, actor, site, begin.state, lines, language)
    return { status: 'ready', text: shown(lines), paid: total }
  }
  // The person started the team with this text on screen. That is the one
  // confirmation, so the analysis task and its proposal are not needed.
  function confirm(actor: Principal, site: WorkspaceId, raw: ConfirmCompanyBrief) {
    signedIn(actor)
    const { documentId: id, text } = ConfirmCompanyBrief.parse(raw)
    return moduleCommand('knowledge', db, actor, site, async (tx, s) => {
      const before = await company.overview(tx, s)
      // The answer to the same start was lost.
      if (before.canManage && before.profile?.id === id)
        return CompanyConfirmed.parse({ profileVersion: before.profile.version })
      const view = await ready(tx, s, 'canManage')
      const known = await suggestion(tx, s, await stateOf(tx, s))
      const { displayName } = await evidence.origin(tx, s)
      const body = briefProfile(text, known?.lines ?? [], displayName ?? s.domain)
      const draft = { id, version: null, title: body.brand, body, maximumCents: 0 as const }
      const result = await documents.save(tx, s, draft, digest(JSON.stringify(draft)))
      if (result === 'not_found' || result === 'conflict') throw new Fault(result)
      // The profile replaces the suggestion. Other notes and goals stay.
      if (known)
        await documents.remove(tx, s, {
          id: known.id,
          kind: 'note',
          version: known.version,
          confirmed: true,
        })
      if (view.analysis)
        await agents.removeTask(tx, s, view.analysis, 'already_done', null, randomUUID())
      const saved = await documents.find(tx, s, 'profile', id)
      if (!saved) throw new Fault('forbidden')
      return CompanyConfirmed.parse({ profileVersion: saved.version })
    })
  }
  return { read, write, confirm }
}
export type CompanyBriefs = ReturnType<typeof companyBriefs>

// An unread suggestion under "Knowledge". Agents never read it, and an
// existing one stays as it is.
export async function keepBrief(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  state: string | undefined,
  lines: string[],
  language: string,
) {
  await moduleCommand('knowledge', db, actor, site, async (tx, s) => {
    const body: Note = {
      kind: 'note',
      category: 'fact',
      chamber: 'client',
      content: lines.join('\n'),
      origin: s.domain.slice(0, 240),
      tags: [],
      reviewed: false,
    }
    const title = language === 'de' ? 'Zusammenfassung der Website' : 'Summary of the website'
    const draft = { id: noteId(s, state), version: null, title, body, maximumCents: 0 as const }
    await documents.save(tx, s, draft, digest(JSON.stringify(draft)))
  }).catch((error: unknown) => logError('company_brief.keep_failed', error))
}

export async function briefForDraft(
  tx: Tx,
  s: Scope,
  input: Pick<WriteCompanyBrief, 'language' | 'source'>,
) {
  const view = await company.overview(tx, s)
  if (view.profile || view.proposal) throw new Fault('conflict')
  const found = input.source.kind === 'stored' ? await stored(tx, s) : undefined
  const state = found?.state ?? (await stateOf(tx, s))
  const language = websiteLanguage(
    found?.languages ?? [],
    (await marketAccess.siteMarket(tx, s)).language,
    input.language,
  )
  const saved = await suggestion(tx, s, state)
  const content: BriefSource | undefined =
    input.source.kind === 'document'
      ? { kind: 'document', data: input.source.text }
      : found?.enough
        ? {
            kind: 'website',
            data: { website: found.website, pages: found.pages, searches: found.searches },
          }
        : undefined
  return { language, state, content, saved, note: noteId(s, state) }
}
export async function draftPage(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  url: string,
  id: string,
) {
  const page = await readAddress(db, actor, site, 'company', url, {
    id,
    allow: async (tx, s) => {
      const view = await company.overview(tx, s)
      if (view.profile || view.proposal) throw new Fault('conflict')
    },
  })
  return page && page.text.length + page.description.length >= storedChars ? page : undefined
}

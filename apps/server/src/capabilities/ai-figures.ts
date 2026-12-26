import {
  AiSummary,
  Assistants,
  AssistantsInput,
  BrandReport,
  BrandReportInput,
  Changes,
  ChangesInput,
  Competitors,
  NoInput,
  OwnBrand,
  Results,
  ResultsInput,
  sample,
  SummaryInput,
  TopicRows,
  TopicsInput,
  VoiceInput,
  VoiceShare,
} from '@crawlfoundry/contracts/agent/ai-visibility'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { appSpeaks, isAppProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import {
  answersNamed,
  answerTable,
  listRivals,
  readAnswerChanges,
  readAnswerResults,
  readBrandReport,
  readOwnBrand,
  readTopics,
  readVisibilitySummary,
  readVoiceCourse,
  visibilityOf,
} from '@crawlfoundry/core'
import {
  answerGaps,
  at,
  cellOf,
  compared,
  link,
  measured,
  originOf,
  promptLink,
  selection,
  tallied,
} from './ai-query.ts'
import { wrong } from './execute.ts'
import { fitting, omit } from './measuring.ts'
import { slice } from './paging.ts'
import { capability, type Call } from './registry.ts'

// The figures of AI visibility: how often assistants name the brand and link to the website.

const calculated = 'calculated' as const

function verdictOf(
  domain: string,
  { total, change, comparison, origin, points: course }: VisibilitySummary,
) {
  if (!total) return 'No answer was measured in this period.'
  const { answers, mentioned, cited, assistants } = total
  const start = `${mentioned} of ${answers} answers from ${assistants.length} assistants name the brand, ${cited} link to ${domain} (${origin}).`
  const best = assistants.toSorted((a, b) => b.mentioned - a.mentioned)[0]
  const lead =
    best && assistants.length > 1 && best.mentioned
      ? ` ${best.model} names it most often, in ${best.mentioned} of ${best.answers}.`
      : ''
  // Without a period before, the course within this one is all there is to tell.
  const [first, last] = [course[0], course.at(-1)]
  const inside =
    first && last && first !== last
      ? ` Within the period it was named in ${first.mentioned} of ${first.answers} answers on ${first.day} and in ${last.mentioned} of ${last.answers} on ${last.day}. See ai_visibility_get {"view":"changes","day":"${last.day}","base":"${first.day}"} for changed answers.`
      : ''
  if (!change)
    return comparison.state === 'partial'
      ? `${start}${lead} Too few of the same questions were asked before, so no change is given.${inside}`
      : `${start}${lead} Nothing was measured in the period before.${inside}`
  const points = (value: number) => `${value > 0 ? '+' : ''}${value} points`
  return `${start}${lead} Against the period before: ${points(change.mentioned)} mentions, ${points(change.cited)} links.`
}
const voiceOf = (
  { reason, brandQuestions, brands, change }: VisibilitySummary['share'],
  most = Infinity,
) => ({
  ...{ reason, brandQuestions, changePoints: change },
  brands: brands.slice(0, most).map(({ id, domain, brand, mentioned, share: sharePercent }) => ({
    ...{ domain, brand, own: id === null, mentioned, sharePercent },
  })),
})

export const summary = capability({
  id: 'ai_visibility.summary',
  right: 'read',
  title: { de: 'KI-Sichtbarkeit im Überblick', en: 'AI visibility at a glance' },
  text: {
    de: 'Wie oft KI-Assistenten die Marke nennen und die Website verlinken, mit Vergleich, Verlauf, Assistenten und Quellen.',
    en: 'How often AI assistants name the brand and link to the website, with comparison, course, assistants and sources.',
  },
  input: SummaryInput,
  output: AiSummary,
  rest: { method: 'GET', path: '/ai/summary' },
  untrusted: ['sources.domain', 'verdict', 'shareOfVoice.brands.brand', 'assistants.model'],
  example: { period: '3m' },
  async run(call, input) {
    const { query, period } = await selection(call, input)
    const found = await readVisibilitySummary(call.db, call.actor, call.site.id, query)
    const { total, origin } = found
    const any = total !== null
    return {
      data: {
        verdict: verdictOf(call.site.domain, found),
        ...{ questions: found.questions, origin, origins: found.origins },
        total: total && tallied(total),
        ...{ change: found.change, comparison: compared(found.comparison) },
        assistants: (total?.assistants ?? []).map((row) => ({
          ...{ provider: row.provider, model: row.model, ...tallied(row) },
        })),
        points: found.points.slice(-30).map(({ day, ...row }) => ({ day, ...tallied(row) })),
        sources: (total?.sources ?? []).slice(0, 10),
        shareOfVoice: voiceOf(found.share, 6),
        ...{ counting: found.counting, running: found.running },
      },
      period,
      asOf: found.points.at(-1)?.at,
      source: calculated,
      missing: await answerGaps(call, {
        ...{ any, period: query.period, origin: query.origin },
        fields: ['total', 'change', 'assistants', 'points'],
      }),
      link,
    }
  },
})
export const shareOfVoice = capability({
  id: 'ai_visibility.share_of_voice',
  right: 'read',
  title: { de: 'Anteil an allen Nennungen', en: 'Share of voice' },
  text: {
    de: 'Welcher Teil aller Markennennungen auf die eigene Marke und auf jeden Wettbewerber entfällt, auch im Verlauf.',
    en: 'Which part of all brand mentions goes to the own brand and to each competitor, with its course.',
  },
  input: VoiceInput,
  output: VoiceShare,
  rest: { method: 'GET', path: '/ai/share-of-voice' },
  untrusted: ['brands.brand'],
  example: { period: '3m', interval: 'month' },
  async run(call, input) {
    const { query, interval, period } = await selection(call, input)
    const { topic } = input
    const found = await readVoiceCourse(call.db, call.actor, call.site.id, {
      ...{ ...query, interval, ...(topic && { topic }) },
    })
    // A tool shows the own brand and its five strongest rivals.
    const most = call.channel === 'mcp' ? 6 : Infinity
    const voices = voiceOf(found.share, most)
    const shown = new Set(voices.brands.map(({ domain }) => domain))
    return {
      data: {
        ...{ origin: found.origin, comparison: compared(found.comparison), ...voices },
        points: found.points.map(({ from, answers, brands }) => ({
          ...{ from, answers },
          brands: brands
            .filter(({ domain }) => shown.has(domain))
            .map(({ domain, mentioned, share: sharePercent }) => ({ domain, mentioned, sharePercent })),
        })),
      },
      period: { ...period, interval },
      source: calculated,
      missing: await answerGaps(call, {
        ...{ any: found.points.length > 0, period: query.period, origin: query.origin },
        fields: ['brands', 'points'],
      }),
      link,
    }
  },
})

type Cell = Awaited<ReturnType<typeof answerTable>>[number]
const fits = (state: string | undefined) => (row: Cell) =>
  !state || (state === 'mentioned' ? row.mentioned : state === 'cited' ? row.cited : !row.mentioned)
// The most linked domains of one question a tool shows.
const sourceLimit = 5
export const results = capability({
  id: 'ai_visibility.results',
  right: 'read',
  paged: true,
  title: { de: 'Fragen gegen Assistenten', en: 'Questions against assistants' },
  text: {
    de: 'Je beobachteter Frage die neueste Antwort jedes Assistenten: genannt, verlinkt, Stelle, genannte Wettbewerber und die verlinkten Domains. Mit gap nur Fragen, bei denen niemand die Marke nennt.',
    en: 'For each watched question the newest answer of every assistant: named, linked, place, competitors named and the domains linked to. With gap only questions where nobody names the brand.',
  },
  input: ResultsInput,
  output: Results,
  rest: { method: 'GET', path: '/ai/results' },
  untrusted: [
    'items.question',
    'items.topic',
    'items.assistants.model',
    'items.assistants.competitors',
    'items.sources.domain',
  ],
  example: { period: '3m' },
  async run(call, { topic, provider, day, state, gap, ...input }) {
    const { query, period } = await selection(call, input)
    const asked = { ...query, ...(topic && { topic }), ...(day && { day }) }
    const { days, day: shown } = await readAnswerResults(call.db, call.actor, call.site.id, asked)
    const table = await answerTable(call.db, call.actor, call.site.id, asked)
    const rows = [...Map.groupBy(table, ({ prompt }) => prompt).values()].flatMap((all) => {
      if (gap && all.some(({ mentioned }) => mentioned)) return []
      const cells = all.filter((row) => !provider || row.provider === provider)
      const [first] = cells
      if (!first || !cells.some(fits(state))) return []
      return {
        ...{ promptId: first.prompt, question: first.question, topic: first.topic },
        ...at(measured(cells) ?? 0),
        ...{ answers: cells.length, mentioned: cells.filter((row) => row.mentioned).length },
        cited: cells.filter((row) => row.cited).length,
        assistants: cells
          .toSorted((a, b) => a.model.localeCompare(b.model))
          .map((row) => ({ provider: row.provider, model: row.model, ...cellOf(row) })),
      }
    })
    const { items, total, next } = fitting(
      call,
      slice(call.page, rows),
      ({ assistants }) => 6 + 3.5 * assistants.length,
    )
    const answers = items.flatMap(({ assistants }) => assistants.map(({ answerId }) => answerId))
    const named = new Map(
      (await answersNamed(call.db, call.actor, call.site.id, answers)).map((row) => [row.answer, row]),
    )
    const most = call.channel === 'mcp' ? sourceLimit : Infinity
    return {
      data: {
        ...{ days: days.slice(0, 30), day: shown },
        items: items.map(({ assistants, ...row }) => {
          const linked = Map.groupBy(
            assistants.flatMap(({ answerId }) => named.get(answerId)?.sources ?? []),
            (domain) => domain,
          )
          return {
            ...row,
            assistants: assistants.map((cell) => ({
              ...cell,
              competitors: named.get(cell.answerId)?.competitors ?? [],
            })),
            sources: [...linked]
              .map(([domain, found]) => ({ domain, answers: found.length }))
              .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain))
              .slice(0, most),
            sourceCount: linked.size,
          }
        }),
      },
      ...{ total, next, period, asOf: measured(table), source: calculated, link },
      missing: await answerGaps(call, {
        ...{ any: table.length > 0, period: query.period, origin: query.origin, fields: ['items'] },
      }),
    }
  },
})
const turn = (now: boolean, before: boolean) =>
  now === before ? null : now ? ('won' as const) : ('lost' as const)
export const changes = capability({
  id: 'ai_visibility.changes',
  right: 'read',
  paged: true,
  title: { de: 'Gewonnene und verlorene Antworten', en: 'Won and lost answers' },
  text: {
    de: 'Welche Antworten die Marke zwischen zwei Messtagen neu nennen oder verlinken und welche nicht mehr.',
    en: 'Which answers started or stopped naming the brand or linking to the website between two measured days.',
  },
  input: ChangesInput,
  output: Changes,
  rest: { method: 'GET', path: '/ai/changes' },
  untrusted: ['items.question', 'items.model'],
  example: { period: '3m' },
  async run(call, { topic, day, base, ...input }) {
    const { query, period } = await selection(call, input)
    const found = await readAnswerChanges(call.db, call.actor, call.site.id, {
      ...{ ...query, ...(topic && { topic }), ...(day && { day }), ...(base && { base }) },
    })
    const { items, total, next } = slice(call.page, found.rows)
    return {
      data: {
        ...{ day: found.day, base: found.base, compared: found.pairs },
        unpaired: found.unpaired,
        ...{ mentioned: found.mentioned, cited: found.cited, rank: found.rank },
        items: items.map(({ question, now, before }) => ({
          ...{ promptId: now.prompt, question, provider: now.provider, model: now.model },
          mentioned: turn(now.mentioned, before.mentioned),
          cited: turn(now.cited, before.cited),
          rank:
            now.mentionRank && before.mentionRank && now.mentionRank !== before.mentionRank
              ? { before: before.mentionRank, now: now.mentionRank }
              : null,
          ...{ answerId: now.id, earlierAnswerId: before.id },
        })),
      },
      ...{ total, next, period, source: calculated, link },
      missing: await answerGaps(call, {
        ...{ any: found.pairs > 0, period: query.period, origin: query.origin },
        fields: found.day ? ['base', 'items'] : ['day', 'base', 'unpaired', 'items'],
      }),
    }
  },
})
export const topics = capability({
  id: 'ai_visibility.topics',
  right: 'read',
  paged: true,
  title: { de: 'Themen', en: 'Topics' },
  text: {
    de: 'Themen der beobachteten Fragen mit Nennungen, Anteil, Veränderung und Gewicht. Suchen im Monat stehen getrennt davon. worthWorkFor nennt, wo sich Arbeit lohnt, important die von Hand markierten. Mit interval auch der Verlauf.',
    en: 'Topics of the watched questions with mentions, share of voice, its change and their weight. Monthly searches are a figure of their own. worthWorkFor names where work pays off, important those marked by hand. With interval also the course.',
  },
  input: TopicsInput,
  output: TopicRows,
  rest: { method: 'GET', path: '/ai/topics' },
  untrusted: ['items.topic'],
  example: {},
  async run(call, input) {
    const { query, period } = await selection(call, input)
    const { interval, important } = input
    const found = await readTopics(call.db, call.actor, call.site.id, {
      ...{ ...query, ...(interval && { interval }) },
    })
    const { items, total, next } = fitting(
      call,
      slice(
        call.page,
        found.topics.filter((row) => important === undefined || row.important === important),
      ),
      ({ points }) => 6 + (interval ? 1.2 * points.length : 0),
    )
    const missing = await answerGaps(call, {
      any: found.topics.some(({ answers }) => answers > 0),
      ...{ period: query.period, origin: query.origin, fields: ['items.mentionedPercent'] },
    })
    const reason =
      found.demand === 'closed'
        ? 'no_right'
        : found.demand === 'withheld'
          ? 'not_shared'
          : items.some(({ demand }) => demand.searches === null)
            ? 'not_measured'
            : undefined
    if (reason) missing.push({ fields: ['items.searchesPerMonth'], reason })
    return {
      data: {
        ...{ origin: found.origin, shareOfVoicePercent: found.share },
        items: items.map(({ topic, important, questions, demand, ...row }) => ({
          ...{ topic, important, questions, ...tallied(row), weightPercent: row.weight },
          ...{ searchesPerMonth: demand.searches, keywords: demand.keywords },
          ...{ keywordsWithVolume: demand.measured, shareOfVoicePercent: row.share },
          ...{ shareOfVoiceChangePoints: row.change, worthWorkFor: row.stakes },
          points: interval
            ? row.points.map(({ from, answers, share }) => ({
                ...{ from, answers, shareOfVoicePercent: share },
              }))
            : null,
        })),
      },
      ...{ total, next, source: calculated, link: promptLink },
      ...{ period: interval ? { ...period, interval } : period, missing },
    }
  },
})

// ------------------------------------------------------------ brand, competitors, assistants

export async function brandOf({ db, actor, site }: Call) {
  const { updatedAt, brands, ...found } = await readOwnBrand(db, actor, site.id)
  return {
    data: {
      ...omit(found, 'workspaceId'),
      ...{ updatedAt: updatedAt ? instant(updatedAt) : null, questionBrands: brands },
    },
    asOf: updatedAt,
    source: 'entered' as const,
    link: promptLink,
  }
}
export const brand = capability({
  id: 'ai_visibility.brand',
  right: 'read',
  title: { de: 'Eigene Marke', en: 'Own brand' },
  text: {
    de: 'Welche Schreibweisen als Nennung der eigenen Marke zählen und welche nicht.',
    en: 'Which spellings count as a mention of the own brand and which do not.',
  },
  input: NoInput,
  output: OwnBrand,
  rest: { method: 'GET', path: '/ai/brand' },
  untrusted: ['questionBrands.brand', 'names', 'excludes'],
  example: {},
  run: (call) => brandOf(call),
})
export const competitors = capability({
  id: 'ai_visibility.competitors',
  right: 'read',
  paged: true,
  title: { de: 'Gezählte Wettbewerber', en: 'Counted competitors' },
  text: {
    de: 'Wettbewerber, deren Nennungen in KI-Antworten gezählt werden, und bestätigte, die noch fehlen.',
    en: 'Competitors whose mentions in AI answers are counted, and confirmed ones that are missing here.',
  },
  input: NoInput,
  output: Competitors,
  rest: { method: 'GET', path: '/ai/competitors' },
  untrusted: ['items.names', 'confirmed'],
  example: {},
  async run(call) {
    const { items: all, confirmed } = await listRivals(call.db, call.actor, call.site.id)
    const { items, total, next } = slice(call.page, all)
    return { data: { items, confirmed }, total, next, source: 'entered', link }
  },
})
export const providers = capability({
  id: 'ai_visibility.providers',
  right: 'read',
  title: { de: 'Assistenten und Preise', en: 'Assistants and prices' },
  text: {
    de: 'Welche Assistenten gefragt werden können und was eine Antwort etwa kostet.',
    en: 'Which assistants can be asked and what one answer costs about.',
  },
  input: AssistantsInput,
  output: Assistants,
  rest: { method: 'GET', path: '/ai/providers' },
  example: {},
  async run(call, { language }) {
    const items = await visibilityOf(call.db).assistants(call.actor, call.site.id)
    const speaks = ({ provider }: (typeof items)[number]) =>
      !language || !isAppProvider(provider) || appSpeaks(provider, language)
    return {
      data: {
        assistants: items.filter(speaks).map(({ provider, label, model, payer, usual, most }) => ({
          ...{ provider, label, model, origin: originOf(provider), payer },
          currency: payer === 'supplier' ? ('USD' as const) : ('EUR' as const),
          pricePerAnswer: { usual, most },
        })),
        notInLanguage: items.filter((item) => !speaks(item)).map(({ provider }) => provider),
      },
      // Without any the installation has no access to an assistant, or it is closed for now.
      ...(!items.length && {
        missing: [{ fields: ['assistants'], reason: 'not_configured' as const }],
      }),
      link: promptLink,
    }
  },
})
export const brandReport = capability({
  id: 'ai_visibility.brand_report',
  right: 'read',
  title: { de: 'Marken-Bericht', en: 'Brand report' },
  text: {
    de: 'Wie jedes Modell in den gespeicherten Antworten über eine Marke spricht, mit Beispielen. Ohne neuen Kauf.',
    en: 'How each model treats a brand in the stored answers, with examples. Buys nothing.',
  },
  input: BrandReportInput,
  output: BrandReport,
  rest: { method: 'GET', path: '/ai/brand-report' },
  untrusted: ['models.examples.question', 'brand'],
  example: { brand: sample.brand },
  async run(call, input) {
    const name = input.brand ?? (await ownName(call))
    if (!name) throw wrong('brand', 'required')
    const found = await readBrandReport(call.db, call.actor, call.site.id, { brand: name })
    const most = call.channel === 'mcp' ? 3 : 50
    return {
      data: {
        ...{ brand: name, questions: found.questions },
        models: found.models.map(({ model, evidence, ...row }) => ({
          ...{ model, ...tallied(row) },
          examples: [false, true].flatMap((named) =>
            evidence
              .filter(({ mentioned }) => mentioned === named)
              .slice(0, most)
              .map(({ question, ...cell }) => ({
                ...{ question: question.text, ...at(cell.observedAt), ...cellOf(cell) },
              })),
          ),
        })),
      },
      asOf: measured(found.models.flatMap(({ evidence }) => evidence)),
      source: calculated,
      missing: await answerGaps(call, { any: found.models.length > 0, fields: ['models'] }),
      link,
    }
  },
})
// The brand most questions are about, or the main spelling.
export async function ownName({ db, actor, site }: Call) {
  const { names, brands } = await readOwnBrand(db, actor, site.id)
  return names[0] ?? brands[0]?.brand
}

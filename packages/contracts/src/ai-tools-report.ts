import {
  aiEngines,
  brandQuestions,
  type AiEngine,
  type BrandAnswers,
  type BrandJudgement,
  type LiveAnswer,
  type QuestionFinding,
  type StoredAnswer,
} from './ai-tools.ts'
import { belongsTo } from './market-snapshots.ts'
import { visibleAnswer } from './documents.ts'
import { beforeCut, firstName, type BrandSpelling } from './visibility.ts'

const plain = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

// Where a name first stands as a whole word, or -1. Addresses do not count: a
// linked page is a source, not a mention.
export function firstMention(text: string, name: string | Parameters<typeof firstName>[1]) {
  return firstName(text, typeof name === 'string' ? { names: [name] } : name) ?? -1
}

export function questionCitation(row: StoredAnswer, domain: string) {
  return row.sources.length ? row.sources.some((source) => belongsTo(source.domain, domain)) : null
}

type Watched = {
  own: BrandSpelling
  rivals: { domain: string; names: string[] }[] | null
}
export function questionFinding(row: StoredAnswer, domain: string, watched?: Watched): QuestionFinding {
  const unknown = { brandStatus: 'unknown', mentioned: null, competitors: null } as const
  if (!visibleAnswer(row.answer)) return { ...unknown, brandReason: 'no_answer' }
  if (!watched) return { ...unknown, brandReason: 'no_site' }
  // A cut inside a word cannot prove its final boundary.
  const text = row.answerTruncated ? beforeCut(row.answer) : row.answer
  const hits = watched.rivals?.filter((rival) => firstMention(text, rival) >= 0)
  const competitors =
    row.answerTruncated && !hits?.length ? null : (hits?.map(({ domain }) => domain) ?? null)
  if (!watched.own.names.length) return { ...unknown, competitors, brandReason: 'no_brand' }
  const mentioned = firstMention(text, watched.own) >= 0
  if (!mentioned && row.answerTruncated) return { ...unknown, competitors, brandReason: 'short_answer' }
  const cited = questionCitation(row, domain)
  if (mentioned && cited === null)
    return { ...unknown, competitors, mentioned, brandReason: 'no_sources' }
  return {
    mentioned,
    competitors,
    brandReason: null,
    brandStatus: !mentioned ? 'not_mentioned' : cited ? 'with_link' : 'without_link',
  }
}

export type CheckedQuestion = StoredAnswer & QuestionFinding
export type QuestionFilter = {
  brandStatus?: QuestionFinding['brandStatus'] | undefined
  competitor?: string | undefined
}
export function matchesQuestion(row: QuestionFinding, { brandStatus, competitor }: QuestionFilter) {
  return (
    (!brandStatus || row.brandStatus === brandStatus) &&
    (!competitor || !!row.competitors?.includes(competitor))
  )
}

export const searches = (row: StoredAnswer) => (row.engine === 'google' ? row.volume : null)
export const requests = (row: StoredAnswer) =>
  row.engine === 'chatgpt' ? (row.aiRequests?.estimate ?? row.volume) : null

// The websites of one answer in the order in which the answer lists them.
export function citedSites(answer: Pick<StoredAnswer, 'sources'>) {
  return [...new Set(answer.sources.map((source) => source.domain))]
}

export type MapSite = {
  domain: string
  own: boolean
  // One entry per question: 0 = not cited, otherwise the place among the sources.
  places: number[]
  cited: number
  // Share of known Google searches.
  reach: number | null
  average: number | null
}

// Which websites feed the answers to a topic, and where the checked one is missing.
export function sourceMap<T extends StoredAnswer>(rows: T[], domain: string) {
  // Answers without any listed source say nothing about websites.
  const questions = rows
    .filter((row) => row.sources.length)
    .sort((a, b) => (searches(b) ?? -1) - (searches(a) ?? -1) || a.question.localeCompare(b.question))
  // A question can be cited on either platform. Only Google supplies its search volume.
  const volumes = new Map<string, number>()
  for (const { question, volume, engine } of questions)
    if (engine === 'google' && volume !== null && !volumes.has(question)) volumes.set(question, volume)
  const demand = [...volumes.values()].reduce((sum, volume) => sum + volume, 0)
  const sites = new Map<string, MapSite>()
  const site = (name: string) => {
    let entry = sites.get(name)
    if (!entry) {
      entry = {
        domain: name,
        own: name === domain,
        places: questions.map(() => 0),
        cited: 0,
        reach: null,
        average: null,
      }
      sites.set(name, entry)
    }
    return entry
  }
  site(domain)
  questions.forEach((row, column) => {
    const hosts = new Set<string>()
    for (const { domain: host, place } of row.sources) {
      hosts.add(host)
      // Subdomains of the checked domain count for it, everyone else is shown as cited.
      const entry = site(belongsTo(host, domain) ? domain : host)
      if (!entry.places[column]) entry.places[column] = place ?? hosts.size
    }
  })
  for (const entry of sites.values()) {
    const hit = entry.places.filter(Boolean)
    entry.cited = hit.length
    entry.average = hit.length ? hit.reduce((a, b) => a + b, 0) / hit.length : null
    const cited = new Set(questions.flatMap((row, i) => (entry.places[i] ? [row.question] : [])))
    entry.reach = demand
      ? [...cited].reduce((sum, question) => sum + (volumes.get(question) ?? 0), 0) / demand
      : null
  }
  const ranked = [...sites.values()]
    .filter((entry) => entry.cited)
    .sort(
      (a, b) => (b.reach ?? 0) - (a.reach ?? 0) || b.cited - a.cited || a.domain.localeCompare(b.domain),
    )
  const own = sites.get(domain)!
  const pages = new Map<string, number>()
  for (const row of questions)
    for (const url of new Set(
      row.sources.flatMap((source) =>
        source.url && belongsTo(source.domain, domain) ? [source.url] : [],
      ),
    ))
      pages.set(url, (pages.get(url) ?? 0) + 1)
  return {
    questions,
    platforms: (['google', 'chatgpt'] as const).flatMap((engine) => {
      const places = own.places.filter((_, i) => questions[i]!.engine === engine)
      return places.length
        ? [{ engine, count: places.length, cited: places.filter(Boolean).length }]
        : []
    }),
    withoutSources: rows.length - questions.length,
    sites: ranked,
    own,
    rank: own.cited
      ? ranked.findIndex(
          (entry) => entry.reach === own.reach && (own.reach !== null || entry.cited === own.cited),
        ) + 1
      : null,
    gaps: questions.flatMap((_, i) => (own.places[i] ? [] : [i])),
    pages: [...pages].map(([url, answers]) => ({ url, answers })).sort((a, b) => b.answers - a.answers),
  }
}
export type SourceMap = ReturnType<typeof sourceMap>

const emphasized = /\*\*([^*\n]{2,60})\*\*|^#{2,6}\s+(?:\d+[.)]\s*)?([^\n]{2,60})$/gmu
// Names two answers highlight independently. Used when no engine states its names.
function sharedNames(answers: readonly Pick<LiveAnswer, 'answer'>[]) {
  const seen = new Map<string, { name: string; count: number }>()
  for (const { answer } of answers) {
    const own = new Set<string>()
    for (const match of (answer ?? '').matchAll(emphasized)) {
      const name = (match[1] ?? match[2] ?? '')
        .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
        .replace(/^\d+[.)]\s*/u, '')
        .replace(/\s*[:–(].*$/u, '')
        .trim()
      if (!/^\p{Lu}|^[a-z]+\p{Lu}/u.test(name) || name.split(/\s+/u).length > 3) continue
      own.add(name)
    }
    for (const name of own) {
      const entry = seen.get(plain(name)) ?? { name, count: 0 }
      entry.count++
      seen.set(plain(name), entry)
    }
  }
  return [...seen.values()].filter((entry) => entry.count > 1).map((entry) => entry.name)
}

export type NamedBrand = {
  name: string
  own: boolean
  // Order of the first mention per answer, 0 = not named. This is no rating by the engine.
  places: number[]
  named: number
}
export function brandTable(
  answers: readonly Pick<LiveAnswer, 'answer' | 'names'>[],
  brand: string | null,
) {
  const given = answers.flatMap((answer) => answer.names)
  const names = new Map<string, string>()
  if (brand) names.set(plain(brand), brand)
  for (const name of given.length ? given : sharedNames(answers))
    if (!names.has(plain(name))) names.set(plain(name), name)
  const rows: NamedBrand[] = [...names.values()].map((name) => ({
    name,
    own: brand !== null && plain(name) === plain(brand),
    places: answers.map(() => 0),
    named: 0,
  }))
  answers.forEach(({ answer }, column) => {
    rows
      .map((row) => ({ row, at: answer ? firstMention(answer, row.name) : -1 }))
      .filter((hit) => hit.at >= 0)
      .sort((a, b) => a.at - b.at)
      .forEach(({ row }, i) => {
        row.places[column] = i + 1
        row.named++
      })
  })
  const mean = (row: NamedBrand) => row.places.reduce((a, b) => a + b, 0) / (row.named || 1)
  const own = rows.find((row) => row.own) ?? null
  const others = rows
    .filter((row) => !row.own && row.named)
    .sort((a, b) => b.named - a.named || mean(a) - mean(b) || a.name.localeCompare(b.name))
  const answered = answers.filter((answer) => answer.answer !== null).length
  const lead = [...(own ? [own] : []), ...others]
    .map((row) => ({ row, first: row.places.filter((place) => place === 1).length }))
    .sort((a, b) => b.first - a.first)[0]
  return { own, others, answered, lead: lead?.first ? lead : null }
}
export type BrandTable = ReturnType<typeof brandTable>

// Every website the answers rely on, with one flag per answer.
export function answerSources(answers: readonly Pick<LiveAnswer, 'sources'>[]) {
  const sites = new Map<string, boolean[]>()
  answers.forEach((answer, i) => {
    for (const host of citedSites(answer)) {
      const used = sites.get(host) ?? answers.map(() => false)
      used[i] = true
      sites.set(host, used)
    }
  })
  return [...sites]
    .map(([domain, used]) => ({ domain, used, count: used.filter(Boolean).length }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
}

// Markdown marks may sit inside a quoted sentence. They are no part of the wording.
const wording = (value: string) =>
  plain(value.replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1').replace(/[*_`#]/gu, '')).replace(/[„“”"]/gu, '')

// A model may misread an answer, but it must never invent one. Nothing without
// its literal quote survives, except statements about something being absent.
export function verifiedJudgement(
  judgement: BrandJudgement,
  answers: BrandAnswers['answers'],
  facts: number,
): BrandJudgement {
  const said = new Map<AiEngine, string>()
  const byQuestion = new Map<string, string>()
  for (const question of brandQuestions)
    for (const { engine, answer } of answers[question])
      if (answer) {
        byQuestion.set(question + ' ' + engine, wording(answer))
        said.set(engine, (said.get(engine) ?? '') + '\n' + wording(answer))
      }
  const holds = (quote: string | null, hay: string | undefined) =>
    !!quote && !!hay && wording(quote).length > 2 && hay.includes(wording(quote))
  const once = <T>(rows: T[], key: (row: T) => string) => [
    ...new Map(rows.map((row) => [key(row), row])).values(),
  ]
  return {
    known: once(
      judgement.known.filter((row) => {
        const answer = byQuestion.get('known ' + row.engine)
        return answer !== undefined && (row.verdict === 'no' || holds(row.quote, answer))
      }),
      (row) => row.engine,
    ),
    facts: once(
      judgement.facts.filter((row) => {
        const answer = byQuestion.get('facts ' + row.engine)
        return (
          row.fact < facts &&
          answer !== undefined &&
          (row.verdict === 'missing' ||
            (holds(row.quote, answer) && (row.verdict === 'right' || !!row.said)))
        )
      }),
      (row) => row.engine + row.fact,
    ),
    tone: once(
      judgement.tone.filter((row) => {
        const answer = byQuestion.get('tone ' + row.engine)
        return answer !== undefined && (row.verdict === 'neutral' || holds(row.quote, answer))
      }),
      (row) => row.engine,
    ),
    themes: judgement.themes.flatMap((theme) => {
      const voices = once(
        theme.voices.filter((voice) => holds(voice.quote, said.get(voice.engine))),
        (voice) => voice.engine + voice.praise + wording(voice.quote),
      )
      return voices.length ? [{ ...theme, voices }] : []
    }),
  }
}

export type Rating = 'good' | 'medium' | 'bad' | 'none'
export type BrandCell = {
  engine: AiEngine
  rating: Rating
  result:
    | { kind: 'known'; verdict: 'yes' | 'confused' | 'no'; note: string }
    | { kind: 'facts'; right: number; wrong: number[]; of: number }
    | { kind: 'tone'; verdict: 'positive' | 'mixed' | 'negative' | 'neutral'; quote: string | null }
    | { kind: 'advice'; place: number; before: string[] }
    // No answer, or nothing in the answer could be verified.
    | { kind: 'open' }
  answer: LiveAnswer | null
}

export function brandReport(data: BrandAnswers) {
  const judged = data.judgement && verifiedJudgement(data.judgement, data.answers, data.facts.length)
  // Always in the same order, also when an engine is missing for one question.
  const engines = aiEngines.filter(
    (engine) =>
      data.engines?.includes(engine) ||
      brandQuestions.some((question) => data.answers[question].some((row) => row.engine === engine)),
  )
  const advice = brandTable(data.answers.advice, data.brand)
  const cell = (question: (typeof brandQuestions)[number], engine: AiEngine): BrandCell => {
    const answer = data.answers[question].find((row) => row.engine === engine) ?? null
    const open = { engine, rating: 'none', result: { kind: 'open' }, answer } as const
    if (answer?.answer == null) return open
    if (question === 'advice') {
      const column = data.answers.advice.indexOf(answer)
      const place = advice.own?.places[column] ?? 0
      const before = advice.others
        .filter((row) => row.places[column] && (!place || row.places[column] < place))
        .sort((a, b) => a.places[column]! - b.places[column]!)
        .map((row) => row.name)
        .slice(0, 3)
      return {
        engine,
        answer,
        rating: !place ? 'bad' : place <= 3 ? 'good' : 'medium',
        result: { kind: 'advice', place, before },
      }
    }
    if (question === 'known') {
      const found = judged?.known.find((row) => row.engine === engine)
      if (!found) return open
      return {
        engine,
        answer,
        rating: ({ yes: 'good', confused: 'medium', no: 'bad' } as const)[found.verdict],
        result: { kind: 'known', verdict: found.verdict, note: found.note },
      }
    }
    if (question === 'tone') {
      const found = judged?.tone.find((row) => row.engine === engine)
      if (!found) return open
      return {
        engine,
        answer,
        rating: ({ positive: 'good', mixed: 'medium', neutral: 'medium', negative: 'bad' } as const)[
          found.verdict
        ],
        result: { kind: 'tone', verdict: found.verdict, quote: found.quote },
      }
    }
    // Facts the answer leaves out are neither right nor wrong.
    const rows = judged?.facts.filter((row) => row.engine === engine && row.verdict !== 'missing') ?? []
    if (!rows.length) return open
    const wrong = rows.filter((row) => row.verdict === 'wrong').map((row) => row.fact)
    return {
      engine,
      answer,
      rating: !wrong.length ? 'good' : wrong.length * 2 >= rows.length ? 'bad' : 'medium',
      result: { kind: 'facts', right: rows.length - wrong.length, wrong, of: rows.length },
    }
  }
  const matrix = brandQuestions.map((question) => ({
    question,
    prompt: data.questions[question],
    cells: engines.map((engine) => cell(question, engine)),
  }))
  const mistakes = data.facts.flatMap((fact, i) => {
    const rows = judged?.facts.filter((row) => row.fact === i && row.verdict === 'wrong') ?? []
    return rows.length
      ? [{ ...fact, said: rows.map((row) => ({ engine: row.engine, text: row.said ?? '' })) }]
      : []
  })
  const themes = (judged?.themes ?? [])
    .map((theme) => {
      const praise = theme.voices.filter((voice) => voice.praise)
      const criticism = theme.voices.filter((voice) => !voice.praise)
      // The websites behind exactly those answers that contain the quotes.
      const quoted = brandQuestions.flatMap((question) =>
        data.answers[question].filter((row) =>
          theme.voices.some(
            (voice) =>
              voice.engine === row.engine && wording(row.answer ?? '').includes(wording(voice.quote)),
          ),
        ),
      )
      return { name: theme.name, praise, criticism, sources: answerSources(quoted) }
    })
    .sort(
      (a, b) =>
        b.praise.length - b.criticism.length - (a.praise.length - a.criticism.length) ||
        a.name.localeCompare(b.name),
    )
  const prompted = firstMention(data.questions.advice, data.brand) >= 0
  return { engines, matrix, mistakes, themes, advice, prompted, mood: data.mood }
}
export type BrandReport = ReturnType<typeof brandReport>

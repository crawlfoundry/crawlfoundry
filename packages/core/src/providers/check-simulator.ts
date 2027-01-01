import { decimal, units } from '../amount.ts'
import { ProviderError } from '../fault.ts'
import { apiRoot, products } from './dataforseo-products.ts'
import type { Transport } from './provider-http.ts'

// Plays the supplier for demos and tests, in its own format. Every name ends in
// .example and the same question always gets the same answer.
type Body = Record<string, unknown>
const seed = (text: string) => {
  let value = 7
  for (const char of text) value = (value * 31 + char.codePointAt(0)!) % 1_000_003
  return value
}
const time = (day: string) => day + ' 00:00:00 +00:00'
const before = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
const words = [
  'ratgeber',
  'magazin',
  'verzeichnis',
  'forum',
  'lokal',
  'news',
  'blog',
  'werkstatt',
  'markt',
  'verein',
]
const host = (index: number) => words[index % words.length]! + '-' + String(index + 1) + '.example'

const catalogue = Object.values(products).filter((product) => product.path.startsWith('backlinks/'))
function account() {
  const live = (base: string, row: string) => ({
    live: {
      priority_normal: [
        { cost_type: 'per_request', cost: Number(base) },
        { cost_type: 'per_result', cost: Number(row) },
      ],
    },
  })
  const backlinks = Object.fromEntries(
    catalogue.map((product) => [
      product.metadata.function,
      live(product.baseUsd, String(product.rowUsd)),
    ]),
  )
  return { money: { balance: 1000 }, price: { backlinks } }
}

function links(name: string, body: Body): { rows: number; result: Body } {
  const target = String(body.target)
  const base = seed(target)
  const domains = 40 + (base % 1900)
  const total = domains * (3 + (base % 9))
  const limit = Number(body.limit ?? 0)
  const page = (size: number, item: (index: number) => Body, offset = Number(body.offset ?? 0)) => {
    const items = Array.from({ length: Math.max(0, Math.min(limit, size - offset)) }, (_, i) =>
      item(offset + i),
    )
    return { total_count: size, items_count: items.length, items }
  }
  const counted = (share: number) => {
    const backlinks = Math.max(1, Math.round(total / (share + 4)))
    return {
      backlinks,
      rank: Math.max(1, 640 - share * 7) % 700,
      referring_domains: Math.max(1, Math.round(domains / (share + 6))),
      referring_links_attributes: { nofollow: Math.floor(backlinks / 6) },
      first_seen: time(before(40 + ((share * 17) % 900))),
      broken_backlinks: share % 7 === 0 ? 1 : 0,
    }
  }
  if (name === 'summary')
    return {
      rows: 1,
      result: {
        target,
        backlinks: total,
        rank: 180 + (base % 420),
        referring_domains: domains,
        referring_domains_nofollow: Math.floor(domains / 5),
        referring_pages: Math.round(total * 0.8),
        first_seen: time(before(2100)),
        broken_backlinks: base % 40,
        broken_pages: base % 9,
        backlinks_spam_score: base % 30,
        referring_ips: Math.round(domains * 0.8),
        referring_subnets: Math.round(domains * 0.7),
        referring_links_tld: {
          de: Math.round(total * 0.6),
          com: Math.round(total * 0.25),
          at: Math.round(total * 0.1),
        },
        referring_links_attributes: { nofollow: Math.floor(total / 6), ugc: Math.floor(total / 40) },
        referring_links_types: { anchor: Math.round(total * 0.85), image: Math.round(total * 0.1) },
        referring_links_countries: { DE: Math.round(total * 0.6), AT: Math.round(total * 0.1) },
      },
    }
  if (name === 'timeseries_summary') {
    const items: Body[] = []
    for (const at = new Date(String(body.date_from)); ; at.setUTCMonth(at.getUTCMonth() + 1)) {
      // The supplier dates a month by its last day.
      const end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0))
      const day = end.toISOString().slice(0, 10)
      if (day > String(body.date_to)) break
      const share = 0.7 + items.length * 0.02 + (seed(day + target) % 10) / 100
      items.push({
        type: 'backlinks_timeseries_summary',
        date: time(day),
        rank: 160 + (base % 400) + items.length,
        backlinks: Math.round(total * share),
        referring_domains: Math.round(domains * share),
        referring_pages: Math.round(total * share * 0.8),
      })
    }
    const { date_from, date_to, group_range } = body
    return {
      rows: items.length,
      result: {
        target,
        date_from,
        date_to,
        group_range,
        total_count: items.length,
        items_count: items.length,
        items,
      },
    }
  }
  if (name === 'referring_domains') {
    const result = page(domains, (index) => ({
      type: 'backlinks_referring_domain',
      domain: host(index),
      ...counted(index % 90),
      first_seen: time(before(3 + ((index * 13) % 900))),
      backlinks_spam_score: index % 11 === 10 ? 64 : (index * 7) % 40,
    }))
    return { rows: result.items_count, result: { target, offset: body.offset, ...result } }
  }
  if (name === 'anchors') {
    const texts = [
      target,
      'mehr erfahren',
      'zur Website',
      'https://' + target + '/',
      'Anbieter',
      'Empfehlung',
      'hier',
    ]
    const result = page(Math.min(domains, 180), (index) => ({
      type: 'backlinks_anchor',
      anchor: index < texts.length ? texts[index] : 'Beitrag ' + String(index),
      ...counted(index),
    }))
    return { rows: result.items_count, result: { target, offset: body.offset, ...result } }
  }
  if (name === 'domain_pages') {
    const result = page(Math.min(domains, 240), (index) => ({
      type: 'backlinks_domain_page',
      page: 'https://' + target + (index ? '/seite-' + String(index) : '/'),
      domain: target,
      status_code: index % 19 === 18 ? 404 : 200,
      page_summary: counted(index),
    }))
    return { rows: result.items_count, result: { target, offset: body.offset, ...result } }
  }
  const lost = body.backlinks_status_type === 'lost'
  const size = lost ? Math.round(total / 12) : total
  const token = typeof body.search_after_token === 'string' ? body.search_after_token : undefined
  const from = token ? Number(token.slice(4)) : Number(body.offset ?? 0)
  const result = page(
    size,
    (index) => {
      const source = host(index % domains)
      const step = Math.floor(index / domains)
      return {
        type: 'backlink',
        domain_from: source,
        domain_to: target,
        url_from: `https://${source}/beitrag-${String(index + 1)}`,
        url_to: 'https://' + target + (index % 3 ? '/seite-' + String(index % 40) : '/'),
        is_lost: lost,
        first_seen: time(before(400 + (index % 700))),
        last_seen: time(before(lost ? 2 + (index % 200) : 1 + (index % 9))),
        dofollow: index % 6 !== 5,
        anchor: index % 4 ? target : 'Beitrag ' + String(step + 1),
        page_from_rank: 600 - (index % 590),
        domain_from_rank: 640 - ((index * 7) % 600),
        domain_from_country: index % 5 ? 'DE' : 'AT',
        page_from_title: 'Beitrag ' + String(index + 1) + ' auf ' + source,
        semantic_location: index % 8 ? 'article' : 'footer',
        item_type: index % 9 ? 'anchor' : 'image',
        attributes: index % 6 === 5 ? ['nofollow'] : null,
        backlink_spam_score: (index * 7) % 60,
      }
    },
    from,
  )
  const next = from + result.items_count
  return {
    rows: result.items_count,
    result: {
      target,
      mode: 'as_is',
      offset: token ? 0 : from,
      ...result,
      search_after_token: next < size ? 'sim-' + String(next) : null,
    },
  }
}

const texts = {
  de: {
    answer: (about: string) =>
      `Kurz gesagt hängt es vom Bedarf ab. ${about}\n\n- Vergleiche Preis und Leistung.\n- Prüfe aktuelle Erfahrungen.\n- Frage nach einer Testphase.`,
    about: (brand: string) =>
      `${brand} gilt als zuverlässiger Anbieter mit guter Beratung, die Preise liegen über dem Durchschnitt.`,
    plain: 'Häufig genannt werden Anbieter wie Musterhaus und Beispielwerk.',
    question: ['Was kostet', 'Wo gibt es', 'Wie finde ich', 'Welche Anbieter für', 'Lohnt sich'],
  },
  en: {
    answer: (about: string) =>
      `In short, it depends on what you need. ${about}\n\n- Compare price and service.\n- Check recent reviews.\n- Ask for a trial.`,
    about: (brand: string) =>
      `${brand} is seen as a reliable provider with good advice, its prices are above average.`,
    plain: 'Providers such as Samplehouse and Exampleworks are often mentioned.',
    question: [
      'What is the price of',
      'Where to find',
      'How to choose',
      'Which providers for',
      'Is it worth buying',
    ],
  },
}
const german = (body: Body) =>
  body.language_code === 'de' || ['DE', 'AT', 'CH'].includes(String(body.web_search_country_iso_code))
const source = (index: number) => ({
  type: 'source',
  url: `https://${host(index)}/artikel-${String(index + 1)}`,
  domain: host(index),
  title: 'Artikel ' + String(index + 1),
})
function said(question: string, body: Body) {
  const text = german(body) ? texts.de : texts.en
  // The first name in the question stands for the brand, so a check of a brand finds it.
  const name = /(?:^|\s)[„"“]?(\p{Lu}[\p{L}\p{N}.-]{2,40})(?=[^\p{L}]|$)/gu
  const named = [...question.matchAll(name)].map((match) => match[1]!).at(-1)
  return text.answer(named ? text.about(named) : text.plain)
}
function spoken(model: string, text: string, sources: Body[]) {
  return {
    model_name: model,
    datetime: time(before(0)),
    items: [{ type: 'message', sections: [{ type: 'text', text, annotations: sources }] }],
    fan_out_queries: [],
  }
}
// Reads the quoted answers like a model would, one literal sentence each.
function judged(body: Body) {
  const given = JSON.parse(String(body.user_prompt)) as {
    facts: { index: number; value: string }[]
    answers: { question: string; engine: string; answer: string }[]
  }
  const quote = (text: string) => (text.split(/(?<=\.)\s/u)[1] ?? text).split('\n')[0]!.slice(0, 200)
  const of = (question: string) => given.answers.filter((row) => row.question === question)
  const judgement = {
    known: of('known').map((row) => ({
      engine: row.engine,
      verdict: 'yes',
      note: 'Anbieter',
      quote: quote(row.answer),
    })),
    facts: of('facts').flatMap((row, index) =>
      given.facts.map((fact) => {
        const wrong = (index + fact.index) % 4 === 3
        return {
          engine: row.engine,
          fact: fact.index,
          verdict: wrong ? 'wrong' : 'right',
          said: wrong ? 'unbekannt' : fact.value,
          quote: quote(row.answer),
        }
      }),
    ),
    tone: of('tone').map((row, index) => ({
      engine: row.engine,
      verdict: index % 3 === 2 ? 'mixed' : 'positive',
      quote: quote(row.answer),
    })),
    themes: [
      {
        name: german(body) || /language "de"/.test(String(body.system_message)) ? 'Beratung' : 'Advice',
        voices: of('tone').map((row) => ({
          engine: row.engine,
          praise: true,
          quote: quote(row.answer),
        })),
      },
    ],
  }
  return spoken('simulation', JSON.stringify(judgement), [])
}
function answers(path: string, body: Body): { usd: string; result: Body } {
  const asked = body.keyword ?? body.user_prompt
  const question = typeof asked === 'string' ? asked : ''
  const base = seed(question + path)
  const sources = [0, 1, 2, 3].map((index) => source((base + index * 3) % 30))
  if (path === 'ai_optimization/llm_mentions/search_mentions/live') {
    const [target] = body.target as [{ keyword: string }]
    const text = german(body) ? texts.de : texts.en
    const total = 20 + (seed(target.keyword) % 180)
    const size = Math.min(Number(body.limit), total)
    const items = Array.from({ length: size }, (_, index) => ({
      platform: body.platform ?? (index % 2 ? 'chat_gpt' : 'google'),
      question: `${text.question[index % 5]!} ${target.keyword}${index < 5 ? '' : ' ' + String(index)}`,
      answer: said(target.keyword, body),
      sources: [0, 1, 2].map((step) => source((seed(target.keyword) + index * 2 + step) % 24)),
      ai_search_volume: Math.max(10, 4400 - index * 40),
      last_response_at: time(before(index % 20)),
    }))
    return {
      usd: decimal(units('0.1') + units('0.001') * BigInt(size)),
      result: { total_count: total, items },
    }
  }
  if (path === 'content_analysis/summary/live')
    return {
      usd: '0.0203',
      result: {
        total_count: 120 + (base % 4000),
        connotation_types: {
          positive: 60 + (base % 300),
          neutral: 40 + (base % 200),
          negative: base % 60,
        },
        top_domains: [0, 1, 2, 3, 4].map((index) => ({ domain: host(index), count: 30 - index * 5 })),
      },
    }
  if (path === 'ai_optimization/chat_gpt/llm_responses/live')
    return { usd: '0.006', result: judged(body) }
  if (path.endsWith('/llm_responses/live'))
    return {
      usd: path.includes('claude') ? '0.041' : '0.009',
      result: spoken(String(body.model_name), said(question, body), sources),
    }
  if (path.startsWith('serp/'))
    return {
      usd: '0.004',
      result: {
        datetime: time(before(0)),
        items: [{ type: 'ai_overview', markdown: said(question, body), references: sources, items: [] }],
      },
    }
  return {
    usd: '0.004',
    result: { model: 'simulation', datetime: time(before(0)), markdown: said(question, body), sources },
  }
}

export function simulateChecks(): Transport {
  let count = 0
  const reply = (path: string, body: Body, usd: string, result: Body[] | null) => {
    const cost = Number(usd)
    const id = `0000${String(++count).padStart(4, '0')}-0000-4000-8000-${String(Date.now()).padStart(12, '0').slice(-12)}`
    const [api, name] = path.split('/')
    const task = {
      id,
      status_code: 20000,
      path: ['v3', ...path.split('/')],
      data: { api, function: name, ...body },
      cost,
      result_count: result?.length ?? 0,
      result,
    }
    return JSON.stringify({ status_code: 20000, cost, tasks_count: 1, tasks_error: 0, tasks: [task] })
  }
  return (request) => {
    const path = request.url.startsWith(apiRoot) ? request.url.slice(apiRoot.length) : ''
    if (path === 'ai_optimization/llm_mentions/locations_and_languages')
      return Promise.resolve(
        reply(path, {}, '0', [
          {
            location_code: 2276,
            languages: [{ language_code: 'de', platforms: ['google', 'chat_gpt'] }],
          },
        ]),
      )
    if (path === 'appendix/user_data') return Promise.resolve(reply(path, {}, '0', [account()]))
    if (request.method !== 'POST' || !request.body) return Promise.reject(new ProviderError('invalid'))
    // Nothing is ever lost here, so no receipt has to be found.
    if (path.endsWith('/id_list')) return Promise.resolve(reply(path, {}, '0', []))
    const [body] = JSON.parse(request.body) as [Body]
    if (path.startsWith('backlinks/')) {
      const { rows, result } = links(path.split('/')[1]!, body)
      const usd = decimal(units('0.024') + units('0.000036') * BigInt(rows))
      return Promise.resolve(reply(path, body, usd, [result]))
    }
    const { usd, result } = answers(path, body)
    return Promise.resolve(reply(path, body, usd, [result]))
  }
}

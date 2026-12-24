import { createHash } from 'node:crypto'
import { normalize, Phrase } from '@crawlfoundry/contracts/keywords'
import type {
  DiscoveryLanguage,
  ExpansionGroup,
  Opportunity,
} from '@crawlfoundry/contracts/keyword-discovery'

// Pure text rules of keyword discovery. Deterministic and free of I/O.

const umlauts: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', æ: 'ae', œ: 'oe' }
// Identity of a candidate: normalized, umlauts and accents folded.
export function fold(text: string) {
  return normalize(text)
    .replace(/[äöüßæœ]/gu, (c) => umlauts[c] ?? c)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export const questionWords: Record<DiscoveryLanguage, readonly string[]> = {
  de: ['wie', 'was', 'warum', 'welche', 'wann', 'wo', 'wer', 'kann', 'ist', 'wieso'],
  en: ['how', 'what', 'why', 'which', 'when', 'where', 'who', 'can', 'is', 'does'],
  fr: ['comment', 'quoi', 'pourquoi', 'quel', 'quelle', 'quand', 'où', 'qui', 'est-ce'],
  es: ['cómo', 'qué', 'por qué', 'cuál', 'cuándo', 'dónde', 'quién', 'puedo'],
}
// Words that start an autocomplete question lookup. A short list keeps requests low.
const questionPrefixes: Record<DiscoveryLanguage, readonly string[]> = {
  de: ['wie', 'was', 'warum', 'welche', 'wann', 'wo'],
  en: ['how', 'what', 'why', 'which', 'when', 'where'],
  fr: ['comment', 'pourquoi', 'quel', 'quand', 'où'],
  es: ['cómo', 'qué', 'por qué', 'cuál', 'dónde'],
}
const prepositions: Record<DiscoveryLanguage, readonly string[]> = {
  de: ['für', 'mit', 'ohne', 'gegen', 'bei', 'vs'],
  en: ['for', 'with', 'without', 'near', 'vs', 'to'],
  fr: ['pour', 'avec', 'sans', 'contre', 'vs'],
  es: ['para', 'con', 'sin', 'contra', 'vs'],
}
const modifiers: Record<DiscoveryLanguage, readonly string[]> = {
  de: ['beste', 'kosten', 'test', 'kaufen', 'erfahrungen', 'vergleich', 'anleitung', 'günstig'],
  en: ['best', 'cost', 'review', 'buy', 'cheap', 'vs', 'guide', 'free'],
  fr: ['meilleur', 'prix', 'avis', 'acheter', 'comparatif', 'guide'],
  es: ['mejor', 'precio', 'opiniones', 'comprar', 'comparativa', 'guía'],
}
const stopwords: Record<DiscoveryLanguage, ReadonlySet<string>> = {
  de: new Set(
    'der die das den dem des ein eine einer eines einem einen und oder aber in im ins am an auf aus bei mit nach von vom zu zum zur fuer fur ueber unter ohne gegen um ist sind war was wie wo wer warum welche welcher welches wann kann koennen nicht kein keine ich du er sie es wir ihr mein dein sein so auch noch nur sehr mehr als wenn dass'.split(
      ' ',
    ),
  ),
  en: new Set(
    'the a an and or but in on at to for of with without from by is are was were be how what why which when where who can does do not no my your its this that these those it as vs near best'.split(
      ' ',
    ),
  ),
  fr: new Set(
    'le la les un une des de du et ou mais dans en au aux sur pour par avec sans est sont comment quoi pourquoi quel quelle quand ou qui ce cette ces son sa ses mon ma mes ne pas plus'.split(
      ' ',
    ),
  ),
  es: new Set(
    'el la los las un una unos unas de del y o pero en al por para con sin es son como que por cual cuando donde quien este esta estos estas su sus mi mis no mas'.split(
      ' ',
    ),
  ),
}

export type Expansion = { phrase: string; group: ExpansionGroup; seed: string }
// Autocomplete lookups for one seed. Each entry is one request.
export function expansions(
  seed: string,
  language: DiscoveryLanguage,
  groups: readonly ExpansionGroup[],
): Expansion[] {
  const out: Expansion[] = []
  const add = (phrase: string, group: ExpansionGroup) => {
    const parsed = Phrase.safeParse(phrase)
    if (parsed.success && !out.some((e) => normalize(e.phrase) === normalize(parsed.data)))
      out.push({ phrase: parsed.data, group, seed })
  }
  const first = fold(seed).split(' ')[0] ?? ''
  const asks = questionWords[language].map(fold).includes(first)
  if (groups.includes('base')) add(seed, 'base')
  if (groups.includes('questions') && !asks)
    for (const word of questionPrefixes[language]) add(word + ' ' + seed, 'questions')
  if (groups.includes('prepositions'))
    for (const word of prepositions[language]) add(seed + ' ' + word, 'prepositions')
  if (groups.includes('modifiers'))
    for (const word of modifiers[language]) add(seed + ' ' + word, 'modifiers')
  if (groups.includes('alphabet'))
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') add(seed + ' ' + letter, 'alphabet')
  return out
}
export const defaultGroups: ExpansionGroup[] = ['base', 'questions', 'prepositions', 'modifiers']

// The question word a phrase starts with, if any, in its folded form.
export function questionOf(phrase: string, language: DiscoveryLanguage) {
  const folded = fold(phrase)
  for (const word of questionWords[language]) {
    const w = fold(word)
    if (folded === w || folded.startsWith(w + ' ')) return w
  }
  return null
}

export type Rejection = 'empty' | 'numeric' | 'url' | 'length' | 'words' | 'secret'
// Candidate cleaning before any purchase. Returns the clean phrase or a reason.
export function clean(raw: string): { phrase: string; key: string } | { rejected: Rejection } {
  const parsed = Phrase.safeParse(raw)
  if (!parsed.success) return { rejected: 'empty' }
  const phrase = parsed.data
  const key = fold(phrase)
  if (!key) return { rejected: 'empty' }
  if (/^[\d\s.,:/+\-%€$]+$/u.test(phrase)) return { rejected: 'numeric' }
  if (
    /:\/\/|^www\.|@/iu.test(phrase) ||
    /(?:^|\s)[\w-]+(?:\.[\w-]+)*\.(?:com|de|net|org|io|at|ch|uk|fr|es|it|nl|be|eu|info|shop|app|dev)(?:\/\S*)?(?:\s|$)/iu.test(
      phrase,
    )
  )
    return { rejected: 'url' }
  // Tokens that look like credentials never become keywords.
  if (
    /\b(?:sk|pk|rk|key|token)[-_][A-Za-z0-9_-]{12,}/u.test(phrase) ||
    /[A-Za-z0-9+/_-]{32,}/u.test(phrase)
  )
    return { rejected: 'secret' }
  if (key.length < 2 || phrase.length > 80) return { rejected: 'length' }
  if (key.split(' ').length > 10) return { rejected: 'words' }
  return { phrase, key }
}

export type Found = {
  phrase: string
  provenance: { source: string; seed?: string } & Record<string, unknown>
}
export type Merged = { key: string; phrase: string; words: number; provenance: Found['provenance'][] }
// Removes duplicates (umlaut folding included). Seed duplicates merge into the seed row.
export function merge(seeds: readonly string[], found: readonly Found[]) {
  const rows = new Map<string, Merged>()
  const rejected: Record<Rejection, number> = {
    empty: 0,
    numeric: 0,
    url: 0,
    length: 0,
    words: 0,
    secret: 0,
  }
  const put = (phrase: string, provenance: Found['provenance']) => {
    const result = clean(phrase)
    if ('rejected' in result) {
      rejected[result.rejected]++
      return
    }
    const row = rows.get(result.key)
    if (row) {
      if (
        row.provenance.length < 12 &&
        !row.provenance.some((p) => JSON.stringify(p) === JSON.stringify(provenance))
      )
        row.provenance.push(provenance)
      return
    }
    rows.set(result.key, {
      key: result.key,
      phrase: result.phrase,
      words: result.key.split(' ').length,
      provenance: [provenance],
    })
  }
  for (const seed of seeds) put(seed, { source: 'seed', seed })
  for (const entry of found) put(entry.phrase, entry.provenance)
  return { rows: [...rows.values()], rejected }
}

// Relevance of a local phrase to the seeds: every significant seed token occurs.
export function tokens(text: string, language: DiscoveryLanguage) {
  return fold(text)
    .split(' ')
    .filter((t) => t.length > 1 && !stopwords[language].has(t))
}
function stems(text: string, language: DiscoveryLanguage) {
  return tokens(text, language).map(stem)
}
function covered(words: Set<string>, needed: string[]) {
  return needed.length > 0 && needed.every((t) => words.has(t))
}

export function matchesSeed(phrase: string, seed: string, language: DiscoveryLanguage) {
  return covered(new Set(stems(phrase, language)), stems(seed, language))
}

// A run can match 20,000 saved phrases. Tokenize each seed and each phrase
// once, keeping the first matching seed as the source of a phrase.
export function seedMatcher(seeds: readonly string[], language: DiscoveryLanguage) {
  const inputs = seeds.map((seed) => ({ seed, needed: stems(seed, language) }))
  return (phrase: string) => {
    const words = new Set(stems(phrase, language))
    return inputs.find(({ needed }) => covered(words, needed))?.seed
  }
}

// Autocomplete falls back to shorter prefixes when a long word has few
// completions: "autofotografie b" returns "autofoto booth london". A
// suggestion relates to its seed when every seed token occurs, or when it
// contains most of the seed written without spaces ("auto fotografie kurs",
// "autofotograf hamburg").
export function relatesToSeed(phrase: string, seed: string, language: DiscoveryLanguage) {
  if (matchesSeed(phrase, seed, language)) return true
  const compact = (text: string) => fold(text).replaceAll(' ', '')
  const whole = compact(seed)
  const length = Math.max(5, Math.ceil(whole.length * 0.8))
  return whole.length >= 5 && compact(phrase).includes(whole.slice(0, length))
}

// Light suffix stemming, enough to group plural and inflected forms.
export function stem(token: string) {
  if (/^\d+$/.test(token) || token.length <= 4) return token
  for (const suffix of ['ungen', 'ing', 'en', 'er', 'es', 'ed', 'e', 'n', 's'])
    if (token.endsWith(suffix) && token.length - suffix.length >= 4)
      return token.slice(0, -suffix.length)
  return token
}

export type ClusterInput = {
  key: string
  phrase: string
  volume: number | null
  difficulty: number | null
  position: number | null
  urls?: readonly string[]
}
export type Cluster = {
  id: string
  name: string
  keys: string[]
}
const topicId = (label: string) => createHash('sha256').update(label).digest('hex').slice(0, 16)

// Groups candidates by their most distinctive shared term (unigram or bigram
// of stems). Terms shared by most of the run, usually the seed, are ignored.
// Candidates that share three or more result URLs join the same topic.
export function cluster(
  rows: readonly ClusterInput[],
  language: DiscoveryLanguage,
  seeds: readonly string[] = [],
): Cluster[] {
  // Parts of a seed never name a topic: "auto", "fotografi" and "auto
  // fotografi" of the seed "autofotografie" say nothing new.
  const wholeSeeds = seeds.map((s) => fold(s).replaceAll(' ', '')).filter((s) => s.length >= 3)
  // A pair with a seed part ("objektiv autofotografi") is named by its other word.
  const ofSeed = (gram: string) =>
    [gram.replaceAll(' ', ''), ...(gram.includes(' ') ? gram.split(' ') : [])].some((part) =>
      wholeSeeds.some((s) => s.includes(part)),
    )
  const grams = new Map<string, string[]>()
  const surface = new Map<string, Map<string, number>>()
  // The grams of each candidate, so choosing its topic never scans all grams.
  const own = new Map<string, Set<string>>()
  for (const row of rows) {
    const mine = own.get(row.key) ?? new Set<string>()
    own.set(row.key, mine)
    const words = fold(row.phrase).split(' ')
    const parts = words
      .map((w) => ({ w, s: stem(w) }))
      .filter(({ w }) => w.length > 1 && !stopwords[language].has(w))
    const seen = new Set<string>()
    const note = (gram: string, form: string) => {
      if (seen.has(gram)) return
      seen.add(gram)
      mine.add(gram)
      const list = grams.get(gram) ?? []
      list.push(row.key)
      grams.set(gram, list)
      const forms = surface.get(gram) ?? new Map<string, number>()
      forms.set(form, (forms.get(form) ?? 0) + 1)
      surface.set(gram, forms)
    }
    parts.forEach((p, i) => {
      note(p.s, p.w)
      const next = parts[i + 1]
      if (next) note(p.s + ' ' + next.s, p.w + ' ' + next.w)
    })
  }
  const common = Math.max(3, Math.ceil(rows.length * 0.6))
  const score = (gram: string) => {
    const n = grams.get(gram)?.length ?? 0
    return n >= 2 && n < common && !ofSeed(gram) ? n * (gram.includes(' ') ? 1.5 : 1) : 0
  }
  const assigned = new Map<string, string>()
  for (const row of rows) {
    let best = ''
    let bestScore = 0
    for (const gram of own.get(row.key) ?? []) {
      const s = score(gram)
      if (s > bestScore || (s === bestScore && s > 0 && gram < best)) {
        best = gram
        bestScore = s
      }
    }
    if (best) assigned.set(row.key, best)
  }
  // Union by shared search result URLs.
  const parent = new Map<string, string>()
  const find = (g: string): string => {
    const p = parent.get(g) ?? g
    if (p === g) return g
    const root = find(p)
    parent.set(g, root)
    return root
  }
  const withUrls = rows.filter((r) => r.urls?.length && assigned.has(r.key))
  for (let i = 0; i < withUrls.length; i++)
    for (let j = i + 1; j < withUrls.length; j++) {
      const a = withUrls[i]!
      const b = withUrls[j]!
      const shared = a.urls!.filter((u) => b.urls!.includes(u)).length
      if (shared >= 3) {
        const ra = find(assigned.get(a.key)!)
        const rb = find(assigned.get(b.key)!)
        if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
      }
    }
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const gram = assigned.get(row.key)
    if (!gram) continue
    const root = find(gram)
    const list = groups.get(root) ?? []
    list.push(row.key)
    groups.set(root, list)
  }
  return [...groups.entries()]
    .filter(([, keys]) => keys.length >= 2)
    .map(([gram, keys]) => {
      const forms = [...(surface.get(gram) ?? new Map<string, number>()).entries()].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      )
      return { id: topicId(language + ':' + gram), name: forms[0]?.[0] ?? gram, keys: keys.sort() }
    })
    .sort((a, b) => b.keys.length - a.keys.length || a.name.localeCompare(b.name))
}

// 0-100 from search volume (half), ease (difficulty, 35 %) and the own
// position (15 %). Striking distance (4-20) scores highest, a top-3 position lowest.
export function opportunity(input: {
  volume: number | null
  difficulty: number | null
  position: number | null
}): Opportunity {
  const positionPart =
    input.position === null ? 60 : input.position <= 3 ? 20 : input.position <= 20 ? 100 : 60
  if (input.volume === null)
    return {
      score: null,
      status: 'unmeasured',
      next: 'load_metrics',
      parts: { volume: null, ease: null, position: positionPart },
    }
  const volumePart = Math.round(Math.min(1, Math.log10(input.volume + 1) / 5) * 100)
  const easePart = input.difficulty === null ? 50 : 100 - input.difficulty
  const score = Math.round(volumePart * 0.5 + easePart * 0.35 + positionPart * 0.15)
  const status = score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low'
  const next =
    input.position !== null && input.position <= 3
      ? 'defend'
      : input.position !== null && input.position <= 20
        ? 'optimize_page'
        : status === 'high'
          ? 'create_content'
          : status === 'medium'
            ? 'plan_content'
            : 'monitor'
  return { score, status, next, parts: { volume: volumePart, ease: easePart, position: positionPart } }
}

// Frequent meaningful terms across the candidates.
export function frequentTerms(phrases: readonly string[], language: DiscoveryLanguage, limit = 30) {
  const counts = new Map<string, number>()
  for (const phrase of phrases)
    for (const t of new Set(tokens(phrase, language))) counts.set(t, (counts.get(t) ?? 0) + 1)
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }))
}

// Realistic user questions for the AI search fanout. Seeds are quoted data.
const prompts: Record<DiscoveryLanguage, readonly string[]> = {
  de: [
    'Was sollte ich über „{seed}“ wissen, bevor ich mich entscheide?',
    'Welche Anbieter oder Optionen für „{seed}“ sind empfehlenswert und warum?',
    'Wie finde ich die beste Lösung für „{seed}“ und worauf muss ich achten?',
  ],
  en: [
    'What should I know about "{seed}" before deciding?',
    'Which providers or options for "{seed}" are recommended and why?',
    'How do I find the best solution for "{seed}" and what should I watch out for?',
  ],
  fr: [
    'Que dois-je savoir sur « {seed} » avant de décider ?',
    'Quelles offres pour « {seed} » sont recommandées et pourquoi ?',
    'Comment trouver la meilleure solution pour « {seed} » ?',
  ],
  es: [
    '¿Qué debo saber sobre «{seed}» antes de decidir?',
    '¿Qué opciones de «{seed}» se recomiendan y por qué?',
    '¿Cómo encuentro la mejor solución para «{seed}»?',
  ],
}
export function fanoutPrompts(
  seeds: readonly string[],
  language: DiscoveryLanguage,
  scope: 'compact' | 'extended',
) {
  const templates = prompts[language].slice(0, scope === 'compact' ? 1 : 3)
  return seeds.flatMap((seed) =>
    templates.map((t) => ({
      seed,
      // Quotes and line breaks of a seed cannot leave the quoted data.
      text: t.replace('{seed}', seed.replace(/["“”„«»\n\r]/gu, ' ').trim()),
    })),
  )
}

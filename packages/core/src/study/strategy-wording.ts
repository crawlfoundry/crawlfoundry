import { z } from 'zod'
import type { Strategy } from '@crawlfoundry/contracts/competitor-study'
import { filled, fixedTemplate, pick, type Language, type Wording } from './strategy-texts.ts'

const Written = z.strictObject({
  id: z.string().max(100),
  title: z.string().min(1).max(120),
  why: z.string().min(1).max(420),
  firstStep: z.string().min(1).max(400),
})
const WrittenAnswer = z.strictObject({ strategies: z.array(Written).max(7) })
type Refusal = 'unreadable' | 'unknown_strategy' | 'twice' | 'unsupported'
type WordedStrategy = { id: string; source: 'model' | 'fixed'; refused: Refusal | null; text: Wording }
type Texts = readonly [de: string, en: string]

// Only approved sentence variants leave the server. All substitutions stay local.
const short: Record<Strategy['kind'], [Texts, Texts, Texts]> = {
  topic: [
    ['Schließe die Lücke bei {subject}', 'Fill the gap in {subject}'],
    [
      'Von {pages} Seiten stehen {listed} auf der Liste. Davon sind {strong} stark. Für {missing} fehlt dir eine eigene Seite.',
      'The list covers {listed} of {pages} pages. Of these, {strong} are strong. You lack a dedicated page for {missing}.',
    ],
    [
      'Plane einen eigenen Beitrag und verlinke ihn aus der Übersicht.',
      'Plan an original article and link to it from the overview.',
    ],
  ],
  strengthen: [
    ['Baue deine Seite aus', 'Expand your page'],
    [
      'Für {pages} starke Beiträge hast du passende Seiten ohne gemessene Platzierung.',
      'Your matches for {pages} strong articles have no recorded rankings.',
    ],
    [
      'Ergänze fehlende Antworten und passende interne Links.',
      'Add missing answers and relevant internal links.',
    ],
  ],
  feature: [
    ['Teste das Merkmal {name}', 'Try {name}'],
    [
      'Bei {strongPages} starken Beiträgen liegt der Wert für {name} bei {strong}, bei {weakPages} schwachen bei {weak}. Die Ursache ist offen.',
      'For {name} we found {strong} across {strongPages} strong articles and {weak} across {weakPages} weak ones. The cause is unknown.',
    ],
    [
      'Teste die Änderung auf deiner Seite und beobachte vergleichbare Beiträge ohne Änderung.',
      'Test the change on your page and monitor similar unchanged articles.',
    ],
  ],
  attack: [
    ['Beantworte offene Suchfragen', 'Answer unanswered questions'],
    [
      'Bei {keywords} Suchbegriffen liegt der Wettbewerber zurück. Die Schwierigkeit liegt bei höchstens {difficulty} von 100.',
      'The competitor trails for {keywords} queries with difficulty up to {difficulty} out of 100.',
    ],
    [
      'Beginne mit der häufigsten Frage und gib eine aktuelle Antwort.',
      'Start with the most frequent question and give a current answer.',
    ],
  ],
  format: [
    ['Erprobe {subject}', 'Try {subject}'],
    [
      'Die {pages} Seiten außerhalb der Beiträge erreichen geschätzt {visits} Besuche im Monat.',
      'The {pages} pages outside the articles receive an estimated {visits} monthly visits.',
    ],
    [
      'Entwirf eine einfache erste Fassung und prüfe den Nutzen.',
      'Draft a simple first version and check its usefulness.',
    ],
  ],
}
function choices(idea: Strategy, language: Language) {
  const [title, why, first] = short[idea.kind]
  return [
    fixedTemplate(idea, language),
    {
      title: pick(title, language),
      why: pick(why, language),
      firstStep: pick(first, language),
    },
  ]
}

export type WordingRequest = {
  messages: { role: 'system' | 'user'; content: string }[]
  schema: Record<string, unknown>
  maximumOutputTokens: number
}
export function wordingRequest(strategies: readonly Strategy[], language: Language): WordingRequest {
  const facts = strategies.map((idea) => ({
    id: idea.id,
    kind: idea.kind,
    confidence: idea.confidence,
    effort: idea.effort,
    ownPageExists: idea.target !== null,
    variants: choices(idea, language),
  }))
  return {
    messages: [
      {
        role: 'system',
        content: pick(
          [
            'Wähle für jede ID je einen klaren Titel, Grund und ersten Schritt aus den Varianten. Übernimm jeden Satz samt Platzhaltern unverändert. Antworte nur im vorgegebenen JSON.',
            'For each ID select the clearest title, reason and first step from its variants. Copy each field verbatim including placeholders. Return only the requested JSON.',
          ],
          language,
        ),
      },
      { role: 'user', content: JSON.stringify({ language, strategies: facts }) },
    ],
    schema: z.toJSONSchema(WrittenAnswer),
    maximumOutputTokens: 300 * Math.max(1, strategies.length),
  }
}

function parsed(answer: string) {
  if (answer.length > 20_000) return null
  try {
    return WrittenAnswer.safeParse(JSON.parse(answer)).data ?? null
  } catch {
    return null
  }
}
export function wordedStrategies(
  strategies: readonly Strategy[],
  language: Language,
  answer: string | null,
): WordedStrategy[] {
  const written = answer === null ? null : parsed(answer)
  const ids = new Set(written?.strategies.map((entry) => entry.id))
  return strategies.map((idea) => {
    const fixed = (refused: Refusal | null): WordedStrategy => ({
      id: idea.id,
      source: 'fixed',
      refused,
      text: filled(fixedTemplate(idea, language), idea, language),
    })
    if (answer === null) return fixed(null)
    if (!written) return fixed('unreadable')
    if (ids.size !== written.strategies.length) return fixed('twice')
    if (ids.size !== strategies.length || strategies.some(({ id }) => !ids.has(id)))
      return fixed('unknown_strategy')
    const { id, ...text } = written.strategies.find((row) => row.id === idea.id)!
    const variants = choices(idea, language)
    for (const field of ['title', 'why', 'firstStep'] as const)
      if (!variants.some((option) => option[field] === text[field])) return fixed('unsupported')
    return { id, source: 'model', refused: null, text: filled(text, idea, language) }
  })
}

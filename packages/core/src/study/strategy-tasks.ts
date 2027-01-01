import { StrategyKind, type Strategy } from '@crawlfoundry/contracts/competitor-study'
import { pick, type Language } from './strategy-texts.ts'

const checks = {
  topic: [
    'Die Übersicht und die neue Seite verlinken sich gegenseitig.',
    'The overview and the new page link to each other.',
  ],
  strengthen: [
    'Die Seite beantwortet die fehlenden Fragen und erhält Links aus verwandten Beiträgen.',
    'The page answers the missing questions and has links from related articles.',
  ],
  feature: [
    'Das nächste Site Audit zeigt die Änderung auf der Zielseite.',
    'The next site audit shows the change on the target page.',
  ],
  attack: [
    'Die Zielseite beantwortet die Suchfrage vollständig.',
    'The target page answers the search question in full.',
  ],
  format: ['Das neue Angebot ist auf der Zielseite nutzbar.', 'The new offer works on the target page.'],
} as const
// The first step the analysis shows with the idea.
const steps = {
  topic: [
    'Schreibe zuerst die Seite zum stärksten Vorbild. Verbinde sie in beide Richtungen mit deiner Übersicht zum Thema.',
    'Write the page for the strongest example first. Link it both ways with your overview of the topic.',
  ],
  strengthen: [
    'Öffne deine Seite und das Vorbild nebeneinander. Ergänze fehlende Unterfragen und verlinke die Seite aus verwandten Beiträgen.',
    'Open your page beside the example. Add missing questions and link to it from related articles.',
  ],
  feature: [
    'Ändere zuerst wenige eigene Beiträge und vergleiche sie nach vier Wochen mit unveränderten.',
    'Change a few of your articles first and compare them with unchanged ones after four weeks.',
  ],
  attack: [
    'Nimm den Suchbegriff mit den meisten Suchen und beantworte ihn genauer und aktueller als das Vorbild.',
    'Take the keyword with the most searches and answer it more precisely and more recently than the example.',
  ],
  format: [
    'Prüfe, was du ohne neue Technik anbieten kannst, und beginne mit einem einzigen Angebot dieser Art.',
    'Check what you can offer without new technology and begin with a single offer of this kind.',
  ],
} as const
export const strategyCheck = (kind: StrategyKind, language: Language) => pick(checks[kind], language)
// What the page of an idea is about, for an idea that has no search of its own.
export type Asked = { phrase: string | undefined; topic: string | undefined }
export function questionFor(strategy: Strategy, asked: Asked, language: Language) {
  const phrase = strategy.phrases[0] ?? asked.phrase
  const topic = strategy.kind === 'topic' ? strategy.subject : asked.topic
  if (phrase) return phrase
  if (topic)
    return language === 'de'
      ? `Was sollte ich über ${topic} wissen?`
      : `What should I know about ${topic}?`
  return pick(
    ['Wie löse ich diese Aufgabe Schritt für Schritt?', 'How do I solve this step by step?'],
    language,
  )
}

export function taskSteps(strategy: string, language: Language) {
  const kind = StrategyKind.safeParse(strategy.split(':')[0]).data
  if (!kind) return null
  return {
    step: pick(steps[kind], language),
    check: strategyCheck(kind, language),
    measure: pick(
      [
        'Klicks und Position der Zielseite sind über gleich lange Zeiträume vor und nach der Änderung verglichen.',
        'Clicks and position of the target page are compared over equal periods before and after the change.',
      ],
      language,
    ),
  }
}

import { StrategyKind, type Feature, type Strategy } from '@crawlfoundry/contracts/competitor-study'

// Fixed wording of a strategy. Numbers stand as {placeholders} that the analysis fills, so a text
// written here and one written by a model carry the same figures.
export type Language = 'de' | 'en'
type Texts = readonly [de: string, en: string]
export type Wording = { title: string; why: string; firstStep: string }
type Template = { title: Texts; why: Texts; firstStep: Texts }
export const pick = (texts: Texts, language: Language) => texts[language === 'de' ? 0 : 1]

export const featureTexts: Record<Feature, { name: Texts; advice: Texts }> = {
  words: {
    name: ['Wörter im Text', 'Words in the text'],
    advice: ['Themen vollständiger behandeln', 'Cover subjects more fully'],
  },
  subheadings: {
    name: ['Zwischenüberschriften', 'Subheadings'],
    advice: ['Texte feiner gliedern', 'Divide texts more finely'],
  },
  paragraphWords: {
    name: ['Wörter je Absatz', 'Words per paragraph'],
    advice: ['Kürzere Absätze schreiben', 'Write shorter paragraphs'],
  },
  lists: {
    name: ['Listen', 'Lists'],
    advice: ['Aufzählungen als Listen zeigen', 'Show enumerations as lists'],
  },
  tables: {
    name: ['Tabellen', 'Tables'],
    advice: ['Vergleiche als Tabelle zeigen', 'Show comparisons as tables'],
  },
  images: {
    name: ['Bilder im Text', 'Images in the text'],
    advice: ['Beiträge mit Bildern erklären', 'Explain articles with images'],
  },
  textLinks: {
    name: ['Interne Links im Text', 'Internal links in the text'],
    advice: ['Beiträge stärker verknüpfen', 'Connect articles more'],
  },
  outLinks: {
    name: ['Links zu Quellen', 'Links to sources'],
    advice: ['Quellen verlinken', 'Link to sources'],
  },
  titleChars: {
    name: ['Zeichen im Seitentitel', 'Characters in the title'],
    advice: ['Titel kürzen', 'Shorten titles'],
  },
  depth: {
    name: ['Ordnertiefe', 'Folder depth'],
    advice: ['Beiträge höher einordnen', 'Place articles higher'],
  },
  ageDays: {
    name: ['Tage seit der Änderung', 'Days since the change'],
    advice: ['Beiträge regelmäßig pflegen', 'Keep articles up to date'],
  },
  answerFirst: {
    name: ['Antwort im ersten Absatz', 'Answer in the first paragraph'],
    advice: ['Mit der Antwort beginnen', 'Begin with the answer'],
  },
  definitionTitle: {
    name: ['Titel fragt nach der Bedeutung', 'Title asks for the meaning'],
    advice: ['Begriffe erklären', 'Explain terms'],
  },
  howToTitle: {
    name: ['Titel verspricht eine Anleitung', 'Title promises a guide'],
    advice: ['Anleitungen schreiben', 'Write guides'],
  },
  numberTitle: {
    name: ['Zahl im Titel', 'Number in the title'],
    advice: ['Zahlen in den Titel nehmen', 'Use numbers in titles'],
  },
  questionHeadings: {
    name: ['Fragen als Überschriften', 'Questions as headings'],
    advice: ['Fragen als Überschriften stellen', 'Ask questions as headings'],
  },
  steps: {
    name: ['Nummerierte Schritte', 'Numbered steps'],
    advice: ['Abläufe in Schritten zeigen', 'Show procedures in steps'],
  },
  example: {
    name: ['Abschnitt mit Beispiel', 'Section with an example'],
    advice: ['Beispiele ergänzen', 'Add examples'],
  },
  code: {
    name: ['Code zum Kopieren', 'Code to copy'],
    advice: ['Code zum Kopieren anbieten', 'Offer code to copy'],
  },
  video: { name: ['Video', 'Video'], advice: ['Videos einbinden', 'Embed videos'] },
  ownData: { name: ['Eigene Daten', 'Own data'], advice: ['Eigene Daten zeigen', 'Show own data'] },
  author: { name: ['Autor genannt', 'Author named'], advice: ['Autoren nennen', 'Name authors'] },
  dateShown: {
    name: ['Datum sichtbar', 'Date shown'],
    advice: ['Stand sichtbar machen', 'Show the date'],
  },
  articleMarkup: {
    name: ['Artikel ausgezeichnet', 'Article markup'],
    advice: ['Artikel auszeichnen', 'Mark up articles'],
  },
  faqMarkup: {
    name: ['Fragen ausgezeichnet', 'Question markup'],
    advice: ['Fragen auszeichnen', 'Mark up questions'],
  },
  breadcrumbMarkup: {
    name: ['Brotkrumen ausgezeichnet', 'Breadcrumb markup'],
    advice: ['Brotkrumen auszeichnen', 'Mark up breadcrumbs'],
  },
}
const formatNames: Record<string, Texts> = {
  tool: ['Werkzeuge und Vorlagen', 'tools and templates'],
  data: ['eigene Studien und Ranglisten', 'own studies and lists'],
}

const templates: Record<Strategy['kind'], Template> = {
  topic: {
    title: ['Themengruppe {subject} aufbauen', 'Build the topic group {subject}'],
    why: [
      '{listed} seiner {pages} Seiten zu diesem Thema werden gefunden, {strong} davon gehören zu seinen stärksten. Für {missing} hast du keine eigene Seite.',
      '{listed} of its {pages} pages on this topic are found, {strong} of them are among its strongest. You have no page of your own for {missing}.',
    ],
    firstStep: [
      'Schreibe zuerst die Seite zum stärksten Vorbild. Verbinde sie in beide Richtungen mit deiner Übersicht zum Thema, neu oder vorhanden.',
      'Write the page for the strongest example first. Link it both ways with your overview of the topic, new or existing.',
    ],
  },
  strengthen: {
    title: ['Vorhandene Seiten nach vorn bringen', 'Move existing pages forward'],
    why: [
      'Zu {pages} seiner stärksten Beiträge hast du schon eine Seite, sie erscheint aber noch für kein Keyword in den gespeicherten Daten.',
      'You already have a page for {pages} of its strongest articles, but it does not appear for any keyword in the saved data yet.',
    ],
    firstStep: [
      'Öffne die eigene Seite und das Vorbild nebeneinander. Ergänze fehlende Unterfragen und verlinke die Seite aus verwandten Beiträgen.',
      'Open the own page beside the example. Add missing questions and link to it from related articles.',
    ],
  },
  feature: {
    title: ['{advice}', '{advice}'],
    why: [
      'Für {name} gelten {strong} bei seinen {strongPages} starken Beiträgen, {weak} bei {weakPages} schwachen. Das ist ein Zusammenhang, keine bewiesene Ursache.',
      'For {name} we found {strong} on its {strongPages} strong articles, {weak} on {weakPages} weak ones. This is a connection, not a proven cause.',
    ],
    firstStep: [
      'Ändere zuerst wenige eigene Beiträge und vergleiche sie nach vier Wochen mit unveränderten.',
      'Change a few own articles first and compare them with unchanged ones after four weeks.',
    ],
  },
  attack: {
    title: ['Offene Suchfragen beantworten', 'Answer overlooked search questions'],
    why: [
      'Bei {keywords} Suchbegriffen steht er nicht ganz vorn und die Schwierigkeit liegt höchstens bei {difficulty} von 100.',
      'For {keywords} keywords it is not at the very top and the difficulty is at most {difficulty} of 100.',
    ],
    firstStep: [
      'Nimm den Suchbegriff mit dem höchsten Volumen und beantworte ihn genauer und aktueller als die Seite des Konkurrenten.',
      'Take the keyword with the highest volume and answer it more precisely and more recently than the page of the competitor.',
    ],
  },
  format: {
    title: ['Prüfe {subject}', 'Consider {subject}'],
    why: [
      'Außerhalb seiner Artikel bringen {pages} solche Seiten geschätzt {visits} Besuche im Monat.',
      'Outside its articles {pages} such pages bring an estimated {visits} visits a month.',
    ],
    firstStep: [
      'Prüfe, was du ohne neue Technik anbieten kannst, und beginne mit einem einzigen Angebot dieser Art.',
      'Check what you can offer without new technology and begin with a single offer of this kind.',
    ],
  },
}

const lookFirst: Texts = [
  'Sieh nach, wie viele eigene Beiträge das schon haben. ',
  'See how many own articles already have it. ',
]
const reversed: Texts = [
  ' Prüfe, wann die Seiten aktualisiert wurden.',
  ' Check when the pages were updated.',
]
const marks = new Set(['strong', 'weak', 'own'])
export function formatted(strategy: Strategy, key: string, language: Language) {
  const value = strategy.figures[key]
  if (value === undefined) return null
  const isShare =
    strategy.kind === 'feature' && marks.has(key) && shares.has(strategy.subject as Feature)
  const number = new Intl.NumberFormat(language, {
    maximumFractionDigits: isShare || value >= 10 ? 0 : 1,
  })
  return isShare ? number.format(100 * value) + (language === 'de' ? ' %' : '%') : number.format(value)
}
const shares = new Set<Feature>([
  'answerFirst',
  'definitionTitle',
  'howToTitle',
  'numberTitle',
  'questionHeadings',
  'steps',
  'example',
  'code',
  'video',
  'ownData',
  'author',
  'dateShown',
  'articleMarkup',
  'faqMarkup',
  'breadcrumbMarkup',
])
// The subject of a stored idea in words. Its key is `kind:subject`.
export function subjectName(strategy: string, subject: string, language: Language) {
  const kind = strategy.split(':')[0]
  const names: Texts | undefined =
    kind === 'feature'
      ? (featureTexts as Partial<typeof featureTexts>)[subject as Feature]?.name
      : kind === 'format'
        ? formatNames[subject]
        : undefined
  return names ? pick(names, language) : subject
}
// The title of a stored idea, as the analysis shows it. What the idea is about stays a name.
export function ideaTitle(strategy: string, subject: string, language: Language) {
  const kind = StrategyKind.safeParse(strategy.split(':')[0]).data
  const name = subjectName(strategy, subject, language)
  if (kind === 'feature') {
    const texts = (featureTexts as Partial<typeof featureTexts>)[subject as Feature]
    return texts ? pick(texts.advice, language) : name
  }
  return kind ? pick(templates[kind].title, language).replace('{subject}', () => name) : name
}
// The words a text may use besides figures.
export function namesOf(strategy: Strategy, language: Language): Record<string, string> {
  if (strategy.kind === 'feature') {
    const { name, advice } = featureTexts[strategy.subject as Feature]
    return { name: pick(name, language), advice: pick(advice, language) }
  }
  if (strategy.kind === 'format')
    return {
      subject: pick(formatNames[strategy.subject] ?? [strategy.subject, strategy.subject], language),
    }
  return { subject: strategy.subject }
}
export const placeholder = /\{([a-zA-Z]+)\}/g
export function fill(text: string, strategy: Strategy, language: Language) {
  const names = namesOf(strategy, language)
  return text.replace(
    placeholder,
    (whole, key: string) => names[key] ?? formatted(strategy, key, language) ?? whole,
  )
}
export function fixedTemplate(strategy: Strategy, language: Language): Wording {
  const { title, why, firstStep } = templates[strategy.kind]
  const unmeasured = strategy.kind === 'feature' && strategy.figures['own'] === undefined
  return {
    title: pick(title, language),
    why: pick(why, language) + (strategy.subject === 'ageDays' ? pick(reversed, language) : ''),
    firstStep: (unmeasured ? pick(lookFirst, language) : '') + pick(firstStep, language),
  }
}
export function filled(template: Wording, strategy: Strategy, language: Language): Wording {
  return {
    title: fill(template.title, strategy, language),
    why: fill(template.why, strategy, language),
    firstStep: fill(template.firstStep, strategy, language),
  }
}

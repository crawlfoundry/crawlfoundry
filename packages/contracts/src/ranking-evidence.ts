import type { Rule } from './audit-rules.ts'
import type { SerpType } from './keywords.ts'
import {
  diagnosisTexts,
  type DiagnosisCounter,
  type DiagnosisSignal,
  type RankingDiagnosis,
} from './ranking-diagnosis.ts'

// The figures behind every entry of a diagnosis as a sentence, the same for people and programs.
// Titles, addresses and hosts come from other pages: they are data and never markup.

type Language = 'de' | 'en'
// How a reader sees days, numbers, elements, pages and rules. A program gets them as stored.
export type EvidenceFormat = {
  day: (iso: string) => string
  number: (value: number) => string
  element: (type: SerpType) => string
  page: (url: string) => string
  rule: (rule: Rule) => string
}
export const plainEvidence: EvidenceFormat = {
  ...{ day: String, number: String, element: String, page: String, rule: String },
}

type Periods = { from: string; to: string; previousFrom: string; previousTo: string }
const words = {
  de: {
    keywords: (n: string, one: boolean) => (one ? '1 Keyword' : `${n} Keywords`),
    noTitle: 'kein Titel',
    from: (a: string, b: string) => `Von ${a} auf ${b}`,
    title: (a: string, b: string) => `Von ${a} zu ${b}`,
    seen: (day: string) => `gesehen am ${day}`,
    words: 'Wörter',
    links: 'verlinkende Seiten',
    status: (url: string, status: number, day: string) =>
      `${url} hat bei der Prüfung am ${day} mit dem Fehler ${status} geantwortet.`,
    check: (url: string, day: string) => `${url} in der Prüfung vom ${day}.`,
    checks: (url: string, a: string, b: string) => `${url} in den Prüfungen vom ${a} und ${b}.`,
    instead: (to: string, from: string) => `${to} rankt statt ${from}.`,
    target: (url: string, target: string) => `${url} rankt, die Zielseite ist ${target}.`,
    several: (n: string) => `${n} zeigen mehr als eine Seite der Website.`,
    severalOne: 'Das Keyword zeigt mehr als eine Seite der Website.',
    findings: (day: string, rules: string) => `Neu in der Prüfung vom ${day}: ${rules}.`,
    outside: 'außerhalb der Liste',
    rival: (host: string, before: string, after: string) => `${host} von ${before} auf ${after}`,
    shown: 'Eingeblendet',
    clicks: 'Klicks',
    compared: (a: string, b: string) => `${a} gegen ${b}`,
    span: (a: string, b: string) => `${a} bis ${b}`,
    lost: (lost: string, of: string) =>
      `${lost} von ${of} verglichenen Keywords der Website haben verloren.`,
    look: (n: string) => `${n} verglichen.`,
    authority: (host: string, n: string) => `${host} (Autorität ${n})`,
    more: (n: string) => `und ${n} weitere`,
    unlinked: (url: string, day: string, hosts: string) =>
      `Nach der Linkliste vom ${day} verlinken nicht mehr auf ${url}: ${hosts}.`,
    linked: (day: string) => `Am ${day} waren diese Links noch da.`,
    lists: (url: string, a: string, b: string) => `${url} in den Linklisten vom ${a} und ${b}.`,
    only: 'Das ist der einzige Hinweis, bewiesen ist er nicht.',
    strongest: (n: number) => `Das ist der stärkste von ${n} Hinweisen, bewiesen ist keiner.`,
    none: 'Die gespeicherten Daten zeigen keinen Grund für den Rückgang.',
  },
  en: {
    keywords: (n: string, one: boolean) => (one ? '1 keyword' : `${n} keywords`),
    noTitle: 'no title',
    from: (a: string, b: string) => `From ${a} to ${b}`,
    title: (a: string, b: string) => `From ${a} to ${b}`,
    seen: (day: string) => `seen on ${day}`,
    words: 'words',
    links: 'linking pages',
    status: (url: string, status: number, day: string) =>
      `${url} answered with status ${status} in the check of ${day}.`,
    check: (url: string, day: string) => `${url} in the check of ${day}.`,
    checks: (url: string, a: string, b: string) => `${url} in the checks of ${a} and ${b}.`,
    instead: (to: string, from: string) => `${to} ranks instead of ${from}.`,
    target: (url: string, target: string) => `${url} ranks, the target page is ${target}.`,
    several: (n: string) => `${n} show more than one page of the website.`,
    severalOne: 'The keyword shows more than one page of the website.',
    findings: (day: string, rules: string) => `New in the check of ${day}: ${rules}.`,
    outside: 'outside the list',
    rival: (host: string, before: string, after: string) => `${host} from ${before} to ${after}`,
    shown: 'Impressions',
    clicks: 'Clicks',
    compared: (a: string, b: string) => `${a} against ${b}`,
    span: (a: string, b: string) => `${a} to ${b}`,
    lost: (lost: string, of: string) => `${lost} of ${of} compared keywords of the website lost.`,
    look: (n: string) => `${n} compared.`,
    authority: (host: string, n: string) => `${host} (authority ${n})`,
    more: (n: string) => `and ${n} more`,
    unlinked: (url: string, day: string, hosts: string) =>
      `By the link list of ${day} these no longer link to ${url}: ${hosts}.`,
    linked: (day: string) => `The links still stood on ${day}.`,
    lists: (url: string, a: string, b: string) => `${url} in the link lists of ${a} and ${b}.`,
    only: 'This is the only possible reason found, and it is not proven.',
    strongest: (n: number) => `This is the strongest of ${n} possible reasons, none is proven.`,
    none: 'The stored data shows no reason for the loss.',
  },
} satisfies Record<Language, object>

const kit = (language: Language, format: EvidenceFormat) => {
  const t = words[language]
  const at = (time: number) => format.day(new Date(time).toISOString().slice(0, 10))
  const change = ({ before, after }: { before: number; after: number }) =>
    t.from(format.number(before), format.number(after))
  return {
    ...{ t, at, change },
    keywords: (n: number) => t.keywords(format.number(n), n === 1),
    title: (value: string | null) => (value ? JSON.stringify(value.slice(0, 200)) : t.noTitle),
    compared: ({ from, to, previousFrom, previousTo }: Periods) =>
      t.compared(
        t.span(format.day(from), format.day(to)),
        t.span(format.day(previousFrom), format.day(previousTo)),
      ),
  }
}

// Numbers of one page need no "1 keyword" in front, numbers of several keywords do.
export function evidenceText(
  signal: DiagnosisSignal,
  language: Language,
  format: EvidenceFormat = plainEvidence,
): string {
  const { t, at, change, keywords, title, compared } = kit(language, format)
  const of = (n: number, text: string) => (n === 1 ? text : `${keywords(n)}: ${text}`)
  switch (signal.cause) {
    case 'pageFailed':
      return t.status(format.page(signal.url), signal.status, at(signal.checkedAt))
    case 'notIndexable':
    case 'pageMissing':
      return t.check(format.page(signal.url), at(signal.checkedAt))
    case 'pageChanged':
      return of(signal.keywords, t.instead(format.page(signal.to), format.page(signal.from)))
    case 'wrongPage':
      return of(signal.keywords, t.target(format.page(signal.url), format.page(signal.targetPage)))
    case 'severalPages':
      return signal.keywords === 1 ? t.severalOne : t.several(keywords(signal.keywords))
    case 'titleChanged':
      return `${t.title(title(signal.before), title(signal.after))}, ${t.seen(at(signal.checkedAt))}.`
    case 'lessText':
      return `${change(signal)} ${t.words}, ${t.seen(at(signal.checkedAt))}.`
    case 'fewerLinks':
      return `${change(signal)} ${t.links}, ${t.seen(at(signal.checkedAt))}.`
    case 'newFindings':
      return t.findings(at(signal.checkedAt), signal.rules.slice(0, 10).map(format.rule).join(', '))
    case 'rivalsPassed':
      return `${signal.items
        .slice(0, 5)
        .map(({ host, before, after, keywords: n }) =>
          [
            t.rival(host, before === null ? t.outside : format.number(before), format.number(after)),
            ...(n > 1 ? [`(${keywords(n)})`] : []),
          ].join(' '),
        )
        .join(', ')}.`
    case 'newElements':
      return `${signal.items
        .slice(0, 8)
        .map(({ type, keywords: n }) =>
          n > 1 ? `${format.element(type)} (${keywords(n)})` : format.element(type),
        )
        .join(', ')}.`
    case 'lessDemand':
      return `${t.shown}: ${change(signal)}, ${compared(signal)}.`
    case 'wholeWebsite':
      return t.lost(format.number(signal.lost), format.number(signal.compared))
    case 'linksLost': {
      const { items, domains, before } = signal
      const hosts = items.map(({ domain, authority }) =>
        authority === null ? domain : t.authority(domain, format.number(authority)),
      )
      const more = domains > items.length ? ` ${t.more(format.number(domains - items.length))}` : ''
      const text = t.unlinked(format.page(signal.url), format.day(signal.after), hosts.join(', ') + more)
      return before ? `${text} ${t.linked(format.day(before))}` : text
    }
  }
}
export function counterText(
  counter: DiagnosisCounter,
  language: Language,
  format: EvidenceFormat = plainEvidence,
): string {
  const { t, at, change, keywords, compared } = kit(language, format)
  switch (counter.fact) {
    case 'pageSame':
      return t.checks(format.page(counter.url), at(counter.checkedBefore), at(counter.checkedAt))
    case 'rankingPageSame':
    case 'noNewRivals':
    case 'elementsSame':
      return t.look(keywords(counter.keywords))
    case 'websiteStable':
      return t.lost(format.number(counter.lost), format.number(counter.compared))
    case 'demandSame':
      return `${t.shown}: ${change(counter)}, ${compared(counter)}.`
    case 'clicksSame':
      return `${t.clicks}: ${change(counter)}, ${compared(counter)}.`
    case 'linksSame':
      return t.lists(format.page(counter.url), format.day(counter.before), format.day(counter.after))
  }
}
// One sentence on what was found and how sure anyone can be.
export function assessment(
  { changeDate, signals }: Pick<RankingDiagnosis, 'changeDate' | 'signals'>,
  language: Language,
) {
  if (!changeDate) return diagnosisTexts.noLoss[language].reason
  const t = words[language]
  const [first] = signals
  if (!first) return t.none
  const { reason } = diagnosisTexts[first.cause][language]
  return `${reason} ${signals.length === 1 ? t.only : t.strongest(signals.length)}`
}

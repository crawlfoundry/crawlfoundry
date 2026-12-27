import type { StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Company, CompanyField } from './company-profile-api.ts'
import { areas, countOf, keyOf, type Board, type Listed, type State } from './knowledge-brief-api.ts'
import type { Label } from './messages.ts'

// What the page shows, without a browser: the ten areas, their order and what is still open.
export const areaView = {
  brand: { name: 'kxBrand', hint: 'kxBrandHint', icon: 'star' },
  offer: { name: 'kxOffer', hint: 'kxOfferHint', icon: 'layers' },
  audience: { name: 'kxAudience', hint: 'kxAudienceHint', icon: 'user' },
  tone: { name: 'kxTone', hint: 'kxToneHint', icon: 'language' },
  locations: { name: 'kxLocations', hint: 'kxLocationsHint', icon: 'place' },
  people_evidence: { name: 'kxPeople', hint: 'kxPeopleHint', icon: 'checked' },
  products_prices: { name: 'kxProducts', hint: 'kxProductsHint', icon: 'tag' },
  questions: { name: 'kxQuestions', hint: 'kxQuestionsHint', icon: 'help' },
  competitors: { name: 'kxCompetitors', hint: 'kxCompetitorsHint', icon: 'compare' },
  taboos: { name: 'kxTaboos', hint: 'kxTaboosHint', icon: 'shield' },
} as const satisfies Record<StatementArea, { name: Label; hint: Label; icon: SymbolName }>

export function confirmedCount(counts: Board['counts'], area?: StatementArea) {
  return (
    countOf(counts, 'confirmed', area) -
    counts.reduce((n, r) => (!area || r.area === area ? n + (r.expired ?? 0) : n), 0)
  )
}

export const expired = (row: Row) =>
  !!row.validUntil && row.validUntil < new Date().toISOString().slice(0, 10)
export type Row = Listed['items'][number]
// A decision shows at once. It holds until the server's answer has a newer version of the entry.
export type Mark = { version: number; state: State; text?: string; area?: StatementArea }
export function marked({ counts, items }: Board, marks: ReadonlyMap<string, Mark>): Board {
  const change = new Map<string, number>()
  const move = (area: StatementArea, state: State, by: number) =>
    change.set(area + ' ' + state, (change.get(area + ' ' + state) ?? 0) + by)
  const changes = new Map<StatementArea, number>()
  const gone = new Set<string>()
  const rows = items.map((row) => {
    const mark = marks.get(keyOf(row))
    if (mark?.version !== row.version) return row
    const next = { ...row, state: mark.state, area: mark.area ?? row.area, text: mark.text ?? row.text }
    if (next.text !== row.text || next.area !== row.area) next.edit = 'mine'
    if (row.previous && row.state === 'proposed') {
      changes.set(row.area, (changes.get(row.area) ?? 0) - 1)
      if (next.state === 'proposed') changes.set(next.area, (changes.get(next.area) ?? 0) + 1)
    }
    move(row.area, row.state, -1)
    move(next.area, next.state, 1)
    // A change that is taken stands in the place of the old statement.
    if (row.previous && next.state === 'confirmed') gone.add(keyOf(row.previous))
    return { ...next, previous: next.state === 'proposed' ? row.previous : null }
  })
  if (!change.size) return { counts, items }
  for (const row of rows) if (gone.has(keyOf(row))) move(row.area, row.state, -1)
  const states = ['proposed', 'confirmed', 'rejected'] as const
  return {
    items: rows.filter((row) => !gone.has(keyOf(row))),
    counts: areas.flatMap((area) =>
      states.flatMap((state) => {
        const count = countOf(counts, state, area) + (change.get(area + ' ' + state) ?? 0)
        const old = counts.find((row) => row.area === area && row.state === state)
        const changed = (old?.changed ?? 0) + (state === 'proposed' ? (changes.get(area) ?? 0) : 0)
        return count > 0 ? [{ ...old, area, state, count, changed: Math.max(0, changed) }] : []
      }),
    ),
  }
}

// The row somebody opened, as it is now. A confirmed proposal goes on under the ID of its entry.
export const follow = (items: Row[], row: Row) =>
  items.find((other) => keyOf(other) === keyOf(row)) ??
  items.find(
    (other) => other.state === 'confirmed' && row.state === other.state && row.text === other.text,
  ) ??
  row

// What waits for a decision comes first, a changed statement before a new one. The company profile
// leads the confirmed ones, the others stay in the order they were entered.
const rank = (row: Row) => (row.state === 'proposed' ? (row.previous ? 0 : 1) : row.field ? 2 : 3)
// A statement with an open change stands in the row of that change.
export const replaced = (items: Row[], area?: StatementArea) => {
  const keys = new Set(
    items.flatMap(({ state, previous }) => (state === 'proposed' && previous ? [keyOf(previous)] : [])),
  )
  return items.filter((row) => keys.has(keyOf(row)) && (!area || row.area === area))
}
export function rowsOf(items: Row[], area: StatementArea) {
  const old = replaced(items, area)
  return items
    .filter((row) => row.area === area && row.state !== 'rejected' && !old.includes(row))
    .toSorted((a, b) => rank(a) - rank(b) || (a.state === 'confirmed' ? a.updatedAt - b.updatedAt : 0))
}
export const openRows = (items: Row[]) =>
  areas.flatMap((area) => rowsOf(items, area).filter((row) => row.state === 'proposed'))

// Longer ones have a page of their own with a title, dates and tags.
export const inlineLimit = 600
export const isLong = (row: Row) => row.shortened || row.text.length > inlineLimit

export const editLabel = ({ edit }: Row) => (edit === 'mine' ? 'kxEditedByYou' : 'kxEdited')

// Only programs hand in proposals of their own, and a person can open a rejected note again.
export const originOf = ({ origin, state }: Row) =>
  origin === 'analysis' ? 'kxFromAnalysis' : state === 'proposed' ? 'kxHanded' : 'kxMine'

// The page a statement was found on. An origin such as "phone call" has no address.
export function pageLink(
  page: string | null,
  site: { origin?: string | null | undefined; domain: string },
) {
  if (!page) return undefined
  if (/^https?:\/\//.test(page) && URL.canParse(page)) return page
  if (!page.startsWith('/') || page.startsWith('//')) return undefined
  return (site.origin ?? 'https://' + site.domain).replace(/\/$/, '') + page
}

export type Suggested = {
  id: CompanyField
  text: string
  // The confirmed text, when the proposal differs from it.
  before?: string
  question?: string
  sources: { ref: string; quote: string }[]
  own: boolean
}
export const profileLimits = {
  brand: 120,
  offer: 5000,
  audience: 2400,
  tone: 1600,
  goals: 4000,
} as const
export const profileFields = ['brand', 'offer', 'audience', 'tone', 'goals'] as const
type Known = Partial<Record<CompanyField, string | null>>
// What a person stated comes first. The proposal fills the rest, and what it cannot prove
// stays a question.
export function suggestions({ proposal }: Pick<Company, 'proposal'>, known: Known): Suggested[] {
  if (!proposal) return []
  const { statements, questions } = proposal.body
  return profileFields.map((id) => {
    const before = known[id] ?? ''
    const found = statements.filter((row) => row.field === id)
    const text = found
      .map((row) => row.text)
      .join(id === 'brand' ? ' ' : '\n')
      .slice(0, profileLimits[id])
    const own = !!before && (id === 'goals' || !text || text === before)
    const question = questions.find((row) => row.field === id)?.text
    return {
      id,
      text: own ? before : text,
      own,
      sources: own ? [] : found.flatMap((row) => row.sources),
      ...(before && !own && { before }),
      ...(question && !before && !text && { question }),
    }
  })
}
export const isOpen = (item: Suggested) => !item.own && !!(item.text || item.question)

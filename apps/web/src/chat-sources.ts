import type { ChatPart } from '@crawlfoundry/contracts/chat'
import type { Route, Search } from './context.ts'
import type { Label } from './messages.ts'
import { pageTitles } from './context.ts'

// Which pages of the app show what an answer read. The model names the query behind a figure, such
// as 42 (audit.overview). Only queries this answer really read become a mark, everything else
// stays the text it is, so an answer can never bring an address of its own.

type Page = { route: Route; search?: Search; name?: Label }
const areaPages: Record<string, Page> = {
  actions: { route: '/action' },
  ai_visibility: { route: '/ki/tracking' },
  audit: { route: '/audit' },
  backlinks: { route: '/backlinks' },
  competitors: { route: '/domains' },
  content: { route: '/content' },
  domains: { route: '/domain' },
  keywords: { route: '/datenbank' },
  knowledge: { route: '/wissen' },
  local: { route: '/gebiet' },
  rankings: { route: '/rankings' },
  reports: { route: '/berichte' },
  search_console: { route: '/uebersicht', search: { tab: 'google' }, name: 'googleSearch' },
  visitors: { route: '/uebersicht', search: { tab: 'besucher' }, name: 'monitoring' },
}
export type Source = { number: number; name: Label; route: Route; search: Search }
export type Sources = { list: Source[]; of: ReadonlyMap<string, Source> }

const areaOf = (query: string) => query.slice(0, query.indexOf('.'))
const query = '[a-z_]+(?:\\.[a-z_]+)+'
const list = `${query}(?:\\s*[,;+&]\\s*${query})*`
// (audit.overview), [audit.overview, audit.runs] or `audit.overview`, with the space before it.
export const cited = new RegExp(`\\s?(?:\\(\`?${list}\`?\\)|\\[\`?${list}\`?\\]|\`${list}\`)`, 'g')
export const namesIn = (mark: string) => mark.match(new RegExp(query, 'g')) ?? []

export function sourcesOf(parts: ChatPart[]): Sources {
  const read = new Set<string>()
  const texts: string[] = []
  for (const { payload } of parts) {
    if (payload.kind === 'text') texts.push(payload.text)
    const done = payload.kind === 'display' || (payload.kind === 'call' && payload.outcome === 'ok')
    const inner = done && payload.input.id
    if (typeof inner === 'string' && areaPages[areaOf(inner)]) read.add(inner)
  }
  // Numbered as the text names them. What was read without a mark follows.
  const named = texts.flatMap((text) => text.match(cited) ?? []).flatMap(namesIn)
  const order = new Set([...named.filter((id) => read.has(id)), ...read])
  const pages = new Map<string, Source>()
  const of = new Map<string, Source>()
  for (const id of order) {
    const area = areaOf(id)
    const { route, search = {}, name = pageTitles[route] } = areaPages[area]!
    const source = pages.get(area) ?? { number: pages.size + 1, name, route, search }
    pages.set(area, source)
    of.set(id, source)
  }
  return { list: [...pages.values()], of }
}

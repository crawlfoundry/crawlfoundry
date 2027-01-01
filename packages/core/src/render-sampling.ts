import type {
  Observations,
  RenderFacts,
  RenderGroup,
  RenderReason,
  RenderSummary,
  RenderWhy,
} from '@crawlfoundry/contracts/evidence'
import { renderGroupLimit } from '@crawlfoundry/contracts/evidence'
import { comparableText } from '@crawlfoundry/contracts/whitespace'
import { pathOnly } from '@crawlfoundry/contracts/fetch'

// Rule set 11. Which pages of a site crawl need a browser. Pages are grouped by
// template (path pattern plus a markup skeleton of the raw HTML), a few pages per
// template are rendered and compared with their raw HTML, and only templates whose
// rendered DOM differs are rendered completely. A small control sample checks the
// templates that did not need it, quick rules render obvious app shells at once.
// Everything here is deterministic for a given seed and page order.

// Pages rendered per template before deciding. Three keep a single odd page from
// deciding alone and stay cheap on sites with many templates.
export const samplesPerTemplate = 3
// Share of the remaining pages of an 'html' template that are rendered as a control.
export const controlShare = 0.05
// MinHash similarity of two skeletons of the same template.
export const templateSimilarity = 0.7
// Differences that matter. Text changes below both bounds are noise such as dates,
// counters or a cookie notice.
export const contentDelta = { words: 50, share: 0.2 } as const
export const linkDelta = { targets: 3, share: 0.1 } as const
// Few words that scripts must fill. A framework marker with less text needs a browser.
export const shellWords = { empty: 30, framework: 80 } as const

// Longest path kept as the example of a template (RenderGroup).
const exampleLength = 200
const hashes = 24
const scanBytes = 256 * 1024
// FNV-1a, 32 bit, with a seed per MinHash slot.
function fnv(text: string, seed: number) {
  let h = (0x811c9dc5 ^ seed) >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}
const inline = new Set([
  'a',
  'abbr',
  'b',
  'br',
  'circle',
  'code',
  'em',
  'g',
  'i',
  'link',
  'meta',
  'path',
  'rect',
  'small',
  'source',
  'span',
  'strong',
  'sub',
  'sup',
  'svg',
  'use',
  'wbr',
])
// A class name without generated parts: digits, CSS module and CSS-in-JS suffixes.
function className(value: string) {
  return value
    .toLowerCase()
    .replace(/(?:__|-|_)[a-z0-9]{5,}$/, '')
    .replace(/[0-9]+/g, '')
    .slice(0, 40)
}
const shellId = /\bid\s*=\s*["']?(?:root|app|__next|__nuxt|___gatsby|svelte)/i
const frameworkMarker =
  /__NEXT_DATA__|\/_next\/static\/|data-reactroot|\bng-version=|data-server-rendered|window\.__NUXT__|id=["']?__nuxt|data-v-app|__sveltekit|id=["']?___gatsby/i

function hints(head: string) {
  const empty = /\s*<\/(?:div|main)>/iy
  const reminder =
    /[\s\S]{0,600}?(?:enable javascript|javascript (?:is )?(?:required|disabled)|requires javascript|turn on javascript|javascript (?:aktivieren|einschalten)|aktivieren sie javascript|javascript ist deaktiviert)[\s\S]{0,600}?<\/noscript>/iy
  let scripts = 0
  let shell = false
  let noscript = false
  for (const [tag] of head.matchAll(/<script\b[^>]*(?:>|$)/gi)) if (/\bsrc\s*=/i.test(tag)) scripts++
  for (const tag of head.matchAll(/<(?:div|main|body)\b[^>]*(?:>|$)/gi)) {
    empty.lastIndex = tag.index + tag[0].length
    shell ||= shellId.test(tag[0]) && empty.test(head)
  }
  for (const tag of head.matchAll(/<noscript\b[^>]*(?:>|$)/gi)) {
    reminder.lastIndex = tag.index + tag[0].length
    noscript ||= reminder.test(head)
  }
  return { scripts, shell, noscript }
}

function visibleMarkup(head: string) {
  const opening = /<(script|style|template)\b[^>]*(?:>|$)/gi
  const ends = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi, template: /<\/template\s*>/gi }
  const unclosed = new Set<string>()
  let start = 0
  let markup = ''
  for (let tag = opening.exec(head); tag; tag = opening.exec(head)) {
    const name = tag[1]!.toLowerCase() as keyof typeof ends
    if (unclosed.has(name)) continue
    const end = ends[name]
    end.lastIndex = opening.lastIndex
    if (!end.test(head)) {
      unclosed.add(name)
      continue
    }
    markup += head.slice(start, tag.index)
    if (name === 'script' && /\bsrc\s*=/i.test(head.slice(tag.index, end.lastIndex)))
      markup += '<script src>'
    start = opening.lastIndex = end.lastIndex
  }
  return markup + head.slice(start)
}

// What the raw HTML of one page shows before any script runs.
export type RawSignals = {
  // MinHash of the distinct structural tags with their leading class names.
  skeleton: number[]
  words: number
  scripts: number
  shell: boolean
  noscript: boolean
  framework: boolean
}
export function rawSignals(html: string): RawSignals {
  const head = html.length > scanBytes ? html.slice(0, scanBytes) : html
  const markup = visibleMarkup(head)
  const tokens = new Set<string>()
  for (const match of markup.matchAll(/<([a-zA-Z][a-zA-Z0-9-]{0,30})\b([^>]{0,600})>/g)) {
    const tag = (match[1] ?? '').toLowerCase()
    if (inline.has(tag)) continue
    const classes = /\bclass\s*=\s*["']([^"']{0,300})["']/i
      .exec(match[2] ?? '')?.[1]
      ?.split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(className)
    tokens.add(tag + (classes?.length ? '.' + classes.join('.') : ''))
    if (tokens.size >= 600) break
  }
  const skeleton = Array.from({ length: hashes }, () => 0xffffffff)
  for (const token of tokens)
    for (let k = 0; k < hashes; k++) skeleton[k] = Math.min(skeleton[k] ?? 0, fnv(token, k * 0x9e3779b1))
  const text = markup.replace(/<[^>]*(?:>|$)/g, (tag) => (tag.endsWith('>') ? ' ' : tag))
  const word = /[\p{L}\p{N}]{2,}/gu
  let words = 0
  while (words < 100_000 && word.exec(text)) words++
  return {
    skeleton: tokens.size ? skeleton : [],
    words,
    ...hints(head),
    framework: frameworkMarker.test(head),
  }
}
export function similarity(a: readonly number[], b: readonly number[]) {
  if (!a.length || a.length !== b.length) return a.length === b.length ? 1 : 0
  let same = 0
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++
  return same / a.length
}
// Quick rules that need a browser without a sample.
export function quickReasons(signals: RawSignals): RenderReason[] {
  const reasons: RenderReason[] = []
  if (signals.shell) reasons.push('shell')
  if (signals.noscript) reasons.push('noscript')
  if (signals.words < shellWords.empty && signals.scripts > 0) reasons.push('script_only')
  if (signals.framework && signals.words < shellWords.framework) reasons.push('framework')
  return reasons
}

const language = /^[a-z]{2}(?:[-_][a-z]{2,4})?$/i
// The path pattern of a template. A language prefix and the section of a deeper path
// stay, every other segment becomes *. /blog/my-post/ and /blog/other/ share /blog/*/,
// one-segment pages share /*/ and are told apart by their skeleton.
export function pathPattern(path: string) {
  const clean = pathOnly(path)
  if (clean === '/') return '/'
  const trailing = clean.endsWith('/')
  const parts = clean.split('/').filter(Boolean)
  const kept: string[] = []
  let index = 0
  if (parts.length > 1 && language.test(parts[0] ?? '')) kept.push((parts[index++] ?? '').toLowerCase())
  const rest = parts.length - index
  for (let i = index; i < parts.length; i++) {
    const part = parts[i] ?? ''
    const section = rest > 1 && i === index && !/\d/.test(part) && part.length <= 40
    kept.push(section ? part.toLowerCase() : '*')
  }
  const pattern = '/' + kept.join('/') + (trailing ? '/' : '')
  return pattern.length <= 160 ? pattern : pattern.slice(0, 159) + '*'
}

// The parts of a parsed page the comparison reads (see analyze in rules.ts).
export type PageView = {
  facts: Observations
  links: readonly string[]
  elements?: number
  limited?: boolean
  title?: string | undefined
  description?: string | undefined
  canonical?: string
  terms?: Map<string, number>
  important?: Set<string>
  layout?: readonly string[]
}

function compareLinks(
  raw: PageView,
  rendered: PageView,
  facts: Partial<RenderFacts>,
  reasons: Set<RenderReason>,
  complete: boolean,
) {
  if (raw.limited || rendered.limited) {
    facts.linksLimited = true
    return []
  }
  const before = new Set(raw.links)
  const after = new Set(rendered.links)
  const added = [...after].filter((path) => !before.has(path))
  const removed = complete ? before.size - after.size + added.length : 0
  if (removed || added.length) facts.links = Math.min(after.size, 1000)
  if (added.length) facts.added = Math.min(added.length, 1000)
  const unchanged = raw.layout?.filter((path) => after.has(path)).length ?? 0
  if (removed >= linkDelta.targets && removed >= linkDelta.share * (before.size - unchanged)) {
    facts.removed = Math.min(removed, 1000)
    reasons.add('links')
  }
  if (added.length >= linkDelta.targets && added.length >= linkDelta.share * after.size)
    reasons.add('links')
  return added
}

function compareStructured(
  a: Observations,
  b: Observations,
  facts: Partial<RenderFacts>,
  reasons: Set<RenderReason>,
) {
  const first = a.structured
  const second = b.structured
  if (first?.skipped || second?.skipped || first?.malformed || second?.malformed) {
    facts.structuredLimited = true
    return
  }
  if ((first?.entities ?? 0) !== (second?.entities ?? 0)) {
    facts.structured = Math.min(second?.entities ?? 0, 8192)
    reasons.add('structured')
  }
}
const words = (f: Observations) => f.content?.words ?? 0
// Raw HTML against the rendered DOM of one page: the rendered values that differ and
// the reasons that make the difference matter. Rendered values are only kept where
// they differ, so an equal page stores nothing beyond why it was rendered.
export function compareRender(raw: PageView, rendered: PageView, complete = true) {
  const a = raw.facts
  const b = rendered.facts
  const facts: Partial<RenderFacts> = {}
  const reasons = new Set<RenderReason>()
  const titleChanged =
    raw.title !== rendered.title || comparableText(a.title ?? '') !== comparableText(b.title ?? '')
  if (titleChanged || a.titles !== b.titles) {
    if (titleChanged) facts.title = b.title
    if (a.titles !== b.titles) facts.titles = b.titles
    reasons.add('title')
  }
  if (a.noindex !== b.noindex) {
    facts.noindex = b.noindex
    reasons.add('robots')
  }
  const ca = a.technical?.canonical
  const cb = b.technical?.canonical
  if (
    cb !== undefined &&
    (ca !== cb ||
      raw.canonical !== rendered.canonical ||
      a.technical?.canonicalPath !== b.technical?.canonicalPath)
  ) {
    if (ca !== cb || raw.canonical !== rendered.canonical) facts.canonical = cb
    if (a.technical?.canonicalPath !== b.technical?.canonicalPath)
      facts.canonicalPath = b.technical?.canonicalPath ?? null
    reasons.add('canonical')
  }
  if (a.headings !== b.headings && (complete || b.headings > a.headings)) {
    facts.headings = b.headings
    reasons.add('heading')
  }
  const wa = words(a)
  const wb = words(b)
  if (wa !== wb && (complete || wb > wa)) {
    facts.words = wb
    if (
      Math.abs(wb - wa) >= contentDelta.words &&
      Math.abs(wb - wa) >= contentDelta.share * Math.max(wa, wb)
    )
      reasons.add('content')
  }
  const added = compareLinks(raw, rendered, facts, reasons, complete)
  compareStructured(a, b, facts, reasons)
  return { facts, reasons: [...reasons], added }
}

type Group = {
  pattern: string
  skeleton: number[]
  pages: number
  samples: number
  // Samples handed out but not answered yet.
  open: number
  results: { failed: boolean; reasons: RenderReason[] }[]
  decision?: 'render' | 'html' | 'failed'
  reasons: Set<RenderReason>
  rendered: number
  failed: number
  // Pages whose outcome named a difference.
  differing: number
  // The first page, then the first one that differs.
  example: string
}
// late: a control page chosen by finish(), because its template closed after it was crawled.
type Page = { group: number; why?: RenderWhy; done?: boolean; quick?: RenderReason[]; late?: true }
export type PlannerOptions = {
  mode: 'auto' | 'all'
  // A stable value per run, such as its effect id. Chooses the control sample.
  seed: string
  samples?: number
  control?: number
  // Quick rules from the raw HTML (quickReasons). The device check (rule set 13) turns
  // them off and passes its own hint per page instead.
  quick?: boolean
}
// Decides page by page in crawl order which pages to render, and closes the templates
// as their samples come back. finish() lists the pages of templates that turned out
// to need rendering after they were crawled.
export class RenderPlanner {
  readonly #groups: Group[] = []
  readonly #byPattern = new Map<string, number[]>()
  readonly #pages = new Map<string, Page>()
  readonly #options: Required<PlannerOptions>
  #control = 0
  #controlHits = 0
  constructor(options: PlannerOptions) {
    this.#options = { samples: samplesPerTemplate, control: controlShare, quick: true, ...options }
  }
  // Assigns a crawled page to its template and returns the template's index.
  observe(path: string, signals: RawSignals) {
    const known = this.#pages.get(path)
    if (known) return known.group
    const pattern = pathPattern(path)
    const candidates = this.#byPattern.get(pattern) ?? []
    let index = candidates.find(
      (i) => similarity(this.#groups[i]?.skeleton ?? [], signals.skeleton) >= templateSimilarity,
    )
    if (index === undefined) {
      index = this.#groups.length
      this.#groups.push({
        pattern,
        skeleton: signals.skeleton,
        pages: 0,
        samples: 0,
        open: 0,
        results: [],
        reasons: new Set(),
        rendered: 0,
        failed: 0,
        differing: 0,
        example: path,
      })
      this.#byPattern.set(pattern, [...candidates, index])
    }
    const group = this.#groups[index]
    if (group) group.pages++
    this.#pages.set(path, { group: index })
    return index
  }
  // Why this page should be rendered now, or undefined to keep its raw HTML. `eager`
  // is a hint of the caller, such as Vary: User-Agent: the page is checked at once like
  // a quick rule while its template is still open, and counts as one of its samples.
  want(path: string, signals: RawSignals, eager = false): RenderWhy | undefined {
    const page = this.#pages.get(path)
    const group = page && this.#groups[page.group]
    if (!page || !group) return undefined
    if (page.why) return undefined
    let why: RenderWhy | undefined
    const quick = this.#options.quick ? quickReasons(signals) : []
    if (this.#options.mode === 'all') why = 'all'
    else if (quick.length) {
      page.quick = quick
      why = 'quick'
    } else if (eager && !group.decision) why = 'quick'
    else if (!group.decision && !this.#options.samples && !group.results.length && !group.open) {
      group.decision = 'html'
      if (this.#chance(path)) {
        this.#control++
        why = 'control'
      }
    } else if (group.decision === 'render') why = 'template'
    else if (!group.decision && group.samples < this.#options.samples) {
      group.samples++
      group.open++
      why = 'sample'
    } else if (group.decision === 'html' && this.#chance(path)) {
      this.#control++
      why = 'control'
    }
    if (why) page.why = why
    return why
  }
  // The outcome of a render handed out by want().
  record(path: string, outcome: { failed: boolean; reasons: readonly RenderReason[] }) {
    const page = this.#pages.get(path)
    const group = page && this.#groups[page.group]
    if (!page?.why || !group || page.done) return
    page.done = true
    if (outcome.failed) group.failed++
    else group.rendered++
    if (!outcome.failed && outcome.reasons.length && !group.differing++) group.example = path
    // A quick rule renders its template only when the page really changed.
    if (page.why === 'quick' && !outcome.failed && outcome.reasons.length) {
      group.decision = 'render'
      for (const reason of [...(page.quick ?? []), ...outcome.reasons]) group.reasons.add(reason)
    } else if (page.why === 'quick' && !group.decision) {
      // An unchanged quick page counts as one sample of its template.
      group.results.push({ failed: outcome.failed, reasons: [] })
      if (group.results.length >= this.#options.samples) this.#decide(group)
    }
    if (page.why === 'sample') {
      group.open--
      group.results.push({ failed: outcome.failed, reasons: [...outcome.reasons] })
      if (!group.decision && group.results.length >= this.#options.samples) this.#decide(group)
    }
    if (page.why === 'control' && !outcome.failed && outcome.reasons.length) {
      this.#controlHits++
      group.decision = 'render'
      group.reasons.add('control')
      for (const reason of outcome.reasons) group.reasons.add(reason)
    }
    if (this.#options.mode === 'all') group.decision = 'render'
  }
  // Fewer samples per template from now on, never more. Templates whose answered
  // samples already reach the new count are decided at once. With 0 a new template
  // starts as HTML and only the control sample checks it. The device check (rule set
  // 13) narrows once many templates of a site matched.
  narrow(samples: number) {
    if (samples < 0 || samples >= this.#options.samples) return
    this.#options.samples = samples
    for (const group of this.#groups)
      if (!group.decision && !group.open && group.results.length >= samples) this.#decide(group)
  }
  // How many templates were decided, and how many of them differ.
  decided() {
    let decided = 0
    let differing = 0
    for (const group of this.#groups) {
      if (group.decision) decided++
      if (group.decision === 'render') differing++
    }
    return { decided, differing }
  }
  // A page handed out but never rendered, because the budget ended or the run stopped.
  cancel(path: string) {
    const page = this.#pages.get(path)
    const group = page && this.#groups[page.group]
    if (!page?.why || page.done || !group) return
    if (page.why === 'sample') {
      group.open--
      group.samples--
    }
    if (page.why === 'control') this.#control--
    delete page.why
  }
  #decide(group: Group) {
    const answered = group.results.filter((r) => !r.failed)
    const differing = answered.filter((r) => r.reasons.length)
    if (differing.length) {
      group.decision = 'render'
      for (const result of differing) for (const reason of result.reasons) group.reasons.add(reason)
    } else if (answered.length * 2 > group.results.length) group.decision = 'html'
    else if (group.results.length) {
      group.decision = 'failed'
      group.reasons.add('failed')
    }
  }
  // Deterministic per seed and path: about `control` of the pages.
  #chance(path: string) {
    // FNV alone barely moves its high bits when only the last digits of a path differ,
    // so a final avalanche spreads neighbouring paths evenly.
    let h = fnv(this.#options.seed + '\n' + path, 0x5bd1e995)
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
    h = (h ^ (h >>> 16)) >>> 0
    return h / 0x100000000 < this.#options.control
  }
  // Closes templates whose samples all came back and returns the crawled pages of
  // templates that need rendering but were not rendered, in crawl order. Pages of
  // templates that closed as HTML after they were crawled join the control sample here.
  finish() {
    for (const group of this.#groups)
      if (!group.decision && !group.open && group.results.length) this.#decide(group)
    const missing: string[] = []
    for (const [path, page] of this.#pages) {
      const group = this.#groups[page.group]
      if (page.why) continue
      if (group?.decision === 'render') missing.push(path)
      else if (group?.decision === 'html' && (page.late || this.#chance(path))) {
        page.late = true
        missing.push(path)
      }
    }
    return missing
  }
  // Hands out a page that finish() listed.
  catchUp(path: string): RenderWhy | undefined {
    const page = this.#pages.get(path)
    const group = page && this.#groups[page.group]
    if (!page || !group || page.why) return undefined
    if (group.decision === 'render') page.why = this.#options.mode === 'all' ? 'all' : 'template'
    else if (page.late) {
      this.#control++
      page.why = 'control'
    }
    return page.why
  }
  group(path: string) {
    const page = this.#pages.get(path)
    return page ? this.#groups[page.group] : undefined
  }
  // Every template with its counts, decision and reasons, largest first.
  templates() {
    return this.#groups
      .map((group) => ({
        pattern: group.pattern,
        pages: group.pages,
        checked: group.rendered,
        failed: group.failed,
        differing: group.differing,
        decision: group.decision ?? ('open' as const),
        reasons: [...group.reasons] as string[],
      }))
      .sort((a, b) => b.pages - a.pages || (a.pattern < b.pattern ? -1 : 1))
  }
  summary(stop: RenderSummary['stop'], ms: number): RenderSummary {
    let rendered = 0,
      failed = 0,
      pages = 0
    const list: RenderGroup[] = []
    for (const group of this.#groups) {
      pages += group.pages
      rendered += group.rendered
      failed += group.failed
      const reasons = [...group.reasons]
      if (this.#options.mode === 'all') reasons.unshift('all')
      list.push({
        pattern: group.pattern,
        pages: group.pages,
        rendered: group.rendered,
        failed: group.failed,
        decision: group.decision ?? 'open',
        reasons: [...new Set(reasons)],
        ...(group.decision !== 'html' &&
          this.#options.mode === 'auto' &&
          group.example.length <= exampleLength && { example: group.example }),
      })
    }
    const larger = (a: RenderGroup, b: RenderGroup) =>
      b.pages - a.pages || (a.pattern < b.pattern ? -1 : 1)
    const enough = (group: RenderGroup) => Number(group.decision === 'html')
    const kept = list
      .sort((a, b) => enough(a) - enough(b) || larger(a, b))
      .slice(0, renderGroupLimit)
      .sort(larger)
    // The stored summary has 16 KB. The examples give way, the decisions never.
    if (new TextEncoder().encode(JSON.stringify(kept)).length > 15_000)
      for (const group of kept) delete group.example
    return {
      mode: this.#options.mode,
      state: stop ? 'partial' : 'complete',
      ...(stop && { stop }),
      pages,
      rendered,
      failed,
      skipped: pages - rendered - failed,
      groups: this.#groups.length,
      control: this.#control,
      controlHits: this.#controlHits,
      ms: Math.min(Math.round(ms), 86_400_000),
      list: kept,
    }
  }
}

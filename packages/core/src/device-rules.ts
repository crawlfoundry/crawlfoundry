import type { DeviceFacts, Observations, Rule } from '@crawlfoundry/contracts/evidence'
import type { DeviceReason } from '@crawlfoundry/contracts/devices'
import { compareRender, contentDelta, linkDelta, type PageView } from './render-sampling.ts'

// Rule set 13. Google indexes the mobile version of a page. The crawl fetches every
// page with a mobile user agent and the desktop version only where it can differ
// (device-crawl.ts in the worker). These rules compare both versions of one page and
// read the mobile page itself:
// - device_content_delta: the mobile version lacks a clear part of the desktop text
//   or has no H1 where the desktop version has one.
// - device_metadata_delta: status, title, description, robots or canonical differ.
// - device_structured_missing: the desktop version has structured data the mobile
//   version lacks, which Google then never reads.
// - device_links_missing: internal links only the desktop version carries, so Google
//   never follows them from this page.
// - mobile_alternate_invalid: the mobile request is sent to another host (a separate
//   mobile address) but the desktop page names no mobile alternate.
// - viewport_fixed: a viewport tag without width=device-width, so phones show the
//   desktop layout scaled down. A missing tag stays viewport_missing (rule set 9).
export function thirteen(f: Observations, add: (rule: Rule) => void) {
  if (f.technical?.viewportFixed) add('viewport_fixed')
  const d = f.device
  if (!d || d.failure) return
  if (d.why === 'separate') {
    if (!f.technical?.mobileAlternate) add('mobile_alternate_invalid')
    return
  }
  const mobile = f.content?.words ?? 0
  const desktop = d.words ?? mobile
  const missing = desktop - mobile
  if (
    !f.noindex &&
    ((missing >= contentDelta.words && missing >= contentDelta.share * desktop) ||
      (f.headings === 0 && (d.headings ?? 0) > 0))
  )
    add('device_content_delta')
  if (
    d.status !== undefined ||
    d.title !== undefined ||
    d.titles !== undefined ||
    d.description !== undefined ||
    d.noindex !== undefined ||
    d.canonical !== undefined ||
    d.canonicalPath !== undefined
  )
    add('device_metadata_delta')
  if (d.structured !== undefined && d.structured > (f.structured?.entities ?? 0))
    add('device_structured_missing')
  const added = d.added ?? 0
  if (added >= linkDelta.targets && added >= linkDelta.share * (d.links ?? added))
    add('device_links_missing')
}

// One fetched version of a page: its status and, for a 200 page, its parsed view.
export type DeviceView = { status: number; view?: PageView | undefined }
const folded = (text: string | null | undefined) =>
  text?.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim() ?? ''
// The mobile version against the desktop version of one page. Desktop values are kept
// only where they differ, with the reasons that make the difference matter. The same
// comparison as raw against rendered (compareRender), plus status, description and
// viewport, so both checks judge a difference alike.
export function compareDevices(mobile: DeviceView, desktop: DeviceView) {
  const facts: Partial<DeviceFacts> = {}
  const reasons = new Set<DeviceReason>()
  let added: string[] = []
  if (mobile.status !== desktop.status) {
    facts.status = desktop.status
    reasons.add('status')
  }
  const a = mobile.view
  const b = desktop.view
  if (a && b) {
    const delta = compareRender(a, b)
    Object.assign(facts, delta.facts)
    for (const reason of delta.reasons) reasons.add(reason as DeviceReason)
    added = delta.added
    if (folded(a.facts.description) !== folded(b.facts.description)) {
      facts.description = b.facts.description
      reasons.add('title')
    }
    const va = a.facts.technical?.viewport
    const vb = b.facts.technical?.viewport
    if (va !== undefined && vb !== undefined && va !== vb) {
      facts.viewport = vb
      reasons.add('viewport')
    }
  }
  const meta = b && {
    titles: b.facts.titles,
    descriptions: b.facts.descriptions,
    titleChars: b.facts.technical?.titleChars,
    descriptionChars: b.facts.technical?.descriptionChars,
  }
  return { facts, reasons: [...reasons], added, meta }
}

// The facts of the desktop version: the mobile facts with the differing desktop values.
// Structured data keeps the mobile detail, only its entity count can differ.
type Metadata = ReturnType<typeof compareDevices>['meta']
export function desktopFacts(f: Observations, d: DeviceFacts, meta?: Metadata): Observations {
  if (d.failure || d.why === 'separate') return f
  return {
    ...f,
    ...(d.title !== undefined && { title: d.title }),
    ...(d.titles !== undefined && { titles: d.titles }),
    ...(meta && { titles: meta.titles, descriptions: meta.descriptions }),
    ...(d.description !== undefined && { description: d.description }),
    ...(d.noindex !== undefined && { noindex: d.noindex }),
    ...(d.headings !== undefined && { headings: d.headings }),
    ...(d.words !== undefined && f.content && { content: { ...f.content, words: d.words } }),
    ...(f.technical &&
      (meta ||
        d.canonical !== undefined ||
        d.canonicalPath !== undefined ||
        d.viewport !== undefined) && {
        technical: {
          ...f.technical,
          titleChars: meta?.titleChars ?? f.technical.titleChars,
          descriptionChars: meta?.descriptionChars ?? f.technical.descriptionChars,
          ...(d.canonical !== undefined && { canonical: d.canonical }),
          ...(d.canonicalPath !== undefined && { canonicalPath: d.canonicalPath }),
          ...(d.viewport !== undefined && { viewport: d.viewport }),
        },
      }),
  }
}

// Rules the desktop version raises and clears against the mobile version, without the
// device rules themselves. `check` is the page check of rules.ts.
export function deviceRules(
  f: Observations,
  d: DeviceFacts,
  check: (facts: Observations) => readonly { rule: Rule }[],
  meta?: Metadata,
) {
  const own = new Set<Rule>([
    'device_content_delta',
    'device_metadata_delta',
    'device_structured_missing',
    'device_links_missing',
    'mobile_alternate_invalid',
  ])
  const plain = { ...f }
  delete plain.device
  const before = new Set(check(plain).map((issue) => issue.rule))
  const after =
    d.status !== undefined && d.status !== 200
      ? new Set<Rule>(['http_error'])
      : new Set(check(desktopFacts(plain, d, meta)).map((issue) => issue.rule))
  const gained = [...after].filter((rule) => !before.has(rule) && !own.has(rule))
  const lost = [...before].filter((rule) => !after.has(rule) && !own.has(rule))
  return { gained, lost }
}

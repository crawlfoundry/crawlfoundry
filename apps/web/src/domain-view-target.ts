import { inTarget, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import {
  TargetReportDocument,
  type AnyLinkReportDocument,
  type DomainReportDocument,
} from '@crawlfoundry/contracts/market-reports'
import {
  linkPageRows,
  pageRows,
  rankedRows,
  type Block,
  type Docs,
  type Ranked,
  type Saved,
} from './domain-view-data.ts'

// The same modules seen through one folder or page. Free, nothing is fetched. A list fetched
// for the target stands in, unless the complete list of the domain is at least as new.
export function targetDocs(
  docs: Docs,
  domain: string,
  value: MarketTarget,
  fetched: readonly { id: string; body: unknown }[] = [],
): Docs {
  const { ranked } = docs
  const ids = new Map(docs.ids)
  const list = <T extends DomainReportDocument | AnyLinkReportDocument>(
    doc: T | undefined,
  ): [T | undefined, Saved | undefined] => {
    if (!doc) return [undefined, undefined]
    const { report } = doc
    const rows = (report.rows as { url: string }[]).filter((row) => inTarget(row.url, domain, value))
    const cut = { ...doc, report: { ...report, rows } } as T
    const id = docs.ids.get(doc)
    if (id) ids.set(cut, id)
    return [cut, { loaded: report.rows.length, partial: doc.partial, total: doc.total }]
  }
  // A place without its path may lie inside the folder, so nobody can rule it out.
  const hidden =
    value.scope !== 'host' &&
    !!ranked?.rows.some((row) =>
      row.organic?.some((hit) => hit.cut && inTarget(hit.url, domain, { scope: 'host', path: '' })),
    )
  const saved = (doc: { partial: boolean; date: string } | undefined, open = false) =>
    fetched.flatMap(({ id, body }) => {
      const own = TargetReportDocument.safeParse(body).data
      if (own?.domain !== domain || (doc && !doc.partial && !open && doc.date >= own.date)) return []
      const { partial, total, date } = own
      return [{ id, own, saved: { loaded: own.report.rows.length, partial, total, date } }]
    })
  const words = saved(ranked, hidden).flatMap(({ id, own, saved }) =>
    own.report.type === 'targetKeywords'
      ? [{ id, saved, list: { domain, date: own.date, rows: own.report.rows } }]
      : [],
  )[0]
  if (words) ids.set(words.list, words.id)
  const sheets = saved(docs.pages).flatMap(({ own, saved }) => {
    if (own.report.type !== 'targetPages') return []
    // Without its path a page has no name to list it under. The amount still counts it.
    const rows = own.report.rows.flatMap(({ cut, ...row }) => (cut ? [] : [row]))
    const report = { type: 'pages' as const, rows }
    return [{ saved, doc: { ...own, kind: 'domainReport' as const, report } }]
  })[0]
  const [cutPages, wholePages] = list(docs.pages)
  const pages = sheets?.doc ?? cutPages
  const savedPages = sheets?.saved ?? wholePages
  const [linkPages, savedLinks] = list(docs.linkPages)
  return {
    ...docs,
    pages,
    linkPages,
    ids,
    target: {
      value,
      keywords: words?.list,
      rankings:
        words?.saved ??
        (ranked && {
          loaded: ranked.rows.length,
          partial: ranked.partial || hidden,
          total: hidden && !ranked.partial ? undefined : ranked.total,
        }),
      pages: savedPages,
      links: savedLinks,
    },
  }
}
// Why a card of a folder or page stays empty although its list is saved. Fetching the
// domain list again would bring nothing, so no price stands beside it. A complete list
// proves that nothing is there, an excerpt does not.
export function emptyTarget(d: Docs, block: Block, ranked: Ranked[]) {
  const { target } = d
  const name =
    block === 'rankings' || (block === 'pages' && !d.pages)
      ? ('Keywords' as const)
      : block === 'pages'
        ? ('Pages' as const)
        : ('Links' as const)
  const saved =
    block === 'rankings' || block === 'pages' || block === 'links'
      ? { Keywords: target?.rankings, Pages: target?.pages, Links: target?.links }[name]
      : undefined
  if (!saved) return undefined
  const rows = { Keywords: ranked, Pages: pageRows(d), Links: linkPageRows(d) }[name]
  // Rows are there, only this value is missing in all of them.
  if (rows.length) return { label: 'dvNoData' as const, count: saved.loaded }
  // Every row of a list fetched for the part lies inside it. Only its address is missing.
  if (name === 'Pages' && saved.date && saved.loaded > 0)
    return { label: 'tgCutPages' as const, count: saved.loaded }
  return {
    label: saved.partial ? (`tgNone${name}` as const) : (`tgNo${name}` as const),
    count: saved.loaded,
  }
}

// The keywords of the view. A list fetched for the target holds only its own hits, also
// those whose path is not stored.
export const targetRanked = (d: Docs) =>
  d.target?.keywords ? rankedRows(d.target.keywords) : rankedRows(d.ranked, d.target?.value)

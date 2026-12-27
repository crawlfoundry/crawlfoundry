import { NoInput } from '@crawlfoundry/contracts/agent/audit-api'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  ComparisonOnly,
  ComparisonRead,
  ComparisonStarted,
  ComparisonView,
  comparisonSample as sample,
} from '@crawlfoundry/contracts/agent/site-comparison'
import { ComparedMeasure, type ComparedSite } from '@crawlfoundry/contracts/site-comparison'
import { addresses, Fault, siteComparison, startSiteComparison } from '../index.ts'
import { fromTrash, toTrash } from './items.ts'
import { capability, type Call } from './registry.ts'

// Pages of the website beside as many of its competitors, read by the own crawler. Nothing here buys.
const link = addresses.sitePaths.speed
// Which pages are worth reading comes from areas with rights of their own.
const readers = (call: Call<'site'>) => ({
  domains: call.as('domains', 'read'),
  rankings: call.as('rankings', 'read'),
  backlinks: call.as('backlinks', 'read'),
  search_console: call.as('search_console', 'read'),
})
// Who the competitors are belongs to their own area.
const rivals = (call: Call<'site'>) => call.as('competitors', 'read') !== undefined
const each = <T>(pick: (measure: ComparedMeasure) => T) =>
  Object.fromEntries(ComparedMeasure.options.map((measure) => [measure, pick(measure)])) as Record<
    ComparedMeasure,
    T
  >

export const comparedView = capability({
  id: 'audit.site_comparison',
  own: ['strategist', 'watcher', 'technical_maker'],
  right: 'read',
  title: { de: 'Seiten mit Wettbewerbern vergleichen', en: 'Compare pages with competitors' },
  text: {
    de: 'Bis zu zehn Seiten der Website neben gleich vielen jedes bestätigten Wettbewerbers, vom eigenen Crawler gelesen: Antwortzeit, Größe des HTML, eingebundene Dateien, Titel, Beschreibung, H1, strukturierte Daten, Bilder ohne Text, noindex. domain zeigt eine Website mit ihren Seiten und Befunden. Solange state running ist, fehlen noch Seiten. Ohne Vergleich startet ihn audit_start mit action competitor_pages.',
    en: 'Up to ten pages of the website beside as many of every confirmed competitor, read by the own crawler: response time, size of the HTML, files it names, title, description, H1, structured data, images without text, noindex. domain shows one website with its pages and findings. While state is running, pages are still missing. If there is no comparison, audit_start with action competitor_pages starts one.',
  },
  input: ComparisonRead,
  output: ComparisonView,
  rest: { method: 'GET', path: '/site-comparison' },
  untrusted: ['pages.url'],
  example: { comparisonId: sample.comparison },
  async run(call, { comparisonId, domain }) {
    const all = rivals(call)
    const { comparison, sites: known } = await siteComparison(
      ...([call.db, call.actor, call.site.id, comparisonId ?? null, readers(call)] as const),
    )
    // Who became a competitor later is not part of it.
    const seen = known.filter(({ own, total }) => total > 0 && (own || all))
    const wanted = domain?.toLowerCase().replace(/^www\./, '')
    const sites = wanted ? seen.filter(({ host }) => host.replace(/^www\./, '') === wanted) : seen
    if (wanted && comparison && !sites.length) throw new Fault('not_found')
    const one = wanted ? sites[0] : undefined
    const sum = (pick: (site: ComparedSite) => number) =>
      sites.reduce((total, site) => total + pick(site), 0)
    return {
      data: {
        ...{ comparisonId: comparison?.id ?? null, state: comparison?.state ?? null },
        startedAt: comparison && instant(comparison.startedAt),
        finishedAt: comparison?.finishedAt ? instant(comparison.finishedAt) : null,
        items: sites.map((site) => ({
          ...{ domain: site.host, own: site.own, total: site.total, done: site.done },
          ...{ read: site.read, reason: site.reason, pages: site.pages },
          values: each((measure) => site.measures[measure].value),
          ratings: each((measure) => site.measures[measure].rating),
        })),
        findings: one?.findings ?? [],
        pages: one?.list.map(({ facts, ...page }) => ({ ...page, ...facts })) ?? [],
      },
      asOf: comparison && (comparison.finishedAt ?? comparison.startedAt),
      source: 'crawl',
      coverage: { known: sum(({ done }) => done), total: sum(({ total }) => total) },
      missing: [
        ...(comparison ? [] : [{ fields: ['items'], reason: 'not_measured' as const }]),
        ...(all ? [] : [{ fields: ['items'], reason: 'no_right' as const }]),
        ...(one?.list.some(({ url }) => url === null)
          ? [{ fields: ['pages.url'], reason: 'no_right' as const }]
          : []),
      ],
      link,
    }
  },
})

export const comparisonStart = capability({
  id: 'audit.site_comparison.start',
  right: 'run',
  additive: true,
  title: { de: 'Seitenvergleich starten', en: 'Start a comparison of pages' },
  text: {
    de: 'Liest bis zu zehn Seiten der Website und jedes bestätigten Wettbewerbers, je Website eine Seite alle fünf Sekunden und nur, was robots.txt erlaubt. Kostenlos. Läuft schon einer, kommt dieser zurück. Braucht auch das Recht, Wettbewerber zu lesen.',
    en: 'Reads up to ten pages of the website and of every confirmed competitor, one page of a website every five seconds and only what robots.txt allows. Free. If one is running, that one comes back. Also needs the right to read competitors.',
  },
  input: NoInput,
  output: ComparisonStarted,
  rest: { method: 'POST', path: '/site-comparison', status: 202 },
  example: {},
  async run(call) {
    if (!rivals(call)) throw new Fault('forbidden')
    const { comparison, sites } = await startSiteComparison(
      ...([call.db, call.actor, call.site.id, readers(call)] as const),
    )
    return {
      data: {
        ...{ comparisonId: comparison?.id ?? null, state: comparison?.state ?? null },
        websites: sites.filter(({ total }) => total > 0).length,
      },
      asOf: comparison?.startedAt,
      source: 'crawl',
      link,
    }
  },
})
const remove = capability({
  id: 'audit.site_comparison.delete',
  right: 'delete',
  title: { de: 'Seitenvergleich löschen', en: 'Delete a comparison of pages' },
  text: {
    de: 'Legt einen Vergleich in den Papierkorb. Ein laufender endet damit. 30 Tage lang lässt er sich zurückholen.',
    en: 'Moves a comparison to the trash. A running one ends. It can be restored for 30 days.',
  },
  input: ComparisonOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/site-comparison/{comparisonId}' },
  untrusted: ['label'],
  example: { comparisonId: sample.spare },
  run: async (call, { comparisonId }) => ({
    data: await toTrash(call, 'audit.comparison', comparisonId),
    link,
  }),
})
const restore = capability({
  id: 'audit.site_comparison.restore',
  right: 'write',
  title: { de: 'Seitenvergleich zurückholen', en: 'Restore a comparison of pages' },
  text: {
    de: 'Holt einen Vergleich aus dem Papierkorb.',
    en: 'Brings a comparison back from the trash.',
  },
  input: ComparisonOnly,
  output: Restored,
  rest: { method: 'POST', path: '/site-comparison/{comparisonId}/restore' },
  untrusted: ['label'],
  example: { comparisonId: sample.deleted },
  run: async (call, { comparisonId }) => ({
    data: await fromTrash(call, 'audit.comparison', comparisonId),
    link,
  }),
})
export const comparisonTrash = [restore, remove]

import { z } from 'zod'
import { PublicSchedule, PublicStatus } from '@crawlfoundry/contracts/audit'
import { LocalClicksLoaded } from '@crawlfoundry/contracts/documents'
import { ChooseDataSource, DataSources } from '@crawlfoundry/contracts/data-suppliers'
import { measurementOf } from '../measurement-sync.ts'
import { dataSourceService } from '../data-suppliers.ts'
import { Fault } from '../access.ts'
import { capability, isConnection } from './registry.ts'

export const choose = capability({
  id: 'sites.choose_source',
  right: 'write',
  title: { de: 'Quelle auswählen', en: 'Choose a source' },
  text: {
    de: 'Wähle die erste Quelle der Website. Ohne Auswahl gilt wieder die Voreinstellung.',
    en: 'Choose the preferred source on this site. Use null to restore the default.',
  },
  input: ChooseDataSource,
  output: DataSources,
  rest: { method: 'PUT', path: '/data-sources' },
  example: { kind: 'keywordMetrics', supplier: null },
  async run({ db, actor, site }, input) {
    return { data: await dataSourceService(db).choose(actor, site.id, input) }
  },
})
export const clicks = capability({
  id: 'search_console.local_clicks',
  right: 'run',
  outward: true,
  title: { de: 'Lokale Klicks laden', en: 'Load local clicks' },
  text: {
    de: 'Lädt Klicks für lokale Suchbegriffe. Du brauchst auch Leserechte für die lokale Suche.',
    en: 'Refresh clicks for local search terms. Requires local read access too.',
  },
  input: z.strictObject({}),
  output: LocalClicksLoaded,
  rest: { method: 'POST', path: '/search/local-clicks' },
  example: {},
  async run({ db, actor, site, as }) {
    if (!as('local', 'read')) throw new Fault('forbidden')
    return { data: await measurementOf(db).sources.localClicks(actor, site.id) }
  },
})
export const status = capability({
  id: 'audit.public_status',
  right: 'read',
  title: { de: 'Öffentliche Prüfungen', en: 'Public audits' },
  text: {
    de: 'Zeigt die vorhandene Freigabe und den Prüfplan.',
    en: 'Read the existing approval and schedule for this site.',
  },
  input: z.strictObject({}),
  output: PublicStatus,
  untrusted: ['approval'],
  rest: { method: 'GET', path: '/audits/public/status' },
  example: {},
  async run({ db, actor, site }) {
    return { data: await measurementOf(db).sources.publicStatus(actor, site.id) }
  },
})
export const schedule = capability({
  id: 'audit.public_schedule',
  right: 'run',
  idempotent: true,
  outward: true,
  title: { de: 'Prüfungen planen', en: 'Schedule audits' },
  text: {
    de: 'Plane kostenlose Prüfungen innerhalb der persönlichen Freigabe der Website.',
    en: 'Schedule free audits within the existing personal approval.',
  },
  input: PublicSchedule,
  output: PublicStatus,
  untrusted: ['approval'],
  rest: { method: 'POST', path: '/audits/public/schedule' },
  example: {
    approvalId: 'b0000000-0000-4000-8000-000000000022',
    version: 1,
    origin: 'https://beispiel.de',
    pageLimit: 5,
    confirmed: true,
    requestId: 'b0000000-0000-4000-8000-000000000023',
    cadence: 'daily',
    firstAt: 1893456000000,
    runs: 2,
    zone: 'UTC',
  },
  async run({ db, actor, site }, input) {
    const sources = measurementOf(db).sources
    await sources.schedulePublic(actor, site.id, input)
    return {
      data: await sources.publicStatus(
        isConnection(actor) ? { ...actor, right: 'read' } : actor,
        site.id,
      ),
    }
  },
})

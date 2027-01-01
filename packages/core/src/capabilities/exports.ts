import { StudyId } from '@crawlfoundry/contracts/competitor-study'
import { studyDetailOf } from './competitor-study.ts'
import { z } from 'zod'
import {
  AgentArea,
  choosePeriod,
  GivenDay,
  type MissingReason,
} from '@crawlfoundry/contracts/agent/common'
import {
  CreateExport,
  ExportKinds,
  ExportKindsInput,
  FileReady,
} from '@crawlfoundry/contracts/agent/items'
import { Timezone } from '@crawlfoundry/contracts/automation'
import { Period, RankingFilter } from '@crawlfoundry/contracts/rankings'
import {
  addresses,
  automationSchedule,
  dataDays,
  exportService,
  exportSources,
  Fault,
  purchasedData,
  type ExportSource,
} from '../index.ts'
import { runExports } from '../run-exports.ts'
import { closest, fieldIssues } from './field-issues.ts'
import { wrong } from './execute.ts'
import { fileReady } from './items.ts'
import { periodOf, reach } from './paging.ts'
import { against, ids } from './ranking-query.ts'
import { area, bases, capability, isConnection, tool, type Call, type Reach } from './registry.ts'
import { jsonSchema } from './schemas.ts'

// Files of every list an area offers (packages/core/src/export-sources.ts). Reading in the area
// is enough. Whether bought rows may leave the app is decided where they are read.
const prefixes: Record<string, AgentArea> = { behavior: 'visitors' }
export function areaOfSource(kind: string): AgentArea {
  const prefix = kind.slice(0, kind.indexOf('.'))
  return prefixes[prefix] ?? AgentArea.parse(prefix)
}
const source = (call: Pick<Call<Reach>, 'db'>, kind: string) => {
  const sources = exportSources(call.db)
  const found = sources.find((entry) => entry.kind === kind)
  if (!found) {
    const kinds = sources.map((entry) => entry.kind)
    throw wrong('kind', 'invalid_value', closest(kind, kinds))
  }
  return found
}
// Where a file opens: with the same key, or for the person behind it in their browser.
export const filePaths = {
  site: bases.site + '/exports/{id}',
  organization: bases.organization + '/exports/{id}',
}
const fill = (path: string, values: Record<string, string>) =>
  path.replaceAll(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
const organizationOf = ({ connection }: Pick<Call<Reach>, 'connection'>) => connection.organizationId

type Input = z.output<typeof CreateExport>
type Given = Record<string, unknown>
// Lists of the app name their text search differently. Programs know it as search.
const searches = ['q', 'text', 'phrase']
const searchOf = ({ filter }: ExportSource) => {
  const names = filter instanceof z.ZodObject ? Object.keys(filter.shape) : []
  return names.includes('search') ? undefined : searches.find((name) => names.includes(name))
}
function named(found: ExportSource, filter: Record<string, unknown> = {}) {
  const own = searchOf(found)
  if (!own) return filter
  const { search, ...rest } = filter
  if (own in rest) throw wrong('filter.' + own, 'unrecognized_keys', ['search'])
  return { ...rest, ...(search !== undefined && { [own]: search }) }
}
type FilterSchema = { properties?: Record<string, object>; required?: string[] }
function filterOf(found: ExportSource) {
  const { required = [], ...schema } = jsonSchema(found.filter, 'input') as FilterSchema
  // Without a period a list covers the usual one.
  const needs = required.filter((name) => name !== 'period')
  const own = searchOf(found)
  const { [own ?? '']: search, ...properties } = schema.properties ?? {}
  // What rankings are compared with depends on the period, see asRanked.
  if (properties.baseline) properties.baseline = { ...properties.baseline, default: undefined }
  const all = own ? { ...properties, search } : properties
  return {
    periodic: required.includes('period'),
    needs,
    schema: { ...schema, properties: all, required: needs },
  }
}
// A period that was left out ends in the days its list counts in: AI answers in those of the
// organization, activity in the zone the caller names, everything else in UTC.
function lastDay(
  { db, site, as, today }: Call<Reach>,
  { kind }: ExportSource,
  zone: unknown,
  answers = dataDays.lastAnswered,
) {
  const reader = areaOfSource(kind) === 'ai_visibility' && as('ai_visibility', 'read')
  if (reader && site) return answers(db, reader, site.id)
  const named = Timezone.safeParse(zone)
  return named.success ? automationSchedule.dayIn(named.data, Date.now()) : today
}
// Exact days follow the rules of the views.
const Exact = z.strictObject({ from: GivenDay, to: GivenDay })
async function dated(call: Call<Reach>, found: ExportSource, given: Given): Promise<Given> {
  const exact = Exact.safeParse(given.period).data
  if (!exact) return given
  const today = await lastDay(call, found, given.zone, dataDays.answerDay)
  const limit = areaOfSource(found.kind) === 'rankings' ? reach.ranks : reach.open
  const chosen = choosePeriod(exact, '1m', today, limit)
  if ('period' in chosen) return { ...given, period: chosen.period }
  const { path, ...why } = chosen.wrong
  throw new Fault('invalid_request', { fields: [{ path: 'filter.period.' + path, ...why }] })
}
// Rankings cover what their tools show: the month up to the last measured day (the course of a
// keyword three), only the watched keywords, and the comparison that suits the length.
const plain = z.record(z.string(), z.unknown())
async function asRanked(
  { db, site, as, today }: Call<Reach>,
  found: ExportSource,
  given: Given,
  missing?: (reason: MissingReason) => void,
) {
  const reader = as('rankings', 'read')
  const through = reader && site && (await dataDays.lastMeasured(db, reader, site.id, 'positions'))
  if (through === null) missing?.('not_measured')
  const usual = found.kind === 'rankings.history' ? '3m' : '1m'
  const period = given.period ?? periodOf({ through: through || today }, {}, usual).period
  if (found.kind === 'rankings.keywords') {
    const nested = plain.safeParse(given.filter === undefined ? {} : given.filter).data
    for (const key of Object.keys(RankingFilter.shape)) {
      if (!Object.hasOwn(given, key)) continue
      if (!nested || Object.hasOwn(nested, key))
        throw wrong('filter.' + key, 'unrecognized_keys', ['filter.filter.' + key])
      nested[key] = given[key]
      given = { ...given, filter: nested }
      delete given[key]
    }
  }
  const filter = plain.safeParse(given.filter ?? {}).data
  const known = Period.safeParse(period).data
  const compared = found.filter instanceof z.ZodObject && 'baseline' in found.filter.shape
  return {
    ...{ ...given, period },
    ...(filter && { filter: 'ids' in filter ? filter : ids(filter) }),
    ...(compared && known && !given.baseline && { baseline: against(known, undefined) }),
  }
}
// What the list is asked for, checked here so that a wrong field is named as the caller wrote it.
async function chosen(
  call: Call<Reach>,
  found: ExportSource,
  input: Input,
  missing?: (reason: MissingReason) => void,
) {
  const given = await dated(call, found, named(found, input.filter))
  const filter =
    areaOfSource(found.kind) === 'rankings'
      ? await asRanked(call, found, given, missing)
      : filterOf(found).periodic && given.period === undefined
        ? {
            ...given,
            period: periodOf({ through: await lastDay(call, found, given.zone) }, {}, '3m').period,
          }
        : given
  const { success, error } = found.filter.safeParse(filter)
  if (success) return filter
  const own = searchOf(found)
  const asWritten = (name: string) => (name === own ? 'search' : name)
  throw new Fault('invalid_request', {
    fields: fieldIssues(found.filter, error, filter).map(({ path, allowed, ...issue }) => ({
      ...{ ...issue, path: path ? 'filter.' + asWritten(path) : 'filter' },
      ...(allowed && { allowed: allowed.map(asWritten) }),
    })),
  })
}
// A list across all websites starts with the one that was asked about.
function narrowed({ filter: schema }: ExportSource, filter: Record<string, unknown>, site?: string) {
  if (!site || !(schema instanceof z.ZodObject)) return filter
  const { sites, site: single } = schema.shape as Record<string, unknown>
  if (sites && filter.sites === undefined) return { ...filter, sites: [site] }
  if (single && filter.site === undefined) return { ...filter, site }
  return filter
}
async function team(call: Call<Reach>, found: ExportSource, input: Input, site?: string) {
  if (!isConnection(call.actor)) throw new Fault('forbidden')
  const { kind, format, language } = input
  const filter = await chosen(call, found, input)
  const org = organizationOf(call)
  const actor = call.within(areaOfSource(kind))
  // Keep the automation grant check. Runs span all areas the connection may read.
  const runs = kind === 'automation.runs'
  const sources = runs ? runExports(call.db, (area) => !!call.as(area, 'buy')) : [found]
  const file = await exportService(call.db, sources).organization.create(
    runs ? call.reader : actor,
    org,
    {
      kind,
      filter: narrowed(found, filter, site),
      ...(format && { format }),
      ...(language && { locale: language }),
    },
  )
  const path = fill(filePaths.organization, { organizationId: org, id: file.id })
  const url = new URL(addresses.appUrl(call.origin, path))
  // A connection for several customers opens the file with the grant that wrote it.
  if (call.actor.targetSite) url.searchParams.set('site', call.actor.targetSite)
  return { data: fileReady(file, url.href) }
}

// A filter can hide every row of a measured list.
async function unmeasured({ db, site, within }: Call, kind: string) {
  if (kind === 'local.history')
    return !(await dataDays.lastMeasured(db, within('local'), site.id, 'local'))
  if (kind === 'local.reviews' || kind === 'local.profiles') {
    const { rows, withheld } = await purchasedData.purchasedBusinesses(db, within('local'), site.id)
    const source = kind === 'local.reviews' ? 'business_reviews' : 'business_profiles'
    return !withheld && !rows.some((row) => row.kind === source)
  }
  if (kind === 'competitors.history')
    return !(await dataDays.lastSaved(db, within('competitors'), site.id, null))
  if (['competitors.topics', 'competitors.keywords', 'competitors.duel'].includes(kind))
    return !(await dataDays.lastMeasured(db, within('competitors'), site.id, 'positions'))
  return false
}

const file = capability({
  id: 'exports.create',
  right: 'read',
  title: { de: 'Liste als Datei', en: 'List as a file' },
  text: {
    de: 'Schreibt eine Liste als CSV, Excel oder JSON oder den Audit-Bericht als Markdown und nennt die Adresse der Datei. Sie öffnet sich 24 Stunden für die Person hinter der Verbindung im Browser und bei der REST-API mit demselben Schlüssel.',
    en: 'Writes a list as CSV, Excel or JSON or the audit report as Markdown and returns its URL. It opens for 24 hours in the browser of the person behind this connection, over the REST API also with the same key, and for nobody else.',
  },
  input: CreateExport,
  output: FileReady,
  rest: { method: 'POST', path: '/exports' },
  example: { kind: 'automation.runs', format: 'csv' },
  async run(call, input) {
    const { db, site, origin, within } = call
    const { kind, format, language } = input
    const found = source(call, kind)
    if (found.level === 'organization') return team(call, found, input, site.id)
    let reason: MissingReason | undefined
    const missing = (why: MissingReason) => {
      reason = why
    }
    const filter = await chosen(call, found, input, missing)
    if (kind === 'competitors.study')
      await studyDetailOf({ ...call, actor: within('competitors') }, StudyId.parse(filter))
    const service = exportService(db, exportSources(db), missing)
    const file = await service.create(within(areaOfSource(kind)), site.id, {
      kind,
      filter,
      ...(format && { format }),
      ...(language && { locale: language }),
    })
    const path = fill(filePaths.site, { siteId: site.id, id: file.id })
    const answer = { data: fileReady(file, addresses.appUrl(origin, path)) }
    if (file.rows) return answer
    if (!reason && (await unmeasured(call, kind))) reason = 'not_measured'
    if (!reason) return answer
    const next = kind.startsWith('audit.')
      ? 'Run an audit with audit_start.'
      : 'Check the source and its measurements before exporting again.'
    return {
      ...answer,
      missing: [{ fields: ['rows'], reason, ...(reason === 'not_measured' && { next }) }],
    }
  },
})
const kinds = capability({
  id: 'exports.kinds',
  right: 'read',
  title: { de: 'Listen für Dateien', en: 'Lists for files' },
  text: {
    de: 'Welche Listen diese Verbindung als Datei holen kann und was sie brauchen. Mit kind dazu alle Felder für filter.',
    en: 'names every list this connection can take out and what it needs. With kind also all fields of its filter.',
  },
  input: ExportKindsInput,
  output: ExportKinds,
  rest: { method: 'GET', path: '/exports/kinds' },
  example: { kind: 'automation.runs' },
  run(call, { kind }) {
    const items = (kind ? [source(call, kind)] : exportSources(call.db))
      .filter((entry) => call.as(areaOfSource(entry.kind), 'read'))
      .map((entry) => ({
        kind: entry.kind,
        of: entry.level,
        needs: filterOf(entry).needs,
        ...(kind && { filter: filterOf(entry).schema }),
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind))
    return Promise.resolve({ data: { items } })
  },
})
const teamFile = capability({
  id: 'exports.organization.create',
  right: 'read',
  reach: 'organization',
  title: { de: 'Liste aller Websites als Datei', en: 'List of all websites as a file' },
  text: {
    de: 'Schreibt eine Liste über alle Websites dieser Verbindung, etwa automation.runs oder team.spending.',
    en: 'Writes a list across all websites of this connection, such as automation.runs or team.spending.',
  },
  input: CreateExport,
  output: FileReady,
  rest: { method: 'POST', path: '/exports' },
  example: { kind: 'automation.runs' },
  async run(call, input) {
    const found = source(call, input.kind)
    if (found.level !== 'organization') throw wrong('kind', 'needs_site')
    return team(call, found, input)
  },
})

export const exports = area(
  'exports',
  { de: 'Dateien', en: 'Files' },
  {
    tools: [
      tool(
        {
          name: 'exports_create',
          title: file.title,
          text: {
            de: 'Schreibt eine ganze Liste als Datei, zum Beispiel Keywords, Rankings, Befunde oder Läufe. Für den Audit-Bericht wähle audit.findings und markdown. Für den Content-Vergleich wähle content.comparison mit filter.id und csv oder json. Bei rankings.keywords nutze filter.tracked oder filter.filter.tracked.',
            en: 'Writes a whole list as a file, such as keywords.list, rankings.keywords, audit.findings or automation.runs. For the audit report use audit.findings and markdown. Free. Use it when the user wants a file or a list is too long to read here, not to look at a few rows. Give url to the user, who opens it in the browser, signed in to the app. These tools cannot open it. For a content comparison use content.comparison with filter.id and csv or json. For rankings.keywords use filter.tracked or filter.filter.tracked.',
          },
        },
        { view: { file, kinds } },
      ),
    ],
    rest: [teamFile],
  },
)

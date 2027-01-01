import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { resolveBusinessReference } from '../local-businesses.ts'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  AddBusiness,
  Business,
  BusinessDetail,
  Businesses,
  BusinessesInput,
  BusinessOnly,
  BusinessSearches,
  BusinessSearchResult,
  ChangeBusiness,
  ImportLocal,
  LoadPlaces,
  LocalFile,
  LocalOne,
  MeasurementOnly,
  Places,
  PlacesInput,
  sample,
  SearchOnly,
} from '@crawlfoundry/contracts/agent/local'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { NoInput } from '@crawlfoundry/contracts/agent/rankings'
import {
  MapsReferenceInput,
  MapsResolution,
  AreaLocationQuery,
  AreaLocations,
  AreaMeasurement,
  DocumentId,
  listingKey,
  type BusinessSearch,
  type LocalBusiness,
} from '@crawlfoundry/contracts/documents'
import type {
  PlaceFailure,
  PlaceList,
  PlacePage,
  PlaceService,
} from '@crawlfoundry/contracts/market-places'
import {
  Fault,
  listLocalMeasurements,
  openLocalTask,
  storeDocument,
  withheldLocalMeasurements,
} from '../index.ts'
import {
  editBusiness,
  readBusinesses,
  saveBusinessReference,
  searchAreaLocations,
} from '../local-businesses.ts'
import { findPlaces, requestPlaces } from '../market-places.ts'
import type { Scope } from '@crawlfoundry/database'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { addGrid, allGrids, changeGrid, removeGrid, restoreGrid } from './local-grids.ts'
import { taskHands } from './link-tasks.ts'
import { linkOf, noBusiness, numbers, oneOf } from './local-query.ts'
import { profiles } from './local-profiles.ts'
import { homeOf, spanOf } from './measuring.ts'
import { reach, slice } from './paging.ts'
import { capability, connecting, tool, type Call } from './registry.ts'

const link = linkOf('maps')

// ------------------------------------------------------------ businesses

const businessOf = ({ updatedAt, ...business }: LocalBusiness) => ({
  ...business,
  updatedAt: instant(updatedAt),
})
const stored = ({ db, actor, site }: Call) => readBusinesses(db, actor, site.id)
const businesses = capability({
  id: 'local.businesses',
  right: 'read',
  paged: true,
  title: { de: 'Gespeicherte Unternehmen', en: 'Saved businesses' },
  text: {
    de: 'Eigene und gemerkte Einträge auf Google Maps mit Adresse und Kennungen.',
    en: 'Own and saved Google Maps listings with address and identifiers.',
  },
  input: BusinessesInput,
  output: Businesses,
  rest: { method: 'GET', path: '/local/businesses' },
  untrusted: ['items.name', 'items.address'],
  example: { search: 'gärtnerei' },
  async run(call, { search, tracked }) {
    const words = search?.toLocaleLowerCase('de')
    const rows = (await stored(call)).items.filter(
      (item) =>
        (tracked === undefined || item.tracked === tracked) &&
        (!words || `${item.name} ${item.address ?? ''}`.toLocaleLowerCase('de').includes(words)),
    )
    const { items, ...rest } = slice(call.page, rows)
    const missing = rows.length ? [] : await noBusiness(call, 'items')
    return { ...rest, data: { items: items.map(businessOf) }, source: 'entered', missing, link }
  },
})
const business = capability({
  id: 'local.business',
  right: 'read',
  title: { de: 'Ein Unternehmen', en: 'One business' },
  text: {
    de: 'Ein gespeichertes Unternehmen mit seinen Rastern und der letzten Messung.',
    en: 'One saved business with its grids and the last measurement.',
  },
  input: BusinessOnly,
  output: BusinessDetail,
  rest: { method: 'GET', path: '/local/businesses/{businessId}' },
  untrusted: ['name', 'address', 'lastMeasurement.phrase'],
  example: { businessId: sample.business },
  async run(call, { businessId }) {
    const found = (await stored(call)).items.find(({ id }) => id === businessId)
    if (!found) throw new Fault('not_found')
    const { items } = await listLocalMeasurements(call.db, call.actor, call.site.id, {
      ...{ from: '2000-01-01', to: call.today, business: businessId, limit: 1 },
    })
    const [last] = items
    const grids = (await allGrids(call)).filter(({ config }) => config.business?.id === businessId)
    return {
      data: {
        ...businessOf(found),
        grids: grids.map(({ id, state, config: { grid, radiusM } }) => ({ id, state, grid, radiusM })),
        lastMeasurement: last
          ? {
              ...{ id: last.id, phrase: last.phrase, measuredAt: instant(last.observedAt) },
              figures: numbers(last.figures),
            }
          : null,
      },
      asOf: last?.observedAt ?? null,
      source: 'mixed',
      missing: last ? [] : [{ fields: ['lastMeasurement'], reason: 'not_measured' }],
      link,
    }
  },
})
const addBusiness = capability({
  id: 'local.business_add',
  right: 'write',
  idempotent: true,
  title: { de: 'Unternehmen speichern', en: 'Save a business' },
  text: {
    de: 'Merkt sich einen Eintrag auf Google Maps über einen Link, eine CID oder eine Place ID. Kurzlinks werden bei Google aufgelöst. Ein schon gespeicherter Eintrag wird aktualisiert.',
    en: 'Saves a Google Maps listing from a link, CID or Place ID. Short links are resolved through Google. A listing already saved is updated.',
  },
  input: AddBusiness,
  output: Business,
  rest: { method: 'POST', path: '/local/businesses' },
  untrusted: ['name', 'address'],
  example: { reference: '12368344280360434539', name: 'Gärtnerei Nord' },
  run: async ({ db, actor, site }, asked) => ({
    data: businessOf(await saveBusinessReference(db, actor, site.id, asked)),
    link,
  }),
})
const changeBusiness = capability({
  id: 'local.business_change',
  right: 'write',
  title: { de: 'Unternehmen ändern', en: 'Change a business' },
  text: {
    de: 'Ändert Namen oder Adresse eines gespeicherten Unternehmens.',
    en: 'Changes the name or the address of a saved business.',
  },
  input: ChangeBusiness,
  output: Business,
  rest: { method: 'PATCH', path: '/local/businesses/{businessId}' },
  untrusted: ['name', 'address'],
  example: { businessId: sample.editedBusiness, version: 1, name: 'Gärtnerei Süd' },
  async run({ db, actor, site }, { businessId: id, ...asked }) {
    if (asked.name === undefined && asked.address === undefined) throw wrong('name', 'required')
    return { data: businessOf(await editBusiness(db, actor, site.id, { id, ...asked })), link }
  },
})
const removeBusiness = capability({
  id: 'local.business_delete',
  right: 'delete',
  title: { de: 'Unternehmen löschen', en: 'Delete a business' },
  text: {
    de: 'Legt ein Unternehmen, das kein Zeitplan misst, für 30 Tage in den Papierkorb. Seine Messungen bleiben.',
    en: 'Puts a business that no schedule measures into the trash for 30 days. Its measurements stay.',
  },
  input: BusinessOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/local/businesses/{businessId}' },
  untrusted: ['label'],
  example: { businessId: sample.spareBusiness },
  run: async (call, { businessId }) => ({ data: await toTrash(call, 'local.business', businessId) }),
})
const restoreBusiness = capability({
  id: 'local.business_restore',
  right: 'write',
  title: { de: 'Unternehmen zurückholen', en: 'Restore a business' },
  text: {
    de: 'Holt ein Unternehmen aus dem Papierkorb zurück.',
    en: 'Brings a business back from the trash.',
  },
  input: BusinessOnly,
  output: Restored,
  rest: { method: 'POST', path: '/local/businesses/{businessId}/restore' },
  untrusted: ['label'],
  example: { businessId: sample.deletedBusiness },
  run: async (call, { businessId }) => ({ data: await fromTrash(call, 'local.business', businessId) }),
})

const searchOf = ({ run, phrase, place, market, language, createdAt }: BusinessSearch) => ({
  ...{ id: run.scheduleId, phrase, location: place, market, language },
  ...{ state: run.state, searchedAt: instant(createdAt) },
})
const searches = capability({
  id: 'local.searches',
  right: 'read',
  title: { de: 'Letzte Suchen nach Unternehmen', en: 'Recent searches for businesses' },
  text: {
    de: 'Die letzten fünf Suchen auf Google Maps mit der Zahl ihrer Treffer.',
    en: 'The last five searches on Google Maps with the number of businesses found.',
  },
  input: NoInput,
  output: BusinessSearches,
  rest: { method: 'GET', path: '/local/business-searches' },
  untrusted: ['items.phrase', 'items.location'],
  example: {},
  async run(call) {
    const found = (await stored(call)).searches
    return {
      data: { items: found.map((item) => ({ ...searchOf(item), found: item.places.length })) },
      source: 'purchased',
      link,
    }
  },
})
const search = capability({
  id: 'local.search',
  right: 'read',
  title: { de: 'Ergebnis einer Suche nach Unternehmen', en: 'Result of a search for businesses' },
  text: {
    de: 'Bis zu 20 Einträge, die Google Maps zu einem Begriff in einem Ort zeigt. cid oder placeId eines Treffers speichert local_save mit action business_add.',
    en: 'Up to 20 listings Google Maps shows for a phrase in a town. Save one by passing its cid or placeId to local_save, action business_add.',
  },
  input: SearchOnly,
  output: BusinessSearchResult,
  rest: { method: 'GET', path: '/local/business-searches/{searchId}' },
  untrusted: [
    'phrase',
    'results.name',
    'results.address',
    'results.domain',
    'results.category',
    'location',
  ],
  example: { searchId: sample.search },
  async run(call, { searchId }) {
    const { items, searches: recent } = await stored(call)
    const found = recent.find(({ run }) => run.scheduleId === searchId)
    if (!found) throw new Fault('not_found')
    const { db, actor, site } = call
    if (!found.places.length && (await withheldLocalMeasurements(db, actor, site.id, searchId)))
      throw new Fault('not_shared')
    const saved = new Set(items.flatMap(({ cid, placeId }) => [cid, placeId]).filter(Boolean))
    return {
      data: {
        ...searchOf(found),
        results: found.places.map((place, i) => ({
          ...{ ...place, position: i + 1 },
          saved: listingKey(place) !== null && (saved.has(place.cid) || saved.has(place.placeId)),
        })),
      },
      asOf: found.run.at,
      source: 'purchased',
      link,
    }
  },
})

// ------------------------------------------------------------ places

const failures: Record<PlaceFailure, string> = {
  unavailable: 'the service that loads them did not answer.',
  incomplete: 'the list that arrived was not complete.',
  account: 'the account for this data was refused.',
}
// Why there are no towns yet, and who does what about it.
const waiting = {
  requested:
    'The towns of this country are being loaded. Ask again in a minute. Without a list after seven minutes it has failed.',
  failed: ({ reason, retryAt }: PlaceList) =>
    `Loading the towns failed, ${failures[reason ?? 'unavailable']} ${retryAt ? `The next attempt is possible from ${instant(retryAt)}.` : 'It can be tried again now.'} If it fails again, the operator of this installation has to look at it.`,
  permission:
    'Nobody loaded the towns of this country yet. A person can start it, free of charge, by choosing a town in Rankings of the app. A connection with the right to run local measurements does it by itself.',
}
const placesOf = (page: PlacePage, service: PlaceService) => {
  const { market, lists, blocked, places: found } = page
  const state = lists[service].usable ? ('ready' as const) : lists[service].state
  return {
    data: {
      ...{ market, blocked, state },
      places: found.map(({ code, name, town, labelDe, region, kind }) => ({
        ...{ code, location: name, name: labelDe ?? town, region, kind },
      })),
    },
    ...(state !== 'ready' && {
      missing: [
        {
          ...{ fields: ['places'], reason: 'not_connected' as const },
          next:
            state === 'requested'
              ? waiting.requested
              : blocked === 'permission'
                ? waiting.permission
                : blocked
                  ? connecting.operator
                  : waiting.failed(lists[service]),
        },
      ],
    }),
  }
}
// An installation with a price list has an account that may read the towns.
const account =
  ({ db }: Call) =>
  (s: Scope) =>
    db.keywordRates?.(s) !== undefined
export const landOf = async (call: Call, market: string | undefined) => {
  const chosen = market ?? (await homeOf(call)).market
  if (!chosen) throw wrong('market', 'required')
  return programInput(LoadPlaces.required(), { market: chosen }).market
}
const locations = capability({
  id: 'local.locations',
  right: 'read',
  title: { de: 'Mittelpunkt suchen', en: 'Find a center' },
  text: {
    de: 'Suche kostenlos nach Ort, Postleitzahl oder Koordinaten. Zeige Vorschläge als Frage und lass dir den Mittelpunkt bestätigen.',
    en: 'Search for a town, postal code or coordinates for free. Ask about suggestions and have the user confirm the center.',
  },
  input: AreaLocationQuery,
  output: AreaLocations,
  rest: { method: 'GET', path: '/local/locations' },
  untrusted: [
    'items.name',
    'items.address',
    'items.region',
    'items.district',
    'items.country',
    'items.postalCode',
  ],
  example: { q: '40822 Mettmann' },
  async run({ db, actor, site }, { q }) {
    const data = await searchAreaLocations(db, actor, site.id, q)
    return { data, source: 'mixed', link }
  },
})
const places = capability({
  id: 'local.places',
  right: 'read',
  outward: true,
  title: { de: 'Ort finden', en: 'Find a town' },
  text: {
    de: 'Findet den genauen Namen eines Orts, wie ihn Rankings, Google Maps und lokale Suchvolumen brauchen. Fehlt die Ortsliste des Landes, lädt eine Verbindung mit dem Recht run sie kostenlos.',
    en: 'Finds the exact name of a town as rankings, Google Maps and local search volume need it. Names repeat, so pass location or code on unchanged. When the towns of a country are missing (state none), a connection with the right to run loads them free of charge: state is requested, ask again in a minute.',
  },
  input: PlacesInput,
  output: Places,
  rest: { method: 'GET', path: '/local/places' },
  untrusted: ['places'],
  example: { search: 'München', market: 'DE' },
  async run(call, { search, market: asked, for: service = 'results' }) {
    const { db, actor, site } = call
    const market = await landOf(call, asked)
    const found = await findPlaces(
      ...([db, actor, site.id, { market, for: service, q: search }, account(call)] as const),
    )
    const { usable, state } = found.lists[service]
    const runner = call.as('local', 'run')
    if (runner && !usable && state !== 'requested' && found.blocked !== 'connect') {
      const page = await requestPlaces(db, runner, site.id, { market }, account(call))
      return placesOf(page, service)
    }
    // Looking up only reads. What the connection may do besides says its right to run.
    const blocked = runner && found.blocked === 'permission' ? null : found.blocked
    return placesOf({ ...found, blocked }, service)
  },
})
const resolveListing = capability({
  id: 'local.resolve',
  right: 'read',
  outward: true,
  title: { de: 'Karteneintrag erkennen', en: 'Identify a Maps listing' },
  text: {
    de: 'Lies einen Karteneintrag aus einem Link oder einer Kennung, ohne ihn zu speichern.',
    en: 'Resolve a Google Maps URL, CID or Place ID without saving it. Short links contact Google.',
  },
  input: MapsReferenceInput,
  output: z.strictObject({ result: MapsResolution }),
  rest: { method: 'POST', path: '/local/businesses/resolve' },
  untrusted: ['result'],
  example: { reference: '12368344280360434539' },
  async run({ db, actor, site }, { reference }) {
    return { data: { result: await resolveBusinessReference(db, actor, site.id, reference) } }
  },
})
const loadPlaces = capability({
  id: 'local.places_load',
  right: 'run',
  idempotent: true,
  additive: true,
  title: { de: 'Ortsliste laden', en: 'Load the towns of a country' },
  text: {
    de: 'Lädt die Orte eines Landes kostenlos neu. Dauert etwa eine Minute.',
    en: 'Loads the towns of a country again, free of charge. It takes about a minute.',
  },
  input: LoadPlaces,
  output: Places,
  rest: { method: 'POST', path: '/local/places/refresh', status: 202 },
  untrusted: ['places'],
  example: { market: 'AT' },
  async run(call, { market: asked }) {
    const { db, actor, site } = call
    const market = await landOf(call, asked)
    const page = await requestPlaces(db, actor, site.id, { market }, account(call))
    return placesOf(page, 'results')
  },
})

// ------------------------------------------------------------ own measurements and files

const task = capability({
  id: 'local.task',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Aufgabe für fehlende Punkte', en: 'Task for missing points' },
  text: {
    de: 'Legt für Ort und Suchbegriff einmalig eine Aufgabe an. Du brauchst Schreibrechte im Action Center.',
    en: 'Open one task for the keyword and place. Requires write access to the Action Center.',
  },
  input: MeasurementOnly,
  output: TaskCreated,
  rest: { method: 'POST', path: '/local/measurements/{measurementId}/task' },
  example: { measurementId: sample.measurement },
  run: async (call, input) => ({
    data: await openLocalTask(call.db, taskHands(call), call.site.id, input),
  }),
})

const imported = capability({
  id: 'local.import',
  right: 'write',
  additive: true,
  title: { de: 'Fremde Messung übernehmen', en: 'Import a measurement' },
  text: {
    de: 'Speichert ein eigenes Raster aus einem anderen Werkzeug: je Punkt die Treffer der Google-Suche ab Position 1. Fragt nichts ab und kostet nichts. Dieselbe Messung wird kein zweites Mal gespeichert.',
    en: 'Stores a grid measured with another tool: for each point the web results from position 1 on, without gaps. It fetches nothing and costs nothing. The same measurement is never stored twice (conflict). Google Maps grids cannot be imported.',
  },
  input: ImportLocal,
  output: LocalOne,
  rest: { method: 'POST', path: '/local/measurements' },
  untrusted: ['phrase', 'subject.name', 'verdict', 'business.name', 'location'],
  example: {
    ...{ phrase: 'gärtnerei', location: 'Berlin Mitte', device: 'mobile', source: 'Eigene Messung' },
    ...{ measuredAt: '2026-10-04T08:00:00.000Z', depth: 10 },
    ...{ center: { lat: 52.52, lon: 13.405 }, radiusM: 1000 },
    points: [
      { lat: 52.52, lon: 13.405, urls: ['https://garten.example/', 'https://beet.example/'] },
      { lat: 52.523, lon: 13.405, urls: ['https://beet.example/'] },
    ],
  },
  async run(call, { market: asked, language: spoken, device, location, measuredAt, ...measured }) {
    const { db, actor, site } = call
    const home = await homeOf(call)
    const { competitors = [], ...rest } = measured
    const observedAt = Date.parse(measuredAt)
    if (observedAt > Date.now()) throw wrong('measuredAt', 'too_big')
    const body = programInput(AreaMeasurement, {
      ...{ ...rest, kind: 'areaMeasurement', domain: site.domain, rivals: competitors },
      ...{ observedAt, sourceVersion: '1' },
      market: {
        ...{ engine: 'google', device, location },
        ...{ market: asked ?? home.market, language: spoken ?? home.language },
      },
    })
    const id = DocumentId.parse(randomUUID())
    const draft = { id, title: location, version: null, body }
    await storeDocument(db, actor, site.id, { ...draft, maximumCents: 0 })
    return oneOf(call, { measurementId: id })
  },
})
const removeMeasurement = capability({
  id: 'local.measurement_delete',
  right: 'delete',
  title: { de: 'Messung löschen', en: 'Delete a measurement' },
  text: {
    de: 'Legt eine Messung für 30 Tage in den Papierkorb.',
    en: 'Puts a measurement into the trash for 30 days.',
  },
  input: MeasurementOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/local/measurements/{measurementId}' },
  untrusted: ['label'],
  example: { measurementId: sample.spareMeasurement },
  run: async (call, { measurementId }) => ({
    data: await toTrash(call, 'local.measurement', measurementId),
  }),
})
const restoreMeasurement = capability({
  id: 'local.measurement_restore',
  right: 'write',
  title: { de: 'Messung zurückholen', en: 'Restore a measurement' },
  text: {
    de: 'Holt eine Messung aus dem Papierkorb zurück.',
    en: 'Brings a measurement back from the trash.',
  },
  input: MeasurementOnly,
  output: Restored,
  rest: { method: 'POST', path: '/local/measurements/{measurementId}/restore' },
  untrusted: ['label'],
  example: { measurementId: sample.deletedMeasurement },
  run: async (call, { measurementId }) => ({
    data: await fromTrash(call, 'local.measurement', measurementId),
  }),
})
const exported = capability({
  id: 'local.export',
  right: 'read',
  title: { de: 'Lokale Rankings als Datei', en: 'Local rankings as a file' },
  text: {
    de: 'Schreibt Punkte, Treffer, Wettbewerber oder Vergleich einer Messung oder den Verlauf des Zeitraums in eine Datei.',
    en: 'Writes points, results, competitors or the comparison of a measurement, or the course of a period, into a file.',
  },
  input: LocalFile,
  output: FileReady,
  rest: { method: 'GET', path: '/local/export' },
  example: { dataset: 'history', period: '3m' },
  async run(call, { dataset, format, measurementId: id, baseId, subject, band, ...asked }) {
    const { businessId, surface, search, location, device, interval, ...days } = asked
    if (!id && dataset !== 'history') throw wrong('measurementId', 'required')
    const span = spanOf(call, { ...days, interval }, '3m', reach.open)
    const zone = band && { band }
    const whose = subject && { subject }
    const filter = {
      points: { ids: [id], ...zone, ...whose },
      results: { ids: [id], ...zone },
      competitors: { ids: [id], ...zone },
      comparison: { id, ...(baseId && { base: baseId }), ...zone, ...whose },
      history: {
        ...{ ...span.period, interval: span.interval },
        ...(id && { series: id }),
        ...{ ...(surface && { surface }), ...(search && { phrase: search }) },
        ...{ ...(location && { location }), ...(device && { device }) },
        ...(businessId && { business: businessId }),
      },
    }[dataset]
    return { data: await asFile(call, `local.${dataset}`, format, filter), link: linkOf(surface) }
  },
})

export const localWork = {
  tools: [
    tool(
      {
        name: 'local_businesses',
        title: businesses.title,
        text: {
          de: 'Nennt gespeicherte Unternehmen auf Google Maps (list) mit ihrer businessId für local_save, eines mit Rastern und letzter Messung (one) oder die Treffer früherer Suchen (searches, search). profiles vergleicht ihre Profile, profile zeigt eines mit Kategorien, Öffnungszeiten, Bewertung und Verlauf, steps nennt, was dort als Nächstes zu tun ist, reviews liest Rezensionen. locations sucht mit q einen Mittelpunkt. Lass ihn bestätigen. places findet Ortscodes. Kostet nichts, neue Profile und Rezensionen bepreist local_preview. Für gespeicherte Ortscodes zum Suchvolumen nimm research_ideas mit towns.',
          en: 'Names saved Google Maps businesses (list) with the businessId that local_save takes, one of them with its grids and last measurement (one), or what recent searches found (searches, search). profiles: their Google Maps profiles side by side. profile: one with categories, opening hours, rating, course and gaps. steps: what to do next for it, compared with others. reviews: what customers wrote and which reviews wait for an answer. locations finds a map center with q. Ask for confirmation. places finds town codes. Free of charge, local_preview prices new profiles and reviews. Rankings of a business are in local_get. For stored search volume location codes use research_ideas with towns.',
        },
      },
      {
        view: {
          list: businesses,
          one: business,
          searches,
          search,
          ...profiles.views,
          places,
          locations,
          resolve: resolveListing,
        },
      },
    ),
    tool(
      {
        name: 'local_save',
        title: { de: 'Unternehmen und Raster speichern', en: 'Save businesses and grids' },
        text: {
          de: 'Speichert, was lokale Rankings brauchen. Kauft und misst nichts. business_add: ein Unternehmen auf Google Maps über einen Maps-Link, CID oder Place ID, business_change ändert Namen und Adresse. grid_add: ein Entwurf mit gewähltem Mittelpunkt (center) und Keywords, grid_change ändert ein Raster. Mit businessId wird Google Maps gemessen, sonst die Google-Suche. Wer den Zeitplan eines laufenden Rasters ändert, hält ihn an, bis der neue Preis bestätigt ist (stoppedSchedule). import: eine frühere Messung aus einem anderen Werkzeug. task: Aufgabe für fehlende Punkte.',
          en: 'Saves what local rankings need. It buys and measures nothing. business_add: a Google Maps business from a Maps link, its CID or its Place ID, its id is the businessId of a grid. business_change: its name and address. grid_add: a new draft with an explicit center and keywords. grid_change: an existing grid, with the version you read. With businessId a grid measures Google Maps, without it the web results of the website. Changing a grid whose schedule runs stops that schedule until its new price is confirmed (stoppedSchedule true), so tell the user. checks is the number of requests one run needs. import: an earlier measurement from another tool. task: open a task for missing points.',
        },
      },
      {
        action: {
          ...{ business_add: addBusiness, business_change: changeBusiness },
          ...{ grid_add: addGrid, grid_change: changeGrid, import: imported, task },
        },
      },
    ),
  ],
  rest: [
    ...[loadPlaces, exported, removeGrid, restoreGrid, removeBusiness, restoreBusiness],
    ...[removeMeasurement, restoreMeasurement, ...profiles.rest],
  ],
}

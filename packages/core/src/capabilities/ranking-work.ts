import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  AddView,
  ChangeManyTracked,
  ChangeTracked,
  ChangeView,
  Imported,
  ImportReading,
  MeasurementsInput,
  NoInput,
  RankFile,
  RankRun,
  RankRunResult,
  RankRuns,
  ReadingOnly,
  RunOnly,
  sample,
  StopWatching,
  Tracked,
  TrackInput,
  ViewOnly,
  ViewRow,
  ViewRows,
} from '@crawlfoundry/contracts/agent/rankings'
import {
  BulkKeywords,
  importLimit,
  normalize,
  type KeywordId,
  Results,
  type BulkResult,
  type MutationResult,
} from '@crawlfoundry/contracts/keywords'
import type { SaveView } from '@crawlfoundry/contracts/rankings'
import type { Run } from '@crawlfoundry/contracts/runs'
import {
  addReading,
  changeWatching,
  Fault,
  importKeywords,
  modifyKeywords,
  runService,
} from '../index.ts'
import { rankingService } from '../rankings.ts'
import type { Database } from '@crawlfoundry/database'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { place, rankSpan } from './measuring.ts'
import { diagnosis } from './ranking-diagnosis.ts'
import { link, named, query, tableQuery, time } from './ranking-query.ts'
import { filterOf, sortOf, stateOf, viewRow } from './ranking-views.ts'
import { capability, tool, type Call } from './registry.ts'

// ------------------------------------------------------------ watching

type Refused = (typeof Tracked)['_output']['refused']
// Every change of a watched keyword goes through here, so each answer names the running
// schedules it feeds and what their next run costs.
async function watched(
  { db, actor, site }: Call,
  change: (db: Database) => Promise<{ ids: string[]; changed: number; refused?: Refused }>,
) {
  const { result, watching } = await changeWatching(db, actor, site.id, change)
  const { ids, changed, refused = [] } = result
  const note =
    watching.watched && !watching.schedules.length
      ? 'Nothing measures the watched keywords yet. schedules_preview shows what a schedule costs.'
      : null
  return { data: { ...watching, note, ids: ids.slice(0, importLimit), changed, refused }, link }
}
const done = ({ ids, changed }: MutationResult | BulkResult) => ({ ids, changed })

const track = capability({
  id: 'rankings.track',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Rankings beobachten', en: 'Watch rankings' },
  text: {
    de: 'Beobachtet bis zu 1.000 Keywords, neue oder schon gespeicherte, je Gerät und Ort. Misst selbst nichts. Ein laufender bezahlter Zeitplan misst sie beim nächsten Lauf mit, dafür braucht die Verbindung zusätzlich das Recht zu kaufen.',
    en: 'Watches up to 1,000 keywords, new or saved ones, per device and town. It measures nothing itself. A running paid schedule measures them at its next run, which also needs the right to buy.',
  },
  input: TrackInput,
  output: Tracked,
  rest: { method: 'POST', path: '/rankings/keywords' },
  untrusted: ['refused.phrase', 'schedules.name', 'refused.location'],
  example: {
    market: 'DE',
    language: 'de',
    devices: ['desktop', 'mobile'],
    phrases: ['wanderschuhe damen'],
    tags: ['shop'],
  },
  run: (call, { market, language, phrases, ...plan }) =>
    watched(call, async (db) => {
      const { list = null, tags, targetPage } = plan
      const devices = plan.devices ?? ['desktop' as const]
      const locations = plan.locations ?? [null]
      const unique = new Map<string, string>()
      for (const phrase of phrases) {
        const key = normalize(phrase)
        if (!unique.has(key)) unique.set(key, phrase)
      }
      const wanted = [...unique.values()]
      const ids: KeywordId[] = []
      const refused: Refused = []
      let changed = 0
      for (const device of new Set(devices))
        for (const location of new Set(locations))
          for (let at = 0; at < wanted.length; at += importLimit) {
            const part = wanted.slice(at, at + importLimit)
            const saved = await importKeywords(db, call.actor, call.site.id, {
              ...{ market, language, device, location, engine: 'google', source: 'manual' },
              ...{ list, tracked: true, maximumCents: 0, skipRefused: true },
              ...(tags && { tags: [...new Set(tags)] }),
              entries: part.map((phrase) => ({ phrase, topic: null })),
            })
            ids.push(...saved.ids)
            changed += saved.changed
            for (const { index, reason } of saved.refused ?? [])
              refused.push({ phrase: part[index] ?? '', device, location, reason })
          }
      if (targetPage && ids.length)
        await modifyKeywords(db, call.actor, call.site.id, {
          kind: 'bulk',
          input: { selection: { kind: 'ids', ids }, change: { type: 'targetPage', targetPage } },
        })
      return { ids, changed, refused }
    }),
})
const change = capability({
  id: 'rankings.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Ein beobachtetes Keyword ändern', en: 'Change a watched keyword' },
  text: {
    de: 'Setzt Zielseite, Thema, Priorität, Tag oder Liste, startet oder beendet die Beobachtung.',
    en: 'Sets the target page, topic, priority, a tag or a list, or starts and stops watching it.',
  },
  input: ChangeTracked,
  output: Tracked,
  rest: { method: 'PATCH', path: '/rankings/keywords/{keywordId}' },
  untrusted: ['schedules.name', 'refused.phrase', 'refused.location'],
  example: {
    keywordId: sample.edited,
    version: 0,
    change: { type: 'targetPage', targetPage: 'https://garten.example/wanderschuhe' },
  },
  async run(call, { keywordId, version, change: edit }) {
    const id = await named(call, keywordId)
    return watched(call, async (db) =>
      done(
        await modifyKeywords(db, call.actor, call.site.id, {
          targets: [{ id, version }],
          change: edit,
        }),
      ),
    )
  },
})
const changeMany = capability({
  id: 'rankings.bulk',
  right: 'write',
  idempotent: true,
  title: { de: 'Viele Keywords ändern', en: 'Change many keywords' },
  text: {
    de: 'Wendet eine Änderung auf bis zu 10.000 gespeicherte Keywords an, ausgewählt über Kennungen oder Filter. Startet oder beendet damit auch die Beobachtung.',
    en: 'Applies one change to up to 10,000 saved keywords, chosen by ID or filter. Starts or stops watching them too.',
  },
  input: ChangeManyTracked,
  output: Tracked,
  rest: { method: 'POST', path: '/rankings/keywords/bulk' },
  untrusted: ['schedules.name', 'refused.phrase', 'refused.location'],
  example: { keywordIds: [sample.edited], change: { type: 'track', enabled: true } },
  run(call, { keywordIds, filter, except, change: edit }) {
    if (!keywordIds === !filter) throw wrong(filter ? 'filter' : 'keywordIds', 'custom')
    // An empty filter would mean every keyword of the website.
    if (filter && !Object.keys(filter).length) throw wrong('filter', 'too_small')
    if (except && !filter) throw wrong('except', 'custom')
    const request = programInput(BulkKeywords, {
      change: edit,
      selection: keywordIds
        ? { kind: 'ids', ids: [...new Set(keywordIds)] }
        : { kind: 'filter', filter, ...(except && { except: [...new Set(except)] }) },
    })
    return watched(call, async (db) =>
      done(await modifyKeywords(db, call.actor, call.site.id, { kind: 'bulk', input: request })),
    )
  },
})
const stop = capability({
  id: 'rankings.stop',
  right: 'write',
  idempotent: true,
  title: { de: 'Beobachtung beenden', en: 'Stop watching' },
  text: {
    de: 'Beendet die Beobachtung eines Keywords. Das Keyword und sein Verlauf bleiben.',
    en: 'Stops watching one keyword. The keyword and its course stay.',
  },
  input: StopWatching,
  output: Tracked,
  rest: { method: 'DELETE', path: '/rankings/keywords/{keywordId}' },
  untrusted: ['schedules.name', 'refused.phrase', 'refused.location'],
  example: { keywordId: sample.edited },
  async run(call, { keywordId }) {
    const id = await named(call, keywordId)
    return watched(call, async (db) =>
      done(
        await modifyKeywords(db, call.actor, call.site.id, {
          kind: 'bulk',
          input: {
            selection: { kind: 'ids', ids: [id] },
            change: { type: 'track', enabled: false },
          },
        }),
      ),
    )
  },
})

// ------------------------------------------------------------ own measurements

const reading = capability({
  id: 'rankings.reading',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Ältere Messung übernehmen', en: 'Import an older measurement' },
  text: {
    de: 'Speichert eine eigene Ergebnisliste zu einem Keyword und einem Zeitpunkt, etwa aus einem anderen Werkzeug. Fragt nichts ab und kostet nichts.',
    en: 'Stores an own result list for a saved keyword and a moment, for example from another tool, so its course starts earlier. Pass every organic result up to depth in order. It fetches nothing and costs nothing. Another list for the same moment is refused.',
  },
  input: ImportReading,
  output: Imported,
  rest: { method: 'POST', path: '/rankings/readings' },
  untrusted: ['url'],
  example: {
    keywordId: sample.edited,
    measuredAt: '2026-10-05T08:00:00.000Z',
    depth: 1,
    entries: [
      {
        ...{ absolute: 1, organic: 1, title: 'Wanderschuhe' },
        url: 'https://garten.example/wanderschuhe',
      },
    ],
  },
  async run(call, { keywordId: reference, measuredAt, depth, entries, ended }) {
    const { db, actor, site } = call
    const value = { depth, results: entries, ...(ended && { ended }) }
    // A list with a hole proves nothing about the place of the website.
    if (!Results.safeParse(value).success) throw wrong('entries', 'custom')
    const observedAt = Date.parse(measuredAt)
    const keywordId = await named(call, reference)
    await addReading(db, actor, site.id, {
      id: keywordId,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value },
    })
    const own = entries.find(({ url }) => {
      const { hostname } = new URL(url)
      return hostname === site.domain || hostname.endsWith(`.${site.domain}`)
    })
    return {
      data: { keywordId, measuredAt, position: place(own?.organic, depth), url: own?.url ?? null },
      link,
    }
  },
})
const readingId = async (
  call: Call,
  { keywordId, measuredAt }: Record<'keywordId' | 'measuredAt', string>,
) => `${await named(call, keywordId)}:${Date.parse(measuredAt)}`
const removeReading = capability({
  id: 'rankings.reading_delete',
  right: 'delete',
  title: { de: 'Übernommene Messung löschen', en: 'Delete an imported measurement' },
  text: {
    de: 'Legt eine übernommene Messung für 30 Tage in den Papierkorb. Gekaufte Messungen bleiben.',
    en: 'Puts an imported measurement into the trash for 30 days. Bought measurements stay.',
  },
  input: ReadingOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/rankings/readings/{keywordId}' },
  untrusted: ['label'],
  example: { keywordId: sample.keyword, measuredAt: sample.readingAt },
  run: async (call, only) => ({
    data: await toTrash(call, 'rankings.reading', await readingId(call, only)),
  }),
})
const restoreReading = capability({
  id: 'rankings.reading_restore',
  right: 'write',
  title: { de: 'Übernommene Messung zurückholen', en: 'Restore an imported measurement' },
  text: {
    de: 'Holt eine übernommene Messung aus dem Papierkorb zurück.',
    en: 'Brings an imported measurement back from the trash.',
  },
  input: ReadingOnly,
  output: Restored,
  rest: { method: 'POST', path: '/rankings/readings/{keywordId}/restore' },
  untrusted: ['label'],
  example: { keywordId: sample.keyword, measuredAt: sample.deletedReadingAt },
  run: async (call, only) => ({
    data: await fromTrash(call, 'rankings.reading', await readingId(call, only)),
  }),
})

// ------------------------------------------------------------ saved views

const saved = async ({ db, actor, site }: Call) =>
  (await rankingService(db).views(actor, site.id, 'rankings')).items
const views = capability({
  id: 'rankings.views',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Gespeicherte Ansichten', en: 'Saved views' },
  text: {
    de: 'Die gespeicherten Filter der Ranking-Tabelle dieser Person.',
    en: 'The saved filters of the ranking table of the person behind this connection.',
  },
  input: NoInput,
  output: ViewRows,
  rest: { method: 'GET', path: '/rankings/views' },
  untrusted: ['items.name', 'items.filter'],
  example: {},
  run: async (call) => ({ data: { items: (await saved(call)).map(viewRow) }, link }),
})
async function store({ db, actor, site }: Call, view: Omit<SaveView, 'area'>) {
  const { items } = await rankingService(db).saveView(actor, site.id, { area: 'rankings', ...view })
  const row = items.find(({ id, name }) => (view.id ? id === view.id : name === view.name))
  if (!row) throw new Fault('not_found')
  return { data: viewRow(row), link }
}
const addView = capability({
  id: 'rankings.view_add',
  right: 'write',
  additive: true,
  title: { de: 'Ansicht speichern', en: 'Save a view' },
  text: {
    de: 'Speichert einen Filter der Ranking-Tabelle unter einem Namen.',
    en: 'Saves a filter of the ranking table under a name.',
  },
  input: AddView,
  output: ViewRow,
  rest: { method: 'POST', path: '/rankings/views' },
  untrusted: ['name', 'filter'],
  example: {
    name: 'Fast in den Top 10',
    filter: { positionMin: 11, positionMax: 20 },
    sort: '-volume',
  },
  run: (call, { name, filter = {}, sort = null }) => store(call, { name, state: stateOf(filter, sort) }),
})
const changeView = capability({
  id: 'rankings.view_change',
  right: 'write',
  idempotent: true,
  title: { de: 'Ansicht ändern', en: 'Change a view' },
  text: {
    de: 'Ändert Namen, Filter oder Sortierung einer gespeicherten Ansicht.',
    en: 'Changes the name, the filter or the sort order of a saved view.',
  },
  input: ChangeView,
  output: ViewRow,
  rest: { method: 'PATCH', path: '/rankings/views/{viewId}' },
  untrusted: ['name', 'filter'],
  example: { viewId: sample.view, version: 1, name: 'Verluste mobil' },
  async run(call, { viewId, version, name, filter, sort }) {
    const view = (await saved(call)).find(({ id }) => id === viewId)
    if (!view) throw new Fault('not_found')
    const next = stateOf(filter ?? filterOf(view.state), sort ?? sortOf(view.state))
    // Without a new filter everything else the page stored stays.
    const state = filter || sort ? { ...(filter ? {} : view.state), ...next } : view.state
    return store(call, { id: viewId, version, name: name ?? view.name, state })
  },
})
const removeView = capability({
  id: 'rankings.view_delete',
  right: 'delete',
  title: { de: 'Ansicht löschen', en: 'Delete a view' },
  text: {
    de: 'Legt eine gespeicherte Ansicht für 30 Tage in den Papierkorb.',
    en: 'Puts a saved view into the trash for 30 days.',
  },
  input: ViewOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/rankings/views/{viewId}' },
  untrusted: ['label'],
  example: { viewId: sample.spareView },
  run: async (call, { viewId }) => ({ data: await toTrash(call, 'rankings.view', viewId) }),
})
const restoreView = capability({
  id: 'rankings.view_restore',
  right: 'write',
  title: { de: 'Ansicht zurückholen', en: 'Restore a view' },
  text: {
    de: 'Holt eine gelöschte Ansicht aus dem Papierkorb zurück.',
    en: 'Brings a deleted view back from the trash.',
  },
  input: ViewOnly,
  output: Restored,
  rest: { method: 'POST', path: '/rankings/views/{viewId}/restore' },
  untrusted: ['label'],
  example: { viewId: sample.deletedView },
  run: async (call, { viewId }) => ({ data: await fromTrash(call, 'rankings.view', viewId) }),
})

// ------------------------------------------------------------ measurements

function runRow(call: Call, run: Run): RankRun {
  const payer = call.as('rankings', 'buy')
  return {
    ...{ id: run.id, state: run.state, subject: run.subject, reason: run.reason },
    ...{ startedAt: instant(run.createdAt), finishedAt: time(run.finishedAt) },
    ...{ keywords: run.parts?.total ?? null, measured: run.parts?.done ?? null },
    maximumCents: payer ? run.cost.maximumCents : null,
    chargedCents: payer ? run.cost.chargedCents : null,
    cancellable: run.cancellable,
  }
}
async function measurementOf({ db, actor, site }: Call, id: string) {
  const run = await runService(db).get(actor, site.id, id)
  if (run.kind !== 'tracking') throw new Fault('not_found')
  return run
}
const measurements = capability({
  id: 'rankings.measurements',
  right: 'read',
  title: { de: 'Messungen', en: 'Measurements' },
  text: {
    de: 'Laufende und vergangene Messungen der Rankings, neueste zuerst.',
    en: 'Running and finished measurements of rankings, newest first.',
  },
  input: MeasurementsInput,
  output: RankRuns,
  paged: true,
  rest: { method: 'GET', path: '/rankings/measurements' },
  untrusted: ['items.subject'],
  example: { states: ['completed'] },
  async run(call, { states }) {
    const { db, actor, site, page } = call
    const found = await runService(db).list(actor, site.id, {
      ...{ kinds: ['tracking'], limit: Math.min(page.limit, 200) },
      ...(states && { states }),
      ...(page.after && { cursor: page.after }),
    })
    const items = found.items.map((run) => runRow(call, run))
    return { data: { items }, next: found.nextCursor, link }
  },
})
const measurement = capability({
  id: 'rankings.measurement',
  right: 'read',
  title: { de: 'Eine Messung', en: 'One measurement' },
  text: {
    de: 'Fortschritt einer Messung und ihr Ergebnis je Keyword.',
    en: 'The progress of a measurement and its result per keyword.',
  },
  input: RunOnly,
  output: RankRunResult,
  rest: { method: 'GET', path: '/rankings/measurements/{runId}' },
  untrusted: ['subject', 'results.phrase'],
  example: { runId: sample.run },
  async run(call, { runId }) {
    const run = await measurementOf(call, runId)
    const { items } = await rankingService(call.db).orderKeywords(call.actor, call.site.id, runId)
    return {
      data: {
        ...runRow(call, run),
        results: items.map(
          ({ id, phrase, state, position, depth, measuredAt, unknown, unconfirmed }) => ({
            ...{ id, phrase, state, position: unknown ? null : place(position, depth) },
            ...(unknown && { unknown }),
            ...{ measuredAt: time(measuredAt), unconfirmed: unconfirmed ?? false },
          }),
        ),
      },
      asOf: run.finishedAt,
      link,
    }
  },
})
const cancel = capability({
  id: 'rankings.measurement_cancel',
  right: 'run',
  idempotent: true,
  title: { de: 'Messung abbrechen', en: 'Cancel a measurement' },
  text: {
    de: 'Hält zurück, was noch nicht unterwegs ist. Schon gesendete Abfragen werden geliefert und berechnet.',
    en: 'Holds back what was not sent yet. Requests already sent are delivered and charged.',
  },
  input: RunOnly,
  output: RankRun,
  rest: { method: 'POST', path: '/rankings/measurements/{runId}/cancel' },
  untrusted: ['subject'],
  example: { runId: sample.openRun },
  async run(call, { runId }) {
    await measurementOf(call, runId)
    const run = await runService(call.db).cancel(call.actor, call.site.id, runId)
    return { data: runRow(call, run), link }
  },
})

// ------------------------------------------------------------ files

const exported = capability({
  id: 'rankings.export',
  right: 'read',
  title: { de: 'Rankings als Datei', en: 'Rankings as a file' },
  text: {
    de: 'Schreibt Tabelle, Verlauf, Gruppen oder Wettbewerber mit denselben Filtern in eine Datei.',
    en: 'Writes the table, the course, the groups or the competitors into a file, with the same filters.',
  },
  input: RankFile,
  output: FileReady,
  rest: { method: 'GET', path: '/rankings/export' },
  example: { dataset: 'keywords' },
  async run(call, { dataset, format, by = 'page', filter, measured, baseline, ...asked }) {
    const { period } = rankSpan(call, asked, '1m')
    const table = tableQuery(period, { filter, measured, baseline })
    const chosen = {
      keywords: table,
      history: { ...table, interval: asked.interval ?? 'day' },
      groups: { ...table, by },
      competitors: query(period, filter),
      competitor_history: { ...query(period, filter), interval: asked.interval ?? 'day' },
    }[dataset]
    return { data: await asFile(call, `rankings.${dataset}`, format, chosen), link }
  },
})

export const rankingWork = {
  views,
  diagnosis,
  tools: [
    tool(
      {
        name: 'rankings_track',
        title: track.title,
        text: {
          de: 'Startet oder beendet die Beobachtung von Keywords und setzt Zielseite, Tags, Listen, Thema und Priorität: add viele anlegen und beobachten, change eines, bulk viele, stop eines beenden, import frühere Positionen aus einem anderen Werkzeug eintragen. Misst nie selbst. Außer bei import nennt jede Antwort die beobachteten Keywords und was der nächste Lauf jedes bezahlten Zeitplans kostet.',
          en: 'Starts or stops watching keywords and sets target page, tags, lists, topic and priority. add: watch new or saved phrases. change: one. bulk: many. stop: one. import: earlier positions from another tool. It never measures by itself. Running paid schedules measure whatever is watched, so every answer except the one of import names the watched keywords and what the next run of each schedule costs before and after, against its confirmed limit. Changing what such a schedule reads needs the right to buy in rankings. A change beyond the limit is refused as a whole.',
        },
      },
      { action: { add: track, change, bulk: changeMany, stop, import: reading } },
    ),
    tool(
      {
        name: 'rankings_views_save',
        title: addView.title,
        text: {
          de: 'Speichert einen Filter der Ranking-Tabelle als Ansicht (add) oder ändert eine (change). Ansichten gehören zur Person hinter der Verbindung und erscheinen auch in der App.',
          en: 'Saves a filter of the ranking table as a view (add) or changes one (change). Views belong to the person behind the connection and show up in the app too. Read them with view saved_views of rankings_keywords. To delete one use items_delete with kind rankings.view.',
        },
      },
      { action: { add: addView, change: changeView } },
    ),
  ],
  rest: [
    ...[exported, measurements, measurement, cancel],
    ...[removeReading, restoreReading, removeView, restoreView],
  ],
}

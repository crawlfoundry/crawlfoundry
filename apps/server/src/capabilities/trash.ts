import {
  DeletedItems,
  DeleteItems,
  itemSample as sample,
  RestoredItems,
  RestoreItems,
  teamTrashKinds,
  TrashList,
  TrashListInput,
  TrashSummary,
  TrashSummaryInput,
  type ItemKind,
} from '@crawlfoundry/contracts/agent/items'
import { AgentArea, instant } from '@crawlfoundry/contracts/agent/common'
import type { TrashEntry, TrashQuery } from '@crawlfoundry/contracts/trash'
import { ScheduleId } from '@crawlfoundry/contracts/automation'
import { Fault, schedulesOf, trashService } from '@crawlfoundry/core'
import { StorageError } from '@crawlfoundry/database'
import { wrong } from './execute.ts'
import { area, capability, tool, type Actor, type Call } from './registry.ts'
import { taskOf } from './task-rows.ts'

// Deleting and bringing back for everything that has a trash. The right counts in the area a
// thing is named after, and its own functions in SQL decide what this connection may name.
export const areaOfKind = (kind: string) => AgentArea.parse(kind.slice(0, kind.indexOf('.')))
const isOfTeam = (kind: ItemKind) => teamTrashKinds.some((name) => name === kind)

type Bin = {
  put: (id: string) => Promise<TrashEntry | undefined>
  restore: (entry: string) => Promise<TrashEntry | undefined>
  // The entries of things named by their own IDs, so nobody has to look them up.
  named: (ids: string[]) => Promise<TrashEntry[]>
}
function bin({ db, site, connection, reader }: Call, actor: Actor, kind: ItemKind): Bin {
  const trash = trashService(db)
  if (isOfTeam(kind)) {
    const org = connection.organizationId
    const { put, restore, named } = trash.organization
    return {
      put: async (id) => (await put(actor, org, { kind, items: [id] }))[0],
      restore: async (id) => (await restore(actor, org, { ids: [id] }))[0],
      // The organization opens its trash only in the area of the thing.
      named: (items) => named(actor, org, { kind, items }),
    }
  }
  return {
    put: async (id) => (await trash.put(actor, site.id, { kind, items: [id] }))[0],
    restore: async (id) => (await trash.restore(actor, site.id, { ids: [id] }))[0],
    named: (items) => trash.named(reader, site.id, { kind, items }),
  }
}
// One thing after the other, so one that cannot be changed never holds back the rest.
async function each<T>(ids: string[], change: (id: string) => Promise<T>) {
  const done: ({ id: string; error: string } | { id: string; error: null; value: T })[] = []
  for (const id of new Set(ids))
    try {
      done.push({ id, error: null, value: await change(id) })
    } catch (error) {
      if (!(error instanceof Fault || error instanceof StorageError)) throw error
      const why = error instanceof Fault && error.details.fields?.[0]?.issue
      done.push({ id, error: why || error.code })
    }
  return done
}
const found = (entry: TrashEntry | undefined) => {
  if (!entry) throw new Fault('not_found')
  return entry
}

const remove = capability({
  id: 'items.delete',
  right: 'delete',
  title: { de: 'In den Papierkorb legen', en: 'Move to the trash' },
  text: {
    de: 'Legt bis zu 100 Dinge einer Art für 30 Tage in den Papierkorb und nennt das Ergebnis und die Frist je Eintrag. items_restore holt sie zurück. automation.schedule beendet Domain-Pläne und Raster mit laufender Messung ohne Papierkorb (ended).',
    en: 'Moves up to 100 things of one kind to the trash and answers with one result per ID. They can be brought back with items_restore until restorableUntil, 30 days later, then they are gone for good. Works for keywords, lists, research, tasks, notes, reports, schedules and everything else named in kind. Use automation.schedule for schedules. Domain plans and grids with running measurements end without trash (ended). Take the IDs from the list of the area. Ask the user before you delete something they did not name.',
  },
  input: DeleteItems,
  output: DeletedItems,
  rest: { method: 'POST', path: '/trash' },
  idempotent: true,
  untrusted: ['items.label'],
  example: { kind: 'automation.schedule', ids: [sample.spare] },
  async run(call, { kind, ids }) {
    const actor = call.within(areaOfKind(kind))
    const { put } = bin(call, actor, kind)
    // A task goes by its number as everywhere else.
    const own = async (id: string) =>
      kind === 'actions.task' && /^\d+$/.test(id) ? (await taskOf({ ...call, actor }, id)).packageId : id
    const items = await each(ids, async (id) => {
      if (kind !== 'automation.schedule') {
        try {
          return found(await put(await own(id)))
        } catch (error) {
          // A grid with a live schedule must end first.
          if (kind !== 'local.grid' || !(error instanceof Fault) || error.code !== 'conflict')
            throw error
        }
      }
      const parsed = ScheduleId.safeParse(id)
      if (!parsed.success) throw new Fault('not_found')
      // Ending a schedule takes the right to delete schedules, for a grid as well.
      const planner = call.within('automation')
      const plans = schedulesOf(call.db)
      if (
        kind === 'local.grid' &&
        (await plans.get(planner, call.site.id, parsed.data)).tool !== 'local'
      )
        throw new Fault('not_found')
      const { schedule, trash } = await plans.remove(planner, call.site.id, parsed.data)
      return { label: schedule.name, expiresAt: trash?.expiresAt ?? null }
    })
    return {
      data: {
        items: items.map((entry) =>
          entry.error === null
            ? {
                id: entry.id,
                result: entry.value.expiresAt === null ? ('ended' as const) : ('deleted' as const),
                error: null,
                label: entry.value.label,
                restorableUntil: entry.value.expiresAt === null ? null : instant(entry.value.expiresAt),
              }
            : { ...entry, result: 'failed' as const, label: null, restorableUntil: null },
        ),
      },
    }
  },
})

const restore = capability({
  id: 'items.restore',
  right: 'write',
  title: { de: 'Aus dem Papierkorb holen', en: 'Bring back from the trash' },
  text: {
    de: 'Holt bis zu 100 gelöschte Dinge einer Art mit ihren eigenen Kennungen zurück.',
    en: 'brings back up to 100 deleted things of one kind, named by their own IDs, with one result per ID. A schedule comes back paused.',
  },
  input: RestoreItems,
  output: RestoredItems,
  rest: { method: 'POST', path: '/trash/restore' },
  additive: true,
  untrusted: ['items.label'],
  example: { kind: 'automation.schedule', ids: [sample.trashed] },
  async run(call, { kind, ids }) {
    const { named, restore } = bin(call, call.within(areaOfKind(kind)), kind)
    const known = new Map((await named(ids)).map(({ id, item }) => [item.toLowerCase(), id]))
    const items = await each(ids, async (id) => {
      const entry = known.get(id.toLowerCase())
      // Brought back already, gone for good or never there.
      if (!entry) throw wrong('ids', 'not_in_trash')
      return found(await restore(entry))
    })
    return {
      data: {
        items: items.map((entry) =>
          entry.error === null
            ? { id: entry.id, result: 'restored' as const, error: null, label: entry.value.label }
            : { ...entry, result: 'failed' as const, label: null },
        ),
      },
    }
  },
})
const list = capability({
  id: 'items.trash',
  right: 'write',
  paged: true,
  additive: true,
  title: { de: 'Papierkorb', en: 'Trash' },
  text: {
    de: 'Was auf dieser Website oder in der Organisation im Papierkorb liegt, wer es gelöscht hat und bis wann es zurückkommen kann. Was in einem Zug gelöscht wurde, trägt denselben Vorgang.',
    en: 'lists what is in the trash of this website or of the organization, who deleted it and until when it can come back. What was deleted at a stretch carries the same step.',
  },
  input: TrashListInput,
  output: TrashList,
  rest: { method: 'GET', path: '/trash' },
  idempotent: true,
  untrusted: ['items.label', 'items.by', 'items.program'],
  example: { kinds: ['automation.schedule'] },
  async run(call, { of, kinds, who }) {
    const limit = Math.min(call.page.limit, 200)
    const query = { limit, ...(who && { who }), ...(call.page.after && { cursor: call.page.after }) }
    const { items, nextCursor } =
      of === 'site'
        ? await trashService(call.db).list(call.reader, call.site.id, {
            ...query,
            ...(kinds && { kinds }),
          })
        : await teamEntries(call, query, kinds)
    return {
      data: {
        items: items.map(({ item, kind, label, step, at, expiresAt, by, connection }) => ({
          id: item,
          kind,
          label,
          step,
          deletedAt: instant(at),
          restorableUntil: instant(expiresAt),
          by,
          program: connection,
        })),
      },
      next: nextCursor,
    }
  },
})
// The organization opens its trash area by area, so the pages of the areas become one.
async function teamEntries(call: Call, query: TrashQuery & { limit: number }, kinds?: ItemKind[]) {
  const wanted = teamTrashKinds.filter((kind) => !kinds || kinds.includes(kind))
  const found: TrashEntry[] = []
  let more = false
  for (const kind of wanted) {
    const actor = call.as(areaOfKind(kind), 'write')
    if (!actor) continue
    const { organization } = trashService(call.db)
    const page = await organization.list(actor, call.connection.organizationId, {
      ...query,
      kinds: [kind],
    })
    found.push(...page.items)
    more ||= page.nextCursor !== null
  }
  found.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  const items = found.slice(0, query.limit)
  const last = items.at(-1)
  return {
    items,
    nextCursor: last && (more || found.length > items.length) ? `${last.at}.${last.id}` : null,
  }
}
const summary = capability({
  id: 'items.trash_summary',
  right: 'write',
  additive: true,
  title: { de: 'Papierkorb in Zahlen', en: 'Trash in numbers' },
  text: {
    de: 'Wie viel auf dieser Website im Papierkorb liegt, je Bereich und danach, wer es gelöscht hat.',
    en: 'counts what is in the trash of this website by area and by who deleted it.',
  },
  input: TrashSummaryInput,
  output: TrashSummary,
  rest: { method: 'GET', path: '/trash/summary' },
  idempotent: true,
  untrusted: ['who.by', 'who.program'],
  example: {},
  async run({ db, reader, site }) {
    const { total, areas, who } = await trashService(db).counts(reader, site.id)
    return {
      data: {
        total,
        areas,
        who: who.map(({ key, by, connection, count }) => ({ key, by, program: connection, count })),
      },
    }
  },
})

export const items = area(
  'items',
  { de: 'Papierkorb', en: 'Trash' },
  {
    tools: [
      tool({ name: 'items_delete', title: remove.title, text: remove.text }, remove),
      tool(
        {
          name: 'items_restore',
          title: restore.title,
          text: {
            de: 'Holt Gelöschtes aus dem Papierkorb zurück, zeigt, was darin liegt, oder zählt es.',
            en: 'Brings deleted things back from the trash within 30 days, or lists or counts what is in it.',
          },
        },
        { action: { restore, list, summary } },
      ),
    ],
  },
)

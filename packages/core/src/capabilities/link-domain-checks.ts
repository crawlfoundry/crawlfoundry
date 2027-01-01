import type { z } from 'zod'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  Adopted,
  CheckDetails,
  CheckOnly,
  checkPartOf,
  CheckRows,
  CheckRowsInput,
  Checks,
  CheckStopped,
  sample,
  SourcesInput,
  type CheckPart,
} from '@crawlfoundry/contracts/agent/backlinks'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import type { CheckEntry } from '@crawlfoundry/contracts/domain-checks'
import { Fault, trashService } from '../index.ts'
import { readCheckRows } from '../check-rows.ts'
import { domainCheckService } from '../domain-checks.ts'
import { wrong } from './execute.ts'
import { bought, link } from './link-views.ts'
import { newest, time } from './market.ts'
import { offset, pages } from './paging.ts'
import { capability, type Call, type Reach } from './registry.ts'

// Link checks of other domains (docs/domain-checks.md).

// ---------------------------------------------------------------- checks of other domains
// They belong to the organization and to one customer. A connection reaches them through its
// organization and through each of its websites, so every one of them stands twice below.
type Team = Call<Exclude<Reach, 'connection'>>
const checksOf = ({ db }: Team) => domainCheckService(db, () => undefined)
const teamOf = ({ connection }: Team) => connection.organizationId
const checkSize = 25
export const partNames = Object.fromEntries(
  Object.entries(checkPartOf).map(([module, part]) => [part, module]),
) as Record<z.output<typeof CheckPart>, keyof typeof checkPartOf>
const checkItem = (entry: CheckEntry) => ({
  check: entry.number,
  domain: entry.domain ?? '',
  state: entry.state,
  startedAt: instant(entry.createdAt),
  parts: Object.entries(entry.modules ?? {}).flatMap(([module, { day, rows, total }]) => {
    const part = checkPartOf[module as keyof typeof checkPartOf]
    return part ? [{ part, day, rows, total }] : []
  }),
})
// Checks of AI answers share the numbers and belong to another area.
export async function linkCheck(call: Team, number: number) {
  const entry = await checksOf(call).entry(call.actor, teamOf(call), { number, site: null })
  if (entry.kind !== 'links') throw new Fault('not_found')
  return entry
}
const checkDay = ({ parts }: ReturnType<typeof checkItem>) => newest(parts.map(({ day }) => day))
const figure = (value: unknown) => (typeof value === 'number' ? value : null)

type Shared<I extends z.ZodObject, O extends z.ZodObject> = Omit<
  Parameters<typeof capability<I, O, 'site'>>[0],
  'id' | 'reach' | 'run'
> & {
  id: string
  // The example of the twin at the organization, where the same call cannot work twice.
  again?: z.input<I>
  run: (
    call: Team,
    value: z.output<I>,
  ) => ReturnType<Parameters<typeof capability<I, O, 'site'>>[0]['run']>
}
function twice<I extends z.ZodObject, O extends z.ZodObject>({ id, run, again, ...spec }: Shared<I, O>) {
  return {
    site: capability<I, O, 'site'>({ ...spec, id: `backlinks.${id}`, run }),
    team: capability<I, O, 'organization'>({
      ...spec,
      ...(again && { example: again }),
      id: `backlinks.organization_${id}`,
      reach: 'organization',
      run,
    }),
  }
}
export const checkList = twice({
  id: 'domain_checks',
  right: 'read',
  paged: true,
  title: { de: 'Prüfungen fremder Domains', en: 'Checks of other domains' },
  text: {
    de: 'Linkprüfungen fremder Domains, die zum Kunden dieser Verbindung gehören, die neueste zuerst.',
    en: 'Link checks of other domains that belong to the customer of this connection, the newest first.',
  },
  input: SourcesInput.pick({}),
  output: Checks,
  rest: { method: 'GET', path: '/domain-checks' },
  example: {},
  async run(call) {
    const { items, total, next } = await pages(
      call.page,
      checkSize,
      (page) => checksOf(call).list(call.actor, teamOf(call), { kind: 'links', page, site: null }),
      checkSize,
    )
    return {
      data: { items: items.map(checkItem) },
      total,
      next,
      asOf: items[0]?.createdAt,
      source: bought,
    }
  },
})
export const checkEntry = twice({
  id: 'domain_check',
  right: 'read',
  title: { de: 'Prüfung einer fremden Domain', en: 'Check of another domain' },
  text: {
    de: 'Zustand, Kennzahlen und geladene Teile einer Prüfung.',
    en: 'State, figures and loaded parts of one check.',
  },
  input: CheckOnly,
  output: CheckDetails,
  rest: { method: 'GET', path: '/domain-checks/{check}' },
  example: { check: sample.check },
  async run(call, { check }) {
    const entry = await linkCheck(call, check)
    const item = checkItem(entry)
    const known = entry.figures.find((row) => 'links' in row)
    const rank = figure(known?.rank)
    return {
      data: {
        ...item,
        figures: known
          ? {
              linkingDomains: figure(known.domains),
              links: figure(known.links),
              authority: rank === null ? null : Math.round(rank / 10),
            }
          : null,
      },
      asOf: checkDay(item) ?? entry.createdAt,
      source: bought,
      missing: known
        ? []
        : [
            {
              fields: ['figures'],
              // The part is there, only its figures may not leave on this way.
              reason: entry.modules?.linkTotals ? ('not_shared' as const) : ('not_measured' as const),
            },
          ],
    }
  },
})
export const checkedRows = twice({
  id: 'domain_check_rows',
  right: 'read',
  paged: true,
  usual: 15,
  brief: ['domain', 'url', 'to', 'anchor', 'day', 'links', 'linkingDomains', 'authority'],
  title: { de: 'Zeilen einer Prüfung', en: 'Rows of a check' },
  text: {
    de: 'Domains, Links, verlorene Links, Linktexte, Seiten oder Verlauf einer Prüfung.',
    en: 'Domains, links, lost links, anchor texts, pages or history of one check. Request detail in fields for full link context.',
  },
  input: CheckRowsInput,
  output: CheckRows,
  rest: { method: 'GET', path: '/domain-checks/{check}/rows' },
  untrusted: ['items.url', 'items.anchor', 'items.to', 'items.detail'],
  example: { check: sample.check, part: 'linking_domains' },
  async run(call, { check, part = 'linking_domains' }) {
    const module = partNames[part]
    if (module === 'linkTotals') throw wrong('part', 'invalid_value')
    const entry = await linkCheck(call, check)
    const held = entry.modules?.[module]
    if (!held)
      return {
        data: { check, part, day: null, items: [] },
        total: 0,
        next: null,
        missing: [{ fields: ['items'], reason: 'not_measured' }],
      }
    const skip = offset(call.page)
    const { day, rows } = await readCheckRows(
      call.db,
      call.actor,
      teamOf(call),
      { number: check, module },
      { skip, limit: call.page.limit },
    )
    return {
      data: {
        check,
        part,
        day: day ?? held.day,
        items: rows.map((row) => ({
          detail: row.detail ?? null,
          domain: row.domain ?? null,
          url: row.url ?? row.from ?? null,
          to: row.to ?? null,
          anchor: row.anchor ?? null,
          day: row.date ?? null,
          links: row.links ?? null,
          linkingDomains: row.domains ?? null,
          authority: row.rank === undefined ? null : Math.round(row.rank / 10),
          spam: row.spam ?? null,
          follow: row.follow ?? null,
          first: row.first ?? null,
        })),
      },
      total: held.rows,
      next: skip + rows.length < held.rows && rows.length ? String(skip + rows.length) : null,
      asOf: time(day ?? held.day),
      source: bought,
      // The raw rows leave after 183 days, the figures stay.
      missing: rows.length || skip >= held.rows ? [] : [{ fields: ['items'], reason: 'expired' }],
    }
  },
})
export const cancel = twice({
  id: 'cancel_domain_check',
  right: 'write',
  idempotent: true,
  title: { de: 'Prüfung stoppen', en: 'Stop a check' },
  text: {
    de: 'Stoppt eine laufende Prüfung. Schon gesendete Abrufe werden noch bezahlt und gespeichert.',
    en: 'Stops a running check. Requests already sent are still paid and saved.',
  },
  input: CheckOnly,
  output: CheckStopped,
  rest: { method: 'POST', path: '/domain-checks/{check}/cancel' },
  example: { check: sample.running },
  async run(call, { check }) {
    const running = (await linkCheck(call, check)).state === 'running'
    if (running)
      try {
        await checksOf(call).stop(call.actor, teamOf(call), check)
      } catch (error) {
        // Somebody stopped it before. The worker ends it with the request under way.
        if (!(error instanceof Fault && error.code === 'conflict')) throw error
      }
    return { data: { check, stopped: running } }
  },
})
export const adopt = capability({
  id: 'backlinks.adopt_domain_check',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Prüfung übernehmen', en: 'Take over a check' },
  text: {
    de: 'Kopiert die gekauften Listen einer Prüfung in diese Website. Nichts wird neu gekauft.',
    en: 'Copies the lists a check bought into this website. Nothing is bought again.',
  },
  input: CheckOnly,
  output: Adopted,
  rest: { method: 'POST', path: '/domain-checks/{check}/adopt' },
  example: { check: sample.check },
  async run(call, { check }) {
    await linkCheck(call, check)
    const { copied, present, missing } = await checksOf(call).adopt(call.actor, call.site.id, check)
    return {
      data: {
        copied,
        present,
        missing: missing.map(({ module, ...row }) => ({ part: checkPartOf[module], ...row })),
      },
      link,
    }
  },
})
const checkKind = 'backlinks.check'
export const removeCheck = twice({
  id: 'delete_domain_check',
  right: 'delete',
  title: { de: 'Prüfung löschen', en: 'Delete a check' },
  text: {
    de: 'Legt die Prüfung einer fremden Domain für 30 Tage in den Papierkorb.',
    en: 'Moves the check of another domain to the trash for 30 days.',
  },
  input: CheckOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/domain-checks/{check}' },
  example: { check: sample.checkRemovable },
  again: { check: sample.checkTrashed },
  async run(call, { check }) {
    const [entry] = await trashService(call.db).organization.put(call.actor, teamOf(call), {
      kind: checkKind,
      items: [String(check)],
    })
    if (!entry) throw new Fault('not_found')
    return {
      data: {
        id: entry.item,
        trashId: entry.id,
        kind: checkKind,
        label: entry.label,
        restorableUntil: instant(entry.expiresAt),
      },
    }
  },
})
export const restoreCheck = twice({
  id: 'restore_domain_check',
  right: 'write',
  title: { de: 'Prüfung zurückholen', en: 'Restore a check' },
  text: {
    de: 'Holt die Prüfung einer fremden Domain aus dem Papierkorb zurück.',
    en: 'Brings the check of another domain back from the trash.',
  },
  input: CheckOnly,
  output: Restored,
  rest: { method: 'POST', path: '/domain-checks/{check}/restore' },
  example: { check: sample.checkTrashed },
  again: { check: sample.checkRemovable },
  async run(call, { check }) {
    const trash = trashService(call.db).organization
    let cursor: string | undefined
    do {
      const page = await trash.list(call.actor, teamOf(call), {
        kinds: [checkKind],
        limit: 200,
        ...(cursor && { cursor }),
      })
      const entry = page.items.find(({ item }) => item === String(check))
      if (entry) {
        await trash.restore(call.actor, teamOf(call), { ids: [entry.id] })
        return { data: { id: entry.item, kind: checkKind, label: entry.label } }
      }
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    throw new Fault('not_found')
  },
})

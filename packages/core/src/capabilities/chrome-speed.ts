import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  ChromeSpeedAnswer,
  ChromeSpeedCompared,
  ChromeSpeedPages,
  ChromeSpeedUpdated,
  SpeedCompareInput,
  SpeedInput,
  SpeedPagesInput,
  SpeedUpdateInput,
} from '@crawlfoundry/contracts/agent/speed-api'
import {
  SpeedDevice,
  speedLicense,
  speedPlace,
  speedState,
  speedValue,
  type SpeedHost,
  type SpeedTarget,
  type SpeedWeek,
} from '@crawlfoundry/contracts/chrome-speed'
import { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { coreMetrics } from '@crawlfoundry/contracts/vitals'
import { addresses, Fault, webmastersOf } from '../index.ts'
import { capability, connecting, tool, type Call } from './registry.ts'
import { comparedView } from './site-comparison.ts'

// What real users of Chrome waited, for the website, its pages and its competitors. Beside the
// lab values of the audit and the visitors of the website, never mixed with them.
const link = addresses.sitePaths.speed
const license = `${speedLicense.name}, ${speedLicense.license}, ${speedLicense.url}`
const reasons = {
  measured: undefined,
  too_few_visits: 'not_delivered',
  failed: 'not_delivered',
  never_read: 'not_measured',
  not_set_up: 'not_connected',
} as const
const gap = (state: keyof typeof reasons, ...fields: string[]): Missing[] => {
  const reason = reasons[state]
  if (!reason) return []
  return [{ fields, reason, ...(state === 'not_set_up' && { next: connecting.operator }) }]
}
// Who the competitors are belongs to their own area.
const rivals = (call: Call<'site'>) => call.as('competitors', 'read') !== undefined
function targetOf(call: Call<'site'>, { competitor, page }: SpeedTarget) {
  if (competitor !== undefined && !rivals(call)) throw new Fault('forbidden')
  return { ...(competitor !== undefined && { competitor }), ...(page !== undefined && { page }) }
}
function readingOf(ready: boolean, host: SpeedHost, device: SpeedDevice) {
  const reading = host.readings.find((entry) => entry.device === device)
  const state = speedState(ready, reading)
  const newest = state === 'measured' ? reading?.weeks[0] : undefined
  const core = coreMetrics.map((metric) => speedValue(newest, metric))
  return {
    reading,
    newest,
    // The three that count together, null while one of them is missing.
    passes: core.every((value) => value !== null)
      ? core.every((value) => value.rating === 'good')
      : null,
    about: {
      state,
      issue: reading?.reason && reading.reason !== 'empty' ? reading.reason : null,
      address: reading?.origin ?? null,
      device,
      checkedAt: reading ? instant(reading.checkedAt) : null,
    },
  }
}

const read = capability({
  id: 'audit.chrome_speed',
  own: ['strategist', 'watcher', 'technical_maker'],
  right: 'read',
  title: { de: 'Echte Ladezeiten von Chrome-Nutzern', en: 'Real loading times of Chrome users' },
  text: {
    de: 'Gespeicherte Ladezeiten echter Chrome-Nutzer der letzten 28 Tage mit Verlauf je Woche, für die Website, eine Seite oder einen bestätigten Wettbewerber. Das sind keine Laborwerte und nicht die eigene Besuchermessung. Zu wenig Besuche heißt too_few_visits, nie 0.',
    en: 'Stored loading times of real Chrome users over the last 28 days with a weekly course, for the website, one page or a confirmed competitor. These are neither lab values nor the own visitor measurement. Too few visits is too_few_visits, never 0.',
  },
  input: SpeedInput,
  output: ChromeSpeedAnswer,
  rest: { method: 'GET', path: '/chrome-speed' },
  example: { device: 'phone', weeks: 25 },
  async run(call, { device = 'all', weeks = 25, ...target }) {
    const { speed } = webmastersOf(call.db)
    const { ready, host } = await speed.read(call.actor, call.site.id, targetOf(call, target), weeks)
    const { reading, newest, passes, about } = readingOf(ready, host, device)
    const oldest = reading?.weeks.at(-1)
    const values = VitalMetric.options.flatMap((metric) => {
      const value = speedValue(newest, metric)
      if (!value) return []
      const before = oldest === newest ? null : speedValue(oldest, metric)
      const change = before && Math.round((value.p75 - before.p75) * 1000) / 1000
      return [{ metric, ...value, change }]
    })
    const row = (reading?.weeks ?? []).map((week) => {
      const of = (metric: VitalMetric) => week.metrics[metric]?.[0] ?? null
      return {
        to: week.to,
        ...{ lcp: of('lcp'), inp: of('inp'), cls: of('cls'), fcp: of('fcp'), ttfb: of('ttfb') },
      }
    })
    return {
      data: { ...about, values, passes, weeks: row, license },
      asOf: reading?.checkedAt,
      source: 'chrome',
      ...(newest &&
        oldest && {
          period: { period: { from: newest.from, to: newest.to }, interval: 'week' as const },
        }),
      missing: gap(about.state, 'values'),
      link,
    }
  },
})

const compare = capability({
  id: 'audit.chrome_speed_compare',
  own: ['strategist', 'watcher', 'technical_maker'],
  right: 'read',
  title: {
    de: 'Ladezeiten mit Wettbewerbern vergleichen',
    en: 'Compare loading times with competitors',
  },
  text: {
    de: 'Die eigene Website und jeder bestätigte Wettbewerber mit den drei wichtigsten Ladezeiten echter Chrome-Nutzer, dem Platz der eigenen Website und auf Wunsch dem Verlauf aller. Zeilen mit never_read holt audit_start mit action chrome_speed.',
    en: 'The own website and every confirmed competitor with the three main loading times of real Chrome users, the place of the own website and, if asked, the course of all. audit_start with action chrome_speed fetches rows with never_read.',
  },
  input: SpeedCompareInput,
  output: ChromeSpeedCompared,
  rest: { method: 'GET', path: '/chrome-speed/compare' },
  example: { device: 'phone' },
  async run(call, { device = 'all', weeks }) {
    const { speed } = webmastersOf(call.db)
    const { ready, hosts } = await speed.compare(call.actor, call.site.id, weeks)
    const all = rivals(call)
    const rows = hosts
      .filter(({ own }) => own || all)
      .map((host) => ({ host, ...readingOf(ready, host, device) }))
    const known = rows.filter(({ newest }) => newest)
    const values = (week: SpeedWeek | undefined) => ({
      lcp: week?.metrics.lcp?.[0] ?? null,
      inp: week?.metrics.inp?.[0] ?? null,
      cls: week?.metrics.cls?.[0] ?? null,
    })
    const place = (metric: 'lcp' | 'inp' | 'cls') =>
      speedPlace(rows.map(({ host, newest }) => ({ own: host.own, value: values(newest)[metric] })))
    return {
      data: {
        items: rows.map(({ host, newest, passes, about, reading }) => ({
          ...{ domain: host.host, own: host.own, ...about, to: newest?.to ?? null },
          ...{ ...values(newest), passes },
          weeks: weeks ? (reading?.weeks ?? []).map((week) => ({ to: week.to, ...values(week) })) : [],
        })),
        places: { lcp: place('lcp'), inp: place('inp'), cls: place('cls') },
        license,
      },
      asOf: Math.max(0, ...rows.map(({ reading }) => reading?.checkedAt ?? 0)) || null,
      source: 'chrome',
      coverage: { known: known.length, total: rows.length },
      missing: [
        ...(known.length ? [] : gap(ready ? 'never_read' : 'not_set_up', 'items.lcp')),
        ...(all ? [] : [{ fields: ['items'], reason: 'no_right' as const }]),
      ],
      link,
    }
  },
})

const pages = capability({
  id: 'audit.chrome_speed_pages',
  own: ['strategist', 'watcher', 'technical_maker'],
  right: 'read',
  title: { de: 'Echte Ladezeiten aller Seiten', en: 'Real loading times of all pages' },
  text: {
    de: 'Alle bekannten Seiten der Website mit den Ladezeiten echter Chrome-Nutzer, dem Verlauf des LCP, den Laborwerten des neuesten Audits und den Klicks von Google. show grenzt auf langsame Seiten ein oder auf solche, die noch niemand abgerufen hat.',
    en: 'Every known page of the website with the loading times of real Chrome users, the course of LCP, the lab values of the newest audit and the clicks from Google. show narrows it to slow pages or to those nobody fetched yet.',
  },
  input: SpeedPagesInput,
  output: ChromeSpeedPages,
  paged: true,
  brief: ['path', 'state', 'lcp', 'inp', 'cls', 'change', 'clicks'],
  rest: { method: 'GET', path: '/chrome-speed/pages' },
  untrusted: ['items.path'],
  example: { device: 'phone' },
  async run(call, { device = 'all', search, show, sort = 'clicks', descending = true }) {
    const { limit, after } = call.page
    const offset = after === null ? 0 : Number(after)
    const reader = call.as('search_console', 'read')
    const found = await webmastersOf(call.db).speed.pages(
      call.actor,
      call.site.id,
      {
        ...{ device, sort, dir: descending ? 'desc' : 'asc' },
        ...(search && { find: search }),
        ...(show && { show }),
      },
      { limit, offset },
      reader,
    )
    const { items, total, counts, clicks } = found
    const end = offset + items.length
    return {
      data: {
        items: items.map(({ path, state, checkedAt, to, metrics, change, course, lab, ...page }) => ({
          ...{ path, state, checkedAt: checkedAt === null ? null : instant(checkedAt), to },
          lcp: metrics.lcp?.[0] ?? null,
          inp: metrics.inp?.[0] ?? null,
          cls: metrics.cls?.[0] ?? null,
          ...{ change, course, clicks: page.clicks },
          ...{ labScore: lab?.score ?? null, labLcp: lab?.lcp ?? null, labCls: lab?.cls ?? null },
        })),
        counts,
        license,
      },
      asOf: Math.max(0, ...items.map(({ checkedAt }) => checkedAt ?? 0)) || null,
      source: 'mixed',
      coverage: { known: counts.all - counts.unread, total: counts.all },
      missing: [
        ...(found.ready ? [] : gap('not_set_up', 'items.lcp')),
        ...(reader
          ? clicks
            ? []
            : [{ fields: ['items.clicks'], reason: 'not_measured' as const }]
          : [{ fields: ['items.clicks'], reason: 'no_right' as const }]),
      ],
      total,
      next: items.length && end < total ? String(end) : null,
      link,
    }
  },
})

export const speedUpdate = capability({
  id: 'audit.chrome_speed_update',
  right: 'run',
  title: { de: 'Echte Ladezeiten abrufen', en: 'Fetch real loading times' },
  text: {
    de: 'Fragt den Chrome UX Report nach bis zu 40 Wochen einer Adresse, mit pages oder all auch mehrerer, und speichert sie. Google sieht dabei nur die Adressen. Kostenlos. Neue Zahlen gibt es einmal je Woche, eine Antwort des letzten Tages wird wiederverwendet. not_set_up heißt, dass der Betreiber noch keinen Schlüssel hinterlegt hat.',
    en: 'Asks the Chrome UX Report for up to 40 weeks of one address, with pages or all of several, and stores them. Google sees only the addresses. Free. New figures come once a week, an answer of the last day is used again. not_set_up means that the operator has not stored a key yet.',
  },
  input: SpeedUpdateInput,
  output: ChromeSpeedUpdated,
  rest: { method: 'POST', path: '/chrome-speed/update' },
  untrusted: ['items.page'],
  idempotent: true,
  additive: true,
  example: {},
  async run(call, { pages: several, all, ...target }) {
    const { speed } = webmastersOf(call.db)
    const given = Object.entries({ page: target.page ?? target.competitor, pages: several, all })
    const [first, second] = given.filter(([, value]) => value !== undefined)
    if (second)
      throw new Fault('invalid_request', { fields: [{ path: second[0], issue: 'invalid_value' }] })
    if (first && (several || all)) {
      const { ready, items } = await speed.refreshAll(
        call.actor,
        call.site.id,
        several ? { pages: several } : { all: all ?? 'hosts' },
        { reader: call.as('search_console', 'read'), rivals: rivals(call) },
      )
      return {
        data: {
          devices: [],
          items: items.map(({ host, path, outcome, state }) => ({
            ...{ domain: host, page: path, outcome, state },
          })),
        },
        source: 'chrome',
        missing: [
          ...(ready ? [] : gap('not_set_up', 'items')),
          ...(all === 'hosts' && !rivals(call)
            ? [{ fields: ['items'], reason: 'no_right' as const }]
            : []),
        ],
        link,
      }
    }
    const { ready, host } = await speed.refresh(call.actor, call.site.id, targetOf(call, target))
    const rows = SpeedDevice.options.map((device) => readingOf(ready, host, device))
    return {
      data: {
        devices: rows.map(({ about, reading }) => ({ ...about, weeks: reading?.weeks.length ?? 0 })),
        items: [],
      },
      asOf: rows[0]?.reading?.checkedAt,
      source: 'chrome',
      missing: gap(rows[0]?.about.state ?? 'never_read', 'devices'),
      link,
    }
  },
})

export const speedTools = [
  tool(
    {
      name: 'chrome_speed',
      title: read.title,
      text: {
        de: 'Ladezeiten echter Chrome-Nutzer, kostenlos. own zeigt eine Adresse mit Verlauf, competitors stellt die Website neben ihre Wettbewerber, pages listet die eigenen Seiten. Laborwerte stehen in der Leistung des Audits. Fehlen Zahlen, holt sie audit_start mit action chrome_speed. competitor_pages zeigt statt echter Besuche, was der eigene Crawler auf Seiten der Website und ihrer Wettbewerber fand.',
        en: 'Loading times of real Chrome users, free. own shows one address with its course, competitors puts the website beside its competitors, pages lists the own pages. Lab values are in the performance of the audit. If figures are missing, audit_start with action chrome_speed fetches them. competitor_pages shows no real visits but what the own crawler found on pages of the website and its competitors.',
      },
    },
    { view: { own: read, competitors: compare, pages, competitor_pages: comparedView } },
  ),
]

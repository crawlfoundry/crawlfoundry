import { reportSpans } from '@crawlfoundry/contracts/monitoring'
import type { Counts, Reading, State, Website } from './dashboard-data.ts'
import type { Label, Translate } from './messages.ts'

// The self-contained Alpenrad example mirrors the published design preview.
// Its domains, measurements and jobs are never passed to an application client.
export const samplePeriods = reportSpans
export type SamplePeriod = (typeof samplePeriods)[number]
export const scales = { 7: 0.24, 30: 1, 60: 1.96, 90: 2.9, 180: 5.7, 365: 11.2, 480: 14.6 }
const teams = ['Kettenwerk Digital', 'Nordlicht Studio', 'Atelier Grün']
type Values = [number, number | null, number, number, number]
type Example = [string, boolean, Values | null, Values | null]
const featured: Example[] = [
  ['alpenrad.de', true, [21480, 5.2, 58920, 41, 134], [14920, 6.4, 412300, 3.6, 14.2]],
  ['lastenrad-muenchen.de', true, [1860, 24.1, 5120, 38, 112], [640, 22, 31800, 2, 21.6]],
  ['alpenrad-werkstatt.de', true, null, [38, null, 2910, 1.3, 38.4]],
  ['zweirad-sommer.de', true, [5210, -14.6, 12900, 52, 91], [3180, -18.2, 148200, 2.1, 19.8]],
  ['sommer-ebikes.de', false, null, null],
  ['radhaus-lindner.de', false, [2040, -3.8, 5710, 47, 100], [1140, -2.1, 61700, 1.8, 24.3]],
  ['velo-kontor.de', true, [13950, 3.1, 39400, 36, 161], [9410, 1.2, 287400, 3.3, 11.9]],
  ['bergzeit-touren.at', false, [3420, 9.8, 9950, 44, 122], [2260, 12.7, 74100, 3, 16.4]],
  ['kettenwerk-digital.de', true, null, [112, null, 9400, 1.2, 31.7]],
]
const more = [
  'tretlager-shop.de radkultur.at velohaus.de bikecamp.ch tourenpost.de rollwerk.de',
  'sattelfest-hamburg.de nordlicht.studio hafengold.de heimat-kaffee.de nebelmeer.de foto-anker.de stadtlabor.de kieler-bucht.de lichtblick.design oeffnung.de studio-west.de welle-nord.de kartenhaus.de deckunddiele.de baltic-trips.de',
  'atelier-gruen.de krautwerk.de wurzelraum.de zweigundblatt.de feldpost.de botanika.ch gartenundmehr.de flora-shop.de baumwerkstatt.de wildkraeuter.at pappelhof.de erdeundton.de gruenwerk.de samenhaus.de freiraum.bio',
]
  .flatMap((list) => list.split(' '))
  .map<Example>((domain, i) => {
    const index = i + featured.length
    const visitors = 750 + ((index * 3171) % 14971)
    const clicks = Math.round(visitors * 0.61)
    return [
      domain,
      index % 3 === 0,
      index % 6 ? [visitors, ((index * 7) % 29) - 10, visitors * 3, 40, 132] : null,
      index % 7 ? [clicks, ((index * 4) % 21) - 8, clicks * 26, 3.8, 11 + (index % 8)] : null,
    ]
  })

export function sampleLine(index: number, change: number) {
  let seed = (199 + index) * 9301 + 49297
  let value = 80
  return Array.from({ length: 21 }, () => {
    seed = (seed * 9301 + 49297) % 233280
    value += (seed / 233280 - 0.5) * 10 + change / 5
    return Math.max(4, Math.round(value))
  })
}

function reading(values: Values | null, index: number, period: SamplePeriod): Reading | undefined {
  if (!values) return undefined
  const [first, change, second, ratio, last] = values
  const number = (v: number) => Math.round(v * scales[period])
  return {
    from: '',
    to: '',
    stale: false,
    fetchedAt: null,
    values: [number(first), number(second), ratio, last],
    change,
    lines: [sampleLine(index + 2, change ?? 0), sampleLine(index, change ?? 0)],
  }
}

export const services = ['audit', 'rankings', 'content', 'visibility', 'backlinks', 'reports'] as const
export type Service = (typeof services)[number]
export const serviceLabel = (service: Service): Label => (service === 'content' ? 'ctTitle' : service)
export const agents = [
  'dbTechnical',
  'dbRanking',
  'dbContent',
  'dbAI',
  'dbLinks',
  'dbReport',
  'dbSchedule',
] as const
const titles = ['dbRedirects', 'dbUpdate', 'dbTitles', 'dbMentions', 'dbNewLinks', 'dbMonthly'] as const
export type SampleJob = {
  site: Website
  state: State
  service: Service
  title: Label
  agent: (typeof agents)[number]
  when: string
  step?: [number, number] | undefined
}
export const sampleStates: State[] = ['blocked', 'review', 'running', 'planned', 'completed']
const order: State[] = [
  'running',
  'review',
  'planned',
  'running',
  'completed',
  'running',
  'blocked',
  'completed',
  'planned',
  'running',
  'completed',
]

export function sampleBoard(period: SamplePeriod, t: Translate) {
  const jobs: SampleJob[] = []
  const rows = [...featured, ...more].map<Website>(([domain, mine, b, g], index) => {
    const org = Math.floor(index / 15)
    const counts: Counts = {}
    const site = {
      id: domain,
      domain,
      org: String(org),
      organization: teams[org] ?? '',
      index,
      mine,
      counts,
      b: reading(b, index, period),
      g: reading(g, index, period),
    }
    const add = (
      state: State,
      id: number,
      title: Label,
      when: string,
      step?: [number, number],
      scheduled = false,
    ) => {
      const agent = scheduled ? 'dbSchedule' : agents[id]
      const service = services[id]
      if (!agent || !service) return
      counts[state] = (counts[state] ?? 0) + 1
      jobs.push({ site, state, service, title, agent, when, step })
    }
    const yesterday = t('dbYesterday')
    if (!index) {
      add('review', 2, 'dbMeta', t('dbToday', { time: '08:14' }))
      add('review', 1, 'dbTracking', t('dbToday', { time: '07:52' }))
      add('review', 0, 'dbChains', yesterday)
      add('review', 2, 'dbGuide', yesterday)
      add('blocked', 0, 'dbWeekly', t('dbToday', { time: '06:00' }))
      add('planned', 1, 'dbRefresh', t('dbTomorrow', { time: '06:00' }), undefined, true)
      add('planned', 0, 'dbWeekly', t('dbMonday'), undefined, true)
      add('planned', 5, 'dbDecember', t('dbJanuary'))
      add('running', 0, 'dbInternal', t('dbToday', { time: '08:02' }), [3, 5])
      add('running', 1, 'dbGap', t('dbToday', { time: '08:20' }), [1, 3])
      add('completed', 5, 'dbNovember', yesterday)
      add('completed', 1, 'dbUpdated', yesterday, undefined, true)
      add('completed', 2, 'dbAlt', t('dbFriday'))
      add('completed', 2, 'dbTitle', t('dbNovemberDate'))
    } else if (index % 5) {
      for (let j = 0; j <= index % 3; j++) {
        const id = (index + 2 * j) % services.length
        const title = titles[id]
        const state = order[(index * 3 + j * 5) % order.length]
        if (!state || !title) continue
        const when =
          state === 'planned'
            ? t('dbTomorrow', { time: '08:00' })
            : state === 'completed'
              ? yesterday
              : t('dbSince', { n: index + j + 3 })
        add(state, id, title, when, state === 'running' ? [(index % 4) + 1, 5] : undefined)
      }
    }
    return site
  })
  jobs.sort((a, b) => sampleStates.indexOf(a.state) - sampleStates.indexOf(b.state))
  return { rows, jobs }
}

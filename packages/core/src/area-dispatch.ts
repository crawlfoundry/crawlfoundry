import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import {
  AreaMeasurement,
  buildAreaPoints,
  areaCheckUnits,
  areaBytes,
  isBusinessSearch,
  mapsDepth,
  type AreaConfig,
  type Coordinate,
} from '@crawlfoundry/contracts/documents'
import { areaDispatch, type Database } from '@crawlfoundry/database'
import { digest } from './digest.ts'
import { ProviderError, type PartReason } from './fault.ts'
import { logError } from './log.ts'
import { units as moneyUnits } from './amount.ts'
import { mapsAnswer, mapsBody, type MapsAnswer } from './area-maps.ts'
import { areaPrice, areaUnitPrice } from './area-price.ts'
import { checkedSource, type KeywordSource } from './keyword-worker.ts'
import { collectsOnly } from './providers/dataforseo-keywords.ts'
import { mapsArea, organicArea, type AreaTicket } from './providers/dataforseo-area.ts'

type Scope = Pick<KeywordDelivery, 'workspaceId' | 'organizationId'>
type Due = Scope & { id: string }

// Retain the longest contiguous prefix that fits each point's share of
// the document. Removing an interior URL would change the following ranks.
function fit(urls: string[] | null, count: number) {
  if (!urls) return null
  let bytes = Math.floor((areaBytes - 4096) / count) - 96
  const kept = []
  for (const url of urls) {
    bytes -= Buffer.byteLength(JSON.stringify(url)) + 1
    if (bytes < 0) break
    kept.push(url)
  }
  return kept.length ? { urls: kept } : null
}

// Recreate each original tag from its immutable position, never from GET metadata.
function selection(run: string, config: AreaConfig, index: number, count: number) {
  const { language, depth } = config
  const group = Math.floor(index / count)
  const device = config.devices[group % config.devices.length]
  const phrase = config.keywords[Math.floor(group / config.devices.length)]
  if (!phrase || !device) return null
  return {
    phrase,
    device,
    target: ({ lat, lon }: { lat: number; lon: number }, i: number) => ({
      lat,
      lon,
      phrase,
      language,
      depth,
      device,
      tag: digest(JSON.stringify([run, index + i, phrase, device, lat, lon, language, depth])),
    }),
  }
}

type OrganicAnswer = { urls: string[] }
type Answer = OrganicAnswer | MapsAnswer
type Place = Coordinate | { place: number }
// Where the run asks. A search for a business asks once for a whole town.
const placesOf = (config: AreaConfig): Place[] =>
  isBusinessSearch(config)
    ? [{ place: config.place.code }]
    : buildAreaPoints(config.center, config.radiusM, config.grid)

// Maps sends the zoom that was approved, never one calculated again. A new rule
// would otherwise turn paid results into gaps.
function mapsSelection(job: areaDispatch.AreaClaim, count: number) {
  const { config, index, run, zoom } = job
  const group = selection(run, config, index, count)
  if (!group) return null
  const { phrase, device } = group
  const { language } = config
  const view = zoom?.[device]
  if (!isBusinessSearch(config) && view === undefined) return null
  const target = (place: Place, i: number) => {
    const at = 'place' in place ? place : { lat: place.lat, lon: place.lon, zoom: view }
    const tag = digest(JSON.stringify(['maps', run, index + i, phrase, device, at, language]))
    return { phrase, language, device, depth: config.depth, tag, at }
  }
  return { phrase, device, target }
}

// The points of one batch and how Crawl Foundry numbers it. Both follow from the
// stored position, so a repeated request names the same part of the run again.
function batchOf(job: areaDispatch.AreaClaim, source: KeywordSource, signal: AbortSignal) {
  const { config, index, step } = job
  const places = placesOf(config)
  const count = places.length
  const offset = index % count
  const units = areaCheckUnits(config)
  if (units !== job.units) return null
  const sent = places.slice(offset, offset + 100)
  const organic = config.surface === 'maps' ? null : selection(job.run, config, index, count)
  const maps = config.surface === 'maps' ? mapsSelection(job, count) : null
  const group = organic ?? maps
  if (!group) return null
  const targets = organic
    ? sent.flatMap((place, i) => ('lat' in place ? [organic.target(place, i)] : []))
    : sent.map((place, i) => group.target(place as Coordinate, i))
  const perGroup = Math.ceil(count / 100)
  const check = async () => !signal.aborted && step('check')
  const order = {
    operation: job.run,
    product: config.surface === 'maps' ? ('areaMaps' as const) : ('area' as const),
    part: Math.floor(index / count) * perGroup + offset / 100 + 1,
    parts: Math.ceil(units / count) * perGroup,
    totalUsd: job.maximumUsd,
    // Closing drops every answer of the order that was not collected yet.
    closes: job.phase === 'collect' && job.closable,
    // A no only counts while this pass still holds the run. A stopping worker or a
    // lost lease says nothing about the purchase.
    allowed: async () => {
      if (!signal.aborted && !collectsOnly(source) && (await step('resend'))) return true
      if (await check()) return false
      throw new ProviderError('unavailable')
    },
  }
  const { phrase, device } = group
  return {
    places,
    offset,
    units,
    targets,
    tags: targets.map((t) => t.tag),
    order,
    check,
    phrase,
    device,
  }
}

const supplier = (config: AreaConfig) => (config.surface === 'maps' ? mapsArea : organicArea)

async function sendBatch(job: areaDispatch.AreaClaim, source: KeywordSource, signal: AbortSignal) {
  const { config, step } = job
  const batch = batchOf(job, source, signal)
  // The tariff must still be the approved one before anything new goes out.
  if (!batch || areaPrice(source.rates, config, batch.units).purchase.total !== job.maximumUsd) {
    await step('stop')
    return
  }
  const { targets, tags, check, order } = batch
  let sent = false
  const intent = async () => {
    sent = !signal.aborted && (await step('intent', tags))
    return sent
  }
  const maximum = areaPrice(source.rates, config, targets.length).purchase.total
  const response = await supplier(config)
    .submit(source, targets, maximum, intent, check, order)
    .catch((error: unknown) => {
      // Once the batch counts as sent, its receipt decides, whatever went wrong.
      if (!sent) throw error
      logError('area.send_failed', error, { operationId: job.run })
      return { state: 'unknown' as const }
    })
  if (response.state === 'submitted' && (await step('accept', response.tickets))) return
  if (sent) await step('sent')
  else await step(response.state === 'refused' && response.reason !== 'busy' ? 'stop' : 'wait')
}

// What the search for a receipt says about a batch, and until when it is repeated.
const givenUp = new Set<PartReason | undefined>(['unknown', 'failed', 'charged', 'lost', 'closed'])
async function outcome(
  job: areaDispatch.OpenBatch,
  found: Awaited<ReturnType<typeof organicArea.recover>>,
) {
  if (found.state === 'unbought') return 'unbought'
  const missing =
    found.state === 'missing' ||
    found.state === 'conflict' ||
    (found.state === 'unknown' &&
      (givenUp.has(found.reason) || (found.reason === 'busy' && !(await job.step('resend')))))
  if (missing && job.aged) return 'missing'
  return job.overdue ? 'unread' : null
}

type Batch = NonNullable<ReturnType<typeof batchOf>>
// The document of a finished group. A search publishes none, its run keeps the listings.
function measurement(
  { config, domain, acceptedAt, zoom }: areaDispatch.OpenBatch,
  { places, phrase, device }: Batch,
  answers: (Answer | null)[],
) {
  if (isBusinessSearch(config)) return undefined
  const { language, engine, market, location, center, radiusM, business, grid } = config
  const points = places.flatMap((place) => ('lat' in place ? [place] : []))
  const header = {
    domain,
    phrase,
    market: { device, language, engine, market, location },
    observedAt: acceptedAt,
    source: 'Local Tracking',
    sourceVersion: '1',
    center,
    radiusM,
  }
  if (business) {
    const view = zoom?.[device]
    if (view === undefined) throw new Error('Maps zoom missing')
    const found = answers.map((answer) => (answer && 'places' in answer ? answer : null))
    return mapsBody({ ...header, business, grid, depth: mapsDepth, zoom: view }, points, found)
  }
  return AreaMeasurement.parse({
    kind: 'areaMeasurement',
    ...header,
    rivals: [],
    depth: config.depth,
    points: points.map((point, i) => {
      const answer = answers[i]
      return { ...point, urls: answer && 'urls' in answer ? answer.urls : null }
    }),
  })
}

async function collectPoint(
  config: AreaConfig,
  count: number,
  source: KeywordSource,
  target: unknown,
  ticket: AreaTicket,
  check: () => Promise<boolean>,
  order: Batch['order'],
  unitUsd: string,
) {
  if (config.surface !== 'maps') {
    const read = await organicArea.poll(source, target, ticket, check, undefined, order, unitUsd)
    return read.state === 'complete' ? { ...read, point: fit(read.value, count) } : read
  }
  const own = isBusinessSearch(config) ? undefined : config.business
  const read = await mapsArea.poll(source, target, ticket, check, undefined, order, unitUsd)
  return read.state === 'complete' ? { ...read, point: mapsAnswer(read.value, own) } : read
}

async function collectBatch(job: areaDispatch.OpenBatch, source: KeywordSource, signal: AbortSignal) {
  const { config, step, unitUsd } = job
  // A refused step leaves the batch as it is. It is tried again until it is cleared.
  const settle = async (action: 'accept' | 'wait' | 'advance' | 'skip', payload?: unknown) => {
    if (!(await step(action, payload))) await step('unfit')
  }
  const batch = batchOf(job, source, signal)
  if (
    !batch ||
    batch.offset !== job.answers.length ||
    JSON.stringify(batch.tags) !== JSON.stringify(job.tags)
  ) {
    await step('unfit')
    return
  }
  const { places, targets, check, order } = batch
  const count = places.length
  const documentOf = (points: (Answer | null)[]) => {
    const answers = [...job.answers, ...points]
    return answers.length === count ? measurement(job, batch, answers) : undefined
  }
  const { tickets } = job
  if (!tickets) {
    const found = await supplier(config).recover(source, targets, job.sentAt, check, order, {
      unitUsd,
      // Only a list read after this hour proves that a receipt is missing.
      after: job.aged ? job.sentAt + 3600000 : 0,
    })
    signal.throwIfAborted()
    if (found.state === 'submitted') {
      await settle('accept', found.tickets)
      return
    }
    const result = await outcome(job, found)
    if (result) await settle('skip', { result, body: documentOf(targets.map(() => null)) })
    else await settle('wait')
    return
  }
  const polled = targets.map((_, i) => job.polled[i] ?? null)
  // Rotate through the batch so a slow first page cannot starve the rest.
  let remaining = 25
  let next = job.pollStart
  let abandoned = false
  for (let visited = 0; visited < targets.length; visited++) {
    if (signal.aborted || remaining === 0) break
    const i = next
    next = (i + 1) % targets.length
    if (polled[i]) continue
    remaining--
    const target = targets[i]
    const ticket = tickets[i]
    if (!target || !ticket || ticket.tag !== target.tag) {
      await step('unfit')
      return
    }
    const result = await collectPoint(config, count, source, target, ticket, check, order, unitUsd)
    signal.throwIfAborted()
    if (result.state === 'complete') polled[i] = { point: result.point, confirmedUsd: result.costUsd }
    else if (job.overdue) {
      polled[i] = { point: null, confirmedUsd: null }
      abandoned = true
    }
  }
  signal.throwIfAborted()
  if (polled.some((p) => !p)) {
    await settle('wait', { polled, next, abandoned })
    return
  }
  const points = polled.map((p) => p?.point ?? null)
  // Keep the accepted POST amount as exposure until a matching GET has a
  // positive end price. A recovered pre-upgrade poll has no such proof.
  const confirmed = polled.map((p) => p?.confirmedUsd ?? null)
  const costs = confirmed.map((usd, i) => usd ?? tickets[i]?.costUsd)
  await settle('advance', { points, body: documentOf(points), costs, confirmed, abandoned })
}

export async function processAreaSchedule(
  db: Database,
  resolve: (job: Due) => Promise<KeywordSource | undefined>,
  signal: AbortSignal,
  scope?: Scope,
): Promise<void> {
  for (const target of await areaDispatch.due(db, scope)) {
    if (signal.aborted) return
    const resolved = await resolve(target)
    const source = resolved && checkedSource(resolved)
    const job = await areaDispatch.claim(db, target, source?.rates, source && collectsOnly(source))
    if (!job || !source) continue
    if (job.phase === 'send') await sendBatch(job, source, signal)
    else
      await collectBatch(job, source, signal).catch(async (error: unknown) => {
        // A stopping worker is no fault of the batch. Its lease ends by itself.
        if (signal.aborted) return
        logError('area.collect_failed', error, { operationId: job.run })
        await job.step('unfit')
      })
    return
  }
}

// One closed run. A GET can supply missing ranks or separate price evidence.
// It cannot modify the original receipt, schedule, risk budget or wallet.
export async function redeliverAreaRun(
  db: Database,
  input: KeywordDelivery,
  options: KeywordSource,
  current: () => Promise<boolean>,
  stop?: AbortSignal,
) {
  const job = KeywordDelivery.parse(input)
  const source = checkedSource(options)
  const { direct, validUntil } = source.rates
  const valid = async () =>
    !stop?.aborted && Date.now() < validUntil && (await current()) && !stop?.aborted
  if (
    !direct ||
    direct.organizationId !== job.organizationId ||
    direct.workspaceId !== job.workspaceId ||
    !(await valid())
  )
    return null
  const delivery = await areaDispatch.redelivery(db, job, source.rates)
  if (!delivery) return null
  const deadline = AbortSignal.timeout(240000)
  const { config, points, missing } = delivery
  const grid = buildAreaPoints(config.center, config.radiusM, config.grid)
  const updates: areaDispatch.RecoveredPoint[] = []
  let checked = 0
  for (const point of points) {
    if (deadline.aborted || stop?.aborted) break
    const { index, ticket, sentAt } = point
    const coordinate = grid[index % grid.length]
    const target = coordinate && selection(job.id, config, index, grid.length)?.target(coordinate, 0)
    if (!target || target.tag !== ticket.tag) continue
    const allowed = async () =>
      !deadline.aborted &&
      (await valid()) &&
      (await delivery.allowed(point)) &&
      !deadline.aborted &&
      !stop?.aborted
    const result = await organicArea.poll(
      source,
      target,
      ticket,
      allowed,
      sentAt,
      undefined,
      areaUnitPrice(source.rates, config.depth),
    )
    if (result.state !== 'complete') continue
    const usd = result.costUsd
    if (usd && point.confirmedUsd && moneyUnits(usd) !== moneyUnits(point.confirmedUsd)) continue
    checked++
    const fitted = point.priceOnly ? null : fit(result.value, grid.length)
    const price = usd && !point.confirmedUsd ? { finalUsd: usd } : null
    if (fitted || price) updates.push({ ...point, ...fitted, ...price })
  }
  if (!(await valid()) || !(await delivery.save(updates)) || !checked) return null
  const saved = updates.flatMap((p) => (p.urls ? [p.urls] : []))
  return {
    checked,
    saved: saved.length,
    partial: saved.filter((urls) => urls.length < config.depth).length,
    unavailable: missing - saved.length,
  }
}

import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import {
  AreaMeasurement,
  buildAreaPoints,
  areaCheckUnits,
  areaBytes,
  type AreaGridConfig,
} from '@crawlfoundry/contracts/documents'
import { areaDispatch, type Database } from '@crawlfoundry/database'
import { digest } from './digest.ts'
import { ProviderError } from './fault.ts'
import { units as moneyUnits } from './amount.ts'
import { areaPrice } from './area-price.ts'
import { checkedSource, type KeywordSource } from './keyword-worker.ts'
import { submitArea, recoverArea, pollArea } from './providers/dataforseo-area.ts'

type Scope = Pick<KeywordDelivery, 'workspaceId' | 'organizationId'>
type Due = Scope & { id: string }
const day = 86400000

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
function selection(run: string, config: AreaGridConfig, index: number, count: number) {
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

async function processBatch(job: areaDispatch.AreaClaim, source: KeywordSource, signal: AbortSignal) {
  const { config, domain, index, step } = job
  const { depth, language, engine, market, location, center, radiusM } = config
  const coordinates = buildAreaPoints(center, radiusM, config.grid)
  const count = coordinates.length
  const offset = index % count
  const group = selection(job.run, config, index, count)
  const units = areaCheckUnits(config)
  const approved = areaPrice(source.rates, depth, units)
  if (
    !group ||
    units !== job.units ||
    approved.purchase.total !== job.maximumUsd ||
    offset !== job.answers.length
  ) {
    await step('stop')
    return
  }
  const { phrase, device } = group
  const targets = coordinates.slice(offset, offset + 100).map(group.target)
  const tags = targets.map((t) => t.tag)
  const check = async () => !signal.aborted && step('check')
  if (job.tags && JSON.stringify(tags) !== JSON.stringify(job.tags)) {
    await step('stop')
    return
  }
  // Both numbers follow from the stored position, so a repeated request names
  // the same part of the run again.
  const perGroup = Math.ceil(count / 100)
  const order = {
    operation: job.run,
    product: 'area' as const,
    part: Math.floor(index / count) * perGroup + offset / 100 + 1,
    parts: Math.ceil(units / count) * perGroup,
    totalUsd: job.maximumUsd,
    // A no only counts while this pass still holds the run. A stopping worker or a
    // lost lease says nothing about the purchase.
    allowed: async () => {
      if (!signal.aborted && (await step('resend'))) return true
      if (await check()) return false
      throw new ProviderError('unavailable')
    },
  }
  let tickets = job.tickets
  if (!tickets) {
    const maximum = areaPrice(source.rates, depth, targets.length).purchase.total
    const response = job.sentAt
      ? await recoverArea(source, targets, job.sentAt, check, order)
      : await submitArea(
          source,
          targets,
          maximum,
          async () => !signal.aborted && step('intent', tags),
          check,
          order,
        )
    // The run ends with what earlier batches delivered. This one costs nothing.
    if (response.state === 'unbought' && (await step('unbought'))) return
    if (response.state !== 'submitted') {
      // No transport failure authorizes a second POST. A timed-out receipt
      // remains a full commitment until its actual cost can be established.
      const retry = response.state !== 'refused' || response.reason === 'busy'
      await step(retry && Date.now() - job.acceptedAt < day ? 'wait' : 'stop')
      return
    }
    tickets = response.tickets
    if (!(await step('accept', tickets))) return
  }
  const polled = targets.map((_, i) => job.polled[i] ?? null)
  // Rotate through the batch so a slow first page cannot starve the rest.
  let remaining = 25
  let next = job.pollStart
  for (let visited = 0; visited < targets.length; visited++) {
    if (signal.aborted || remaining === 0) break
    const i = next
    next = (i + 1) % targets.length
    if (polled[i]) continue
    remaining--
    const target = targets[i]
    const ticket = tickets[i]
    if (!target || !ticket || ticket.tag !== target.tag) throw new Error('Invalid area receipt')
    const result = await pollArea(source, target, ticket, check, undefined, order)
    if (result.state === 'complete')
      polled[i] = { point: fit(result.urls, count), confirmedUsd: result.costUsd }
    else if (Date.now() - (job.sentAt ?? job.acceptedAt) >= day)
      polled[i] = { point: null, confirmedUsd: null }
  }
  if (polled.some((p) => !p)) {
    await step('wait', { polled, next })
    return
  }
  const points = polled.map((p) => p?.point ?? null)
  // Keep the accepted POST amount as exposure until a matching GET has a
  // positive end price. A recovered pre-upgrade poll has no such proof.
  const confirmed = polled.map((p) => p?.confirmedUsd ?? null)
  const costs = confirmed.map((usd, i) => usd ?? tickets[i]?.costUsd)
  const answers = [...job.answers, ...points]
  const body =
    answers.length === count
      ? AreaMeasurement.parse({
          kind: 'areaMeasurement',
          domain,
          rivals: [],
          phrase,
          market: { device, language, engine, market, location },
          observedAt: job.acceptedAt,
          source: 'Local Tracking',
          sourceVersion: '1',
          center,
          radiusM,
          depth,
          points: coordinates.map((point, i) => ({ ...point, urls: answers[i]?.urls ?? null })),
        })
      : undefined
  await step('advance', { points, body, costs, confirmed })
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
    const job = await areaDispatch.claim(db, target, source?.rates)
    if (!job || !source) continue
    await processBatch(job, source, signal)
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
    const result = await pollArea(source, target, ticket, allowed, sentAt)
    if (result.state !== 'complete') continue
    const usd = result.costUsd
    if (usd && point.confirmedUsd && moneyUnits(usd) !== moneyUnits(point.confirmedUsd)) continue
    checked++
    const fitted = point.priceOnly ? null : fit(result.urls, grid.length)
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

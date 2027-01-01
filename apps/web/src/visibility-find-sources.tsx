import { Button, Notice } from '@crawlfoundry/ui'
import type { Site } from '@crawlfoundry/contracts/access'
import type { Directory } from '@crawlfoundry/contracts/organization'
import {
  runLimits,
  type DiscoveryPreview,
  type QuoteDiscovery,
  type RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { missingSource } from './api.ts'
import { usePage } from './context.ts'
import { defaultModels, questionsRequest, type Purchases } from './keyword-discovery-buy.tsx'
import {
  isCollecting,
  useModels,
  usePrice,
  withoutModels,
  type Discovery,
} from './keyword-discovery-data.ts'
import { active, reasonOf } from './keyword-discovery-result.ts'
import { sourceIcon } from './keyword-discovery-view.ts'
import { euro } from './order-money.tsx'
import { Delivered, OnItsWay, SourceTile, type Tile } from './source-tile.tsx'
import { AnswersTile } from './visibility-find-answers.tsx'
import { useFreeCount, type Found } from './visibility-find-data.ts'
import { withoutNumbers, wordings } from './visibility-find-rows.ts'

// Without a selection the models are asked about this many of the strongest questions.
const askedAlone = 3

const askedOf = (picked: readonly string[], found: Found | undefined) =>
  picked.length
    ? picked.slice(0, runLimits.selection)
    : (found?.rows ?? []).slice(0, askedAlone).map((row) => row.key)
// The organization of the website buys the questions of AI answers, so they open for everybody in
// it. Without the right to buy the tile only stands for what is here.
function answersFrom(
  directory: Directory | undefined,
  { organizationId }: Pick<Site, 'organizationId'>,
  { sources }: RunSummary,
  buys: boolean,
) {
  const here = sources.some((one) => one.source === 'ai_answers' && one.state === 'done')
  return here || buys
    ? directory?.organizations.find((one) => one.organizationId === organizationId)
    : undefined
}

// Where the questions come from. The first source is free and starts by itself, every other one is
// bought on its own. A source this server cannot deliver is left out.
export function FindSources({
  discovery,
  run,
  purchases,
  found,
  picked,
  searches,
}: {
  discovery: Discovery
  run: RunSummary
  purchases: Purchases
  found: Found | undefined
  picked: readonly string[]
  // Opens what the models searched for.
  searches: () => void
}) {
  const { t, locale, site, data } = usePage()
  const write = site.canStart
  const free = useFreeCount(discovery, run)
  const collecting = isCollecting(run)

  const google = usePrice(discovery, run, write ? questionsRequest : undefined)
  const all = found ? wordings(found.rows) : []
  const open = found ? withoutNumbers(found.rows) : []
  const numbers: QuoteDiscovery | undefined =
    write && open.length ? { kind: 'metrics', keys: open.slice(0, runLimits.selection) } : undefined
  const metrics = usePrice(discovery, run, numbers)
  const models = useModels(discovery, write)
  const asked = askedOf(picked, found)
  const chosen = defaultModels(models.data?.models ?? [])
  const fanout = usePrice(
    discovery,
    run,
    write && chosen.length
      ? { ...{ kind: 'fanout', scope: 'compact', models: chosen }, ...(asked.length && { keys: asked }) }
      : undefined,
  )
  const unset = missingSource(google.error) || missingSource(metrics.error)

  const busy = <OnItsWay />
  const price = (preview: DiscoveryPreview | undefined) =>
    !preview
      ? t('kdPriceLater')
      : preview.maximumCents
        ? t('ppAtMostPrice', { price: euro(preview.maximumCents, locale) })
        : t('vsFree')

  function googleTile(): Tile {
    const tile = { id: 'google', icon: sourceIcon.related, title: t('kdGoogleQuestions') } as const
    const orders = purchases.orders.filter((order) => order.googleQuestions)
    const [last] = orders
    if (!google.data?.comparison && ((last && active(last)) || google.data?.blocked === 'pending'))
      return { ...tile, text: t('kfGoogleText'), figure: busy, look: 'busy' }
    const delivered = orders.reduce((sum, order) => sum + order.found, 0)
    const answered = orders.some(({ state }) => state === 'completed' || state === 'partial')
    // A new request within the time of free reuse would bring the same questions.
    if (answered && !google.data?.purchased && !google.data?.comparison)
      return {
        ...tile,
        text: t(delivered ? 'kfGoogleText' : 'kfGoogleNone'),
        figure: <Delivered count={delivered} />,
        look: 'here',
      }
    const failed = !answered && last ? reasonOf(last, { t, locale }) : undefined
    return {
      ...tile,
      text: failed ?? t('kfGoogleText'),
      figure: price(google.data),
      price: google.data?.maximumCents,
      look: 'next',
      run: () => purchases.start(questionsRequest, google.data),
    }
  }
  function numbersTile(next: boolean): Tile {
    const tile = { id: 'numbers', icon: 'chart', title: t('kfNumbers') } as const
    const running = purchases.orders.some((order) => order.kind === 'metrics' && active(order))
    const text = t('kfNumbersText', { count: open.length || all.length })
    if (running || metrics.data?.blocked === 'pending')
      return { ...tile, text, figure: busy, look: 'busy' }
    if (!numbers)
      return all.length
        ? {
            ...{ ...tile, text: t('kfNumbersAll'), look: 'here' },
            figure: <Delivered count={all.length} checked />,
          }
        : { ...tile, text, figure: t('kdPriceLater') }
    return {
      ...tile,
      text,
      figure: price(metrics.data),
      price: metrics.data?.maximumCents,
      ...(next && { look: 'next' }),
      run: () => purchases.start(numbers, metrics.data, Math.max(0, open.length - runLimits.selection)),
    }
  }
  function modelsTile(): Tile {
    const tile = { id: 'models', icon: 'bot', title: t('kdAi') } as const
    const orders = purchases.orders.filter((order) => order.kind === 'fanout')
    if (orders.some(active)) return { ...tile, text: t('kfModelsHere'), figure: busy, look: 'busy' }
    const delivered = orders.reduce((sum, order) => sum + order.found, 0)
    if (delivered && !picked.length)
      return {
        ...{ ...tile, text: t('kfModelsHere'), look: 'here' },
        figure: <Delivered count={delivered} />,
        run: searches,
      }
    return {
      ...tile,
      text: t('kfModelsText', { count: asked.length }),
      figure: price(fanout.data),
      run: () => purchases.start({ kind: 'fanout', ...(asked.length && { keys: asked }) }),
    }
  }

  const tiles: Tile[] = [
    {
      ...{ id: 'free', icon: 'globe', title: t('kdFree'), text: t('kfFreeText') },
      ...(collecting || free === undefined
        ? { figure: busy, look: 'busy' }
        : { figure: <Delivered count={free} />, look: 'here' }),
    },
  ]
  const bought = (kind: 'related' | 'metrics' | 'fanout') =>
    purchases.orders.some(
      (order) => order.kind === kind && (kind !== 'related' || order.googleQuestions),
    )
  const offered = google.data?.blocked !== 'unavailable'
  if (bought('related') || (write && !missingSource(google.error) && offered)) tiles.push(googleTile())
  if (write && !missingSource(metrics.error) && metrics.data?.blocked !== 'unavailable')
    tiles.push(numbersTile(!offered || (tiles[1]?.look === 'here' && open.length > 0)))
  if (
    bought('fanout') ||
    (write && !models.isError && !withoutModels(models.data) && !missingSource(fanout.error))
  )
    tiles.push(modelsTile())
  const answers = answersFrom(data.directory, site, run, write && !unset)
  // One tile alone is no choice.
  if (tiles.length < 2 && !unset && !answers) return null
  const ready = write && run.state === 'ready'
  return (
    <div className="kf-sources">
      {tiles.map((tile) => (
        <SourceTile
          key={tile.id}
          tile={ready ? tile : { ...tile, run: undefined }}
          disabled={purchases.busy}
        />
      ))}
      {answers && (
        <AnswersTile discovery={discovery} run={run} team={answers} disabled={purchases.busy} />
      )}
      {unset && (
        <Notice
          tone="blue"
          icon="plug"
          title={t('kfSetup')}
          action={<Button onClick={purchases.setup}>{t('kdSetupShort')}</Button>}
        />
      )}
    </div>
  )
}

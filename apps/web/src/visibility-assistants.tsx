import { useEffect, useState } from 'react'
import { Button, Check, CheckTile, Dialog, Icon } from '@crawlfoundry/ui'
import { useQueryClient } from '@tanstack/react-query'
import {
  answerRounding,
  visibilityRunCents,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import type { useDefaults } from './visibility-measured.ts'
import { BuyButton, measureOrder, useBuy, usualPrice } from './visibility-buy.tsx'
import { gaps, nameOf } from './visibility-parts.tsx'

const equal = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id))

// The assistants a website is measured with. A click shows at once and is stored for the website,
// several clicks in a row are sent together.
export function useAssistants(defaults: ReturnType<typeof useDefaults>) {
  const { client, site, generation } = usePage()
  const queries = useQueryClient()
  const { run, pending, error, problem } = useCommand('assistants')
  const [wish, set] = useState<VisibilityProvider[]>()
  const [kept, keep] = useState<VisibilityProvider[]>()
  const stored = kept ?? defaults.data?.providers
  const chosen = wish ?? stored ?? []
  // One always stays, else there is nothing to measure.
  const choose = (next: VisibilityProvider[]) => {
    if (next.length) set(next)
  }
  useEffect(() => {
    if (!wish || pending || error || (stored && equal(wish, stored))) return
    const timer = setTimeout(
      () =>
        run(
          () => client.assistantDefaults({ providers: wish }),
          ({ providers }) => {
            keep(providers)
            queries
              .invalidateQueries({
                queryKey: ['feature', generation, site.workspaceId],
                predicate: ({ queryKey }) => queryKey.includes('visibility-defaults'),
              })
              .catch(() => undefined)
          },
        ),
      400,
    )
    return () => clearTimeout(timer)
  })
  return {
    chosen,
    choose,
    toggle: (provider: VisibilityProvider) =>
      choose(chosen.includes(provider) ? chosen.filter((id) => id !== provider) : [...chosen, provider]),
    problem,
  }
}
export type Assistants = ReturnType<typeof useAssistants>

export const nameShort = (provider: VisibilityProvider) =>
  nameOf(provider).replace(/^Google (?=AI )/, '')
// As many tiles in a row as leave no gap in the last one.
const columnsOf = (count: number) =>
  count < 4 ? count : ([5, 4, 3].find((columns) => count % columns === 0) ?? 4)

// Who answers: some, one alone or all of them, each with its usual price.
export function AssistantList({
  page,
  assistants: { chosen, choose, toggle, problem },
  questions,
}: {
  page: VisibilitySchedulePage
  assistants: Assistants
  // How many are asked, so the prices say what this purchase usually costs.
  questions: number
}) {
  const { t, locale } = usePage()
  const last = page.runs.find((run) => run.status !== 'running')
  const isLocked = (provider: VisibilityProvider) => page.locked.some((app) => app === provider)
  const usable = page.offers.map(({ provider }) => provider).filter((provider) => !isLocked(provider))
  const on = usable.filter((provider) => chosen.includes(provider))
  const all = on.length === usable.length
  const [first] = usable
  return (
    <>
      {first && usable.length > 1 && (
        <div className="kv-every">
          <Check
            label={t('kvAll')}
            checked={all}
            mixed={on.length > 0}
            disabled={!page.canBuy}
            change={() => choose(all ? [first] : usable)}
          />
          <span className="sub">{usualPrice(page, usable, questions, t, locale)}</span>
        </div>
      )}
      <ul
        className="kv-tiles"
        aria-label={t('kvAssistants')}
        data-columns={columnsOf(page.offers.length)}
      >
        {page.offers.map(({ provider, model, webSearch }) => {
          const locked = isLocked(provider)
          const reason = last?.lines.find((line) => line.provider === provider && line.missing)?.reason
          const checked = on.includes(provider)
          const alone = checked && on.length === 1
          const only = t('kvOnlyOne', { name: nameOf(provider) })
          return (
            <li key={provider} data-locked={locked || undefined}>
              <CheckTile
                name={nameOf(provider)}
                short={nameShort(provider)}
                price={usualPrice(page, [provider], questions, t, locale)}
                hint={
                  locked ? t('vsAppLocked') : model + (webSearch ? '' : ' · ' + t('visWebSearchOff'))
                }
                checked={checked}
                disabled={locked || !page.canBuy || alone}
                change={() => toggle(provider)}
              />
              {reason && !locked && (
                <span className="kv-warn" title={t(gaps[reason])}>
                  <Icon name="warning" />
                  <span className="sr">{t(gaps[reason])}</span>
                </span>
              )}
              {!locked && usable.length > 1 && (
                <Button
                  variant="link"
                  aria-label={only}
                  title={only}
                  aria-pressed={alone}
                  disabled={!page.canBuy}
                  onClick={() => choose([provider])}
                >
                  {t('kvOnly')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {!page.offers.length && <p className="sub">{t('vsNoOffers')}</p>}
      {problem}
    </>
  )
}

// The one assistant whose dearest answer alone makes most of the maximum, and what the others cost
// at most. Same rule as the quote of the server (core/visibility-quote.ts). Where the price of the
// server says something else, nothing is offered.
function lighter(
  page: VisibilitySchedulePage,
  providers: readonly VisibilityProvider[],
  quoted: number | undefined,
) {
  const most = (lines: typeof page.offers) =>
    visibilityRunCents(lines, page.questions.length).advised + answerRounding(lines)
  const [dearest, next, ...others] = page.offers
    .filter(({ provider }) => providers.includes(provider))
    .toSorted((a, b) => b.maximumMicros - a.maximumMicros)
  if (!dearest || !next || dearest.maximumMicros < 2 * next.maximumMicros) return
  const rest = [next, ...others]
  const whole = most([dearest, ...rest])
  const cents = most(rest)
  if ((quoted !== undefined && quoted !== whole) || !cents || cents > whole * 0.6) return
  return { without: dearest.provider, providers: rest.map(({ provider }) => provider), cents }
}

// The one way to a measurement of all questions: who answers, what it costs and the click that buys.
export function MeasureWindow({
  page,
  assistants,
  close,
}: {
  page: VisibilitySchedulePage
  assistants: Assistants
  close: () => void
}) {
  const { t, locale } = usePage()
  const order = measureOrder(page, assistants.chosen)
  const buying = useBuy(page, [order], close, true, true)
  const count = page.questions.length
  const less = lighter(page, order.providers, buying.cents)
  return (
    <Dialog
      title={t('kvMeasureTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!buying.pending) close()
      }}
      dismissible
      settled
    >
      {buying.trouble ?? (
        <div className="kd-buy">
          <div className="kd-buy-body" inert={buying.pending}>
            <AssistantList page={page} assistants={assistants} questions={count} />
          </div>
          <div className="actions kv-pane-foot">
            <div className="kv-sum">
              <strong>
                {t('kvAskCount', { count })}
                {order.providers.length > 0 &&
                  ', ' + usualPrice(page, order.providers, count, t, locale)}
              </strong>
              {buying.refusal ? (
                <span role="alert" className="kv-bad">
                  {buying.refusal}
                </span>
              ) : less ? (
                <Button
                  variant="link"
                  disabled={buying.pending}
                  onClick={() => assistants.choose(less.providers)}
                >
                  {t('kvWithoutOne', {
                    name: nameOf(less.without),
                    amount: euro(less.cents, locale),
                  })}
                </Button>
              ) : (
                <span className="sub">{t('kvAssistantsNote')}</span>
              )}
            </div>
            <BuyButton
              buying={buying}
              label={t('kvMeasure')}
              sentence
              room={[t('kvMeasureFor', { amount: euro(88888, locale) })]}
            />
          </div>
        </div>
      )}
    </Dialog>
  )
}

import { useEffect, useState } from 'react'
import { Button, Check, Dialog, Icon } from '@crawlfoundry/ui'
import { useQueryClient } from '@tanstack/react-query'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import type { useDefaults } from './visibility-measured.ts'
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
    // One always stays, else there is nothing to measure.
    toggle: (provider: VisibilityProvider) => {
      const next = chosen.includes(provider)
        ? chosen.filter((id) => id !== provider)
        : [...chosen, provider]
      if (next.length) set(next)
    },
    problem,
  }
}
export type Assistants = ReturnType<typeof useAssistants>

export function AssistantList({
  page,
  assistants,
}: {
  page: VisibilitySchedulePage
  assistants: Assistants
}) {
  const { t, locale } = usePage()
  const last = page.runs.find((run) => run.status !== 'running')
  return (
    <>
      <ul className="kv-pick" aria-label={t('kvAssistants')}>
        {page.offers.map(({ provider, model, maximumMicros, webSearch }) => {
          const locked = page.locked.some((app) => app === provider)
          const reason = last?.lines.find((line) => line.provider === provider && line.missing)?.reason
          const on = assistants.chosen.includes(provider) && !locked
          return (
            <li key={provider}>
              <Check
                label={nameOf(provider)}
                note={
                  locked ? t('vsAppLocked') : model + (webSearch ? '' : ' · ' + t('visWebSearchOff'))
                }
                checked={on}
                disabled={locked || !page.canBuy || (on && assistants.chosen.length === 1)}
                change={() => assistants.toggle(provider)}
              />
              {reason && !locked && (
                <span className="kv-warn" title={t(gaps[reason])}>
                  <Icon name="warning" />
                  <span className="sr">{t(gaps[reason])}</span>
                </span>
              )}
              <span className="sub">
                {maximumMicros
                  ? t('kvPerAnswer', {
                      price:
                        (maximumMicros / 10_000).toLocaleString(locale, { maximumFractionDigits: 2 }) +
                        ' ct',
                    })
                  : t('vsFree')}
              </span>
            </li>
          )
        })}
      </ul>
      {!page.offers.length && <p className="sub">{t('vsNoOffers')}</p>}
      {assistants.problem}
    </>
  )
}

export function AssistantsWindow({
  page,
  assistants,
  cents,
  close,
}: {
  page: VisibilitySchedulePage
  assistants: Assistants
  // The most that one measurement of all questions costs with this choice.
  cents: number | undefined
  close: () => void
}) {
  const { t, locale } = usePage()
  const count = page.questions.length
  return (
    <Dialog title={t('kvAssistants')} closeLabel={t('close')} close={close} dismissible settled>
      <div className="stack compact">
        <p className="sub">{t('kvAssistantsNote')}</p>
        <AssistantList page={page} assistants={assistants} />
        <div className="kv-pane-foot">
          <span className="sub">
            {count > 0 && !!cents && t('kvOneRun', { count, amount: euro(cents, locale) })}
          </span>
          <Button variant="primary" onClick={close}>
            {t('kvDone')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

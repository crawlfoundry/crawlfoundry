import { Button, Notice, Switch } from '@crawlfoundry/ui'
import { ServicesPicture, SetupServices, type PictureService } from '@crawlfoundry/ui/setup'
import { useState } from 'react'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { Stage, useFlow } from './first-setup-stage.tsx'
import type { Label } from './messages.ts'
import { pictureWords } from './setup-picture-words.ts'
import { serviceNames, servicesInOrder, serviceState, type ServiceName } from './setup-services.ts'

export function ServicesPage() {
  const { t } = useSessionPage()
  const { setup } = useFlow()
  const { services: query } = setup
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  const run = (work: Promise<unknown>) => {
    setBusy(true)
    setFailed(undefined)
    work.catch((e: unknown) => setFailed(errorLabel(e))).finally(() => setBusy(false))
  }
  const again = () => run(query.refetch())
  const { data } = query
  const shown = servicesInOrder.map((id) => ({
    id,
    ...(data
      ? serviceState(id, data[id])
      : { state: query.isError ? ('bad' as const) : ('wait' as const), text: 'fsSilent' as const }),
  }))
  const bad = shown.filter(({ state }) => state === 'bad').length
  const trouble = bad > 0
  const suggests = data?.suggestions.reason !== 'disabled' && data?.suggestions.reason !== 'missing'
  const light = (id: ServiceName): PictureService => {
    const state = shown.find((entry) => entry.id === id)?.state
    return state === 'bad' ? 'bad' : state === 'off' ? 'off' : 'ok'
  }
  return (
    <Stage
      title={t(bad > 1 ? 'fsServicesFew' : trouble ? 'fsServicesPartly' : 'fsServicesTitle')}
      why={t(
        !data && query.isError ? 'fsServicesUnread' : trouble ? 'fsServicesPartlyWhy' : 'fsServicesWhy',
      )}
      picture={
        <ServicesPicture
          words={pictureWords(t)}
          crawls={light('crawls')}
          suggestions={light('suggestions')}
          backup={light('backup')}
          worker={light('worker')}
        />
      }
    >
      <SetupServices
        busy={busy || query.isPending}
        rows={shown.map(({ id, state, text }) => ({
          id,
          state,
          title: t(serviceNames[id]),
          text: query.isPending ? t('loading') : t(text),
          end:
            id === 'suggestions' && data ? (
              <Switch
                id="setup-suggestions"
                label={t('fsSuggest')}
                on={suggests}
                disabled={busy}
                change={() => run(setup.suggest(!suggests))}
              />
            ) : (
              state === 'bad' && (
                <Button
                  disabled={busy}
                  aria-label={t(serviceNames[id]) + ': ' + t('fsAgain')}
                  onClick={again}
                >
                  {t('fsAgain')}
                </Button>
              )
            ),
        }))}
      />
      {failed && <Notice alert tone="red" title={t(failed)} />}
    </Stage>
  )
}

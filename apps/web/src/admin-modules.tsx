import { useState } from 'react'
import { Feature, type Modules, type Toggle } from '@crawlfoundry/contracts/modules'
import { Button, Dialog } from '@crawlfoundry/ui'
import { Fold, Row } from './admin-parts.tsx'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'

// The modules of the installation are read through the open website.
export function AdminModules() {
  const { client } = usePage()
  const { data: loaded } = useSiteQuery(['modules'], client.modules)
  // The answer of a change stands in until the list has loaded again.
  const [answer, keep] = useState<Modules>()
  const newer = answer && loaded && answer.installationVersion > loaded.installationVersion
  const data = newer ? answer : loaded
  return data?.operator ? <Selection data={data} keep={keep} /> : null
}

function Selection({ data, keep }: { data: Modules; keep: (answer: Modules) => void }) {
  const { t, client, feed } = usePage()
  const { run, pending, problem } = useCommand()
  const [request, select] = useState<Toggle | null>(null)
  const active = (feature: Feature) => data.installation.includes(feature)
  const all = data.available ?? Feature.options
  return (
    <>
      <Fold
        top={t('adModules')}
        sub={t('adModulesText')}
        end={t('adModulesOf', { count: all.filter(active).length, all: all.length })}
      >
        <ul className="ad-rows">
          {all.map((feature) => (
            <Row key={feature} top={t(feature)}>
              <Button
                aria-label={t(active(feature) ? 'disableModule' : 'enableModule') + ': ' + t(feature)}
                onClick={() =>
                  select({
                    feature,
                    enabled: !active(feature),
                    level: 'installation',
                    version: data.installationVersion,
                  })
                }
              >
                {t(active(feature) ? 'disableModule' : 'enableModule')}
              </Button>
            </Row>
          ))}
        </ul>
      </Fold>
      {request && (
        <Dialog close={() => select(null)} closeLabel={t('close')} title={t(request.feature)}>
          <div className="stack">
            <p>{t('moduleConfirm', { scope: t('moduleConfirmGlobal') })}</p>
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => select(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                icon={pending ? 'loading' : undefined}
                disabled={pending}
                onClick={() =>
                  run(
                    () => feed.own(() => client.toggleModule(request)),
                    (saved) => {
                      keep(saved)
                      select(null)
                    },
                  )
                }
              >
                {t(request.enabled ? 'enableModule' : 'disableModule')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

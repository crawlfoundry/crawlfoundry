import { useState } from 'react'
import { Feature, type Modules, type Toggle } from '@crawlfoundry/contracts/modules'
import { Button, Badge, Dialog, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery, ResultPanel } from './feature-state.tsx'

function Selection({ data, level }: { data: Modules; level: Toggle['level'] }) {
  const { t, client, site } = usePage(),
    { run, pending, problem } = useCommand()
  const [request, select] = useState<Toggle | null>(null)
  const global = level === 'installation'
  const version = global ? data.installationVersion : data.organizationVersion
  const title = t(global ? 'moduleGlobalName' : 'moduleLocal')
  const { installation } = data
  return (
    <Panel title={title}>
      <div className="feature-pad stack">
        <p>{t(global ? 'moduleGlobal' : 'moduleSettings')}</p>
        {(
          data.available ??
          Feature.options.filter(
            (f) => data.installation.includes(f) || data.organization.includes(f) || f === 'keywords',
          )
        ).map((feature) => {
          const active = data[level].includes(feature)
          return (
            <div key={feature} className="feature-row split">
              <strong>{t(feature)}</strong>
              {!global && !installation.includes(feature) ? (
                <Badge tone="amber">{t('moduleBlocked')}</Badge>
              ) : (
                <Button
                  disabled={pending}
                  onClick={() => select({ feature, enabled: !active, level, version })}
                >
                  {t(active ? 'disableModule' : 'enableModule')}
                </Button>
              )}
            </div>
          )
        })}
        {request && (
          <Dialog close={() => select(null)} closeLabel={t('close')} title={t(request.feature)}>
            <div className="stack">
              <p>
                {t('moduleConfirm', { scope: global ? t('moduleConfirmGlobal') : site.organization })}
              </p>
              {problem}
              <div className="actions end">
                <Button disabled={pending} onClick={() => select(null)}>
                  {t('cancel')}
                </Button>
                <Button
                  variant="primary"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => client.toggleModule(request),
                      () => select(null),
                    )
                  }
                >
                  {t(request.enabled ? 'enableModule' : 'disableModule')}
                </Button>
              </div>
            </div>
          </Dialog>
        )}
      </div>
    </Panel>
  )
}
export function ModuleSettings() {
  const { client } = usePage()
  const query = useSiteQuery(['modules'], client.modules)
  return (
    <ResultPanel query={query}>
      {(data) => (
        <>
          {data.owner && <Selection data={data} level="organization" />}
          {data.operator && <Selection data={data} level="installation" />}
        </>
      )}
    </ResultPanel>
  )
}

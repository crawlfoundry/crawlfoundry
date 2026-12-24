import { useState } from 'react'
import { Feature, type Modules, type Toggle } from '@crawlfoundry/contracts/modules'
import { Button, Badge, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery, ResultPanel } from './feature-state.tsx'

// `content` names the skip link of the page, so the module uses the title of its area.
const moduleName = (feature: Feature) => (feature === 'content' ? 'ctTitle' : feature)

function Selection({ data }: { data: Modules }) {
  const { t, client, site } = usePage(),
    { run, pending, problem } = useCommand()
  const [request, select] = useState<Toggle | null>(null)
  const { installation } = data
  return (
    <Panel title={t('moduleLocal')}>
      <div className="feature-pad stack">
        <p>{t('moduleSettings')}</p>
        {(
          data.available ??
          Feature.options.filter(
            (f) => data.installation.includes(f) || data.organization.includes(f) || f === 'keywords',
          )
        ).map((feature) => {
          const active = data.organization.includes(feature)
          return (
            <div key={feature} className="feature-row split">
              <strong>{t(moduleName(feature))}</strong>
              {!installation.includes(feature) ? (
                <Badge tone="amber">{t('moduleBlocked')}</Badge>
              ) : (
                <Button
                  disabled={pending}
                  onClick={() =>
                    select({
                      feature,
                      enabled: !active,
                      level: 'organization',
                      version: data.organizationVersion,
                    })
                  }
                >
                  {t(active ? 'disableModule' : 'enableModule')}
                </Button>
              )}
            </div>
          )
        })}
        {request && (
          <Dialog
            close={() => select(null)}
            closeLabel={t('close')}
            title={t(moduleName(request.feature))}
          >
            <div className="stack">
              <p>{t('moduleConfirm', { scope: site.organization })}</p>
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
// The modules of the whole installation are set in the admin area.
export function ModuleSettings() {
  const { client, t } = usePage()
  const query = useSiteQuery(['modules'], client.modules)
  return (
    <ResultPanel query={query}>
      {(data) => (data.owner ? <Selection data={data} /> : <Notice title={t('notAvailable')} />)}
    </ResultPanel>
  )
}

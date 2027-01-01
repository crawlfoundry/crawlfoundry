import { useEffect } from 'react'
import type { Site } from '@crawlfoundry/contracts/access'
import { Button, Loading, Panel } from '@crawlfoundry/ui'
import { AiCard, AiWindow } from './ai-connect.tsx'
import { useAiControl } from './ai-connect-control.ts'
import { connectedAny } from './ai-connect-state.ts'
import { useAi } from './ai-display.ts'
import { useReturnWithout } from './ai-return.ts'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'

// The own AI among the personal settings, with the same card as in the chat.
export function OwnAi() {
  const { t, data, site } = useSessionPage()
  const at = site ?? data.sites[0]
  const ai = useAi()
  useReturnWithout(ai)
  // The switch for all of it stands right above and says that the connections stay.
  if (!ai) return null
  if (at) return <Connection site={at} />
  return (
    <Panel title={t('myTitle')} className="account-panel">
      <div className="setting-item">
        <span className="sub">{t('myNoSite')}</span>
      </div>
    </Panel>
  )
}

function Connection({ site }: { site: Site }) {
  const { t } = useSessionPage()
  const control = useAiControl(site, true, undefined, true)
  const { view, error, open, show, reload } = control
  const any = !!view && connectedAny(view)
  // The window of the first time stays until it is closed, then the card takes over.
  useEffect(() => {
    if (any && !open) show('card')
    if (!any && open === 'card') show(undefined)
  }, [any, open])
  return (
    <>
      <Panel title={t('myTitle')} className="account-panel ai-account">
        <div className="setting-item">
          <span className="sub">{t('myAccount')}</span>
          {view && !any && (
            <Button variant="primary" icon="plug" onClick={() => show('window')}>
              {t('myConnect')}
            </Button>
          )}
        </div>
        {any ? (
          <AiCard control={control} />
        ) : view ? null : error ? (
          <LoadProblem error={error} retry={() => void reload().catch(() => undefined)} />
        ) : (
          <Loading label={t('loading')} />
        )}
      </Panel>
      {open === 'window' && <AiWindow control={control} close={() => show(undefined)} />}
    </>
  )
}

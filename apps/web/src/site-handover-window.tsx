import { useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { announce } from './closure-api.ts'
import { useSessionPage } from './context.ts'
import { handoverLink } from './handover-link.ts'
import { SiteDialog, takers } from './new-site.tsx'
import { arrivedSite } from './site-handover-arrival.ts'

// An opened link of a handover, on whatever page the person lands.
export function HandoverWindow() {
  const page = useSessionPage()
  const { t, data, go } = page
  const version = useSyncExternalStore(handoverLink.subscribe, handoverLink.getVersion)
  const [open, show] = useState<{ code: string; version: number }>()
  useEffect(() => {
    const code = handoverLink.take()
    if (code !== undefined) show({ code, version })
  }, [version])
  // The website arrives when the other side confirms. The page has just loaded again then.
  const { sites } = data
  useEffect(() => {
    const site = arrivedSite(sites)
    if (site)
      announce({
        text: t('hoArrived', { domain: site.domain, organization: site.organization }),
        site: site.workspaceId,
      })
  }, [sites, t])
  if (!open) return null
  const close = () => show(undefined)
  if (takers(page).length)
    return (
      <SiteDialog
        key={open.version}
        page={page}
        organizationId={page.site?.organizationId}
        code={open.code}
        close={close}
      />
    )
  return (
    <Dialog title={t('hoTake')} close={close} closeLabel={t('close')} settled>
      <Notice
        icon="user"
        title={t('hoNobody')}
        description={t('hoNobodyText')}
        action={
          data.directory?.canCreate && (
            <Button
              variant="primary"
              onClick={() => {
                close()
                go('/organisation/neu')
              }}
            >
              {t('orgNew')}
            </Button>
          )
        }
      />
    </Dialog>
  )
}

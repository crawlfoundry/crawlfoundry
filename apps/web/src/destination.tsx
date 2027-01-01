import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Feature } from '@crawlfoundry/contracts/modules'
import { useState, type ReactNode } from 'react'
import { Dialog, Select, Notice } from '@crawlfoundry/ui'
import { useCommand } from './feature-state.tsx'
import { PageContext, usePage, useSessionPage } from './context.ts'
import { workspaceApi } from './api.ts'

/** Only mount a website form after an explicit selection. Never substitute
 * a newly available site if that selection has become inaccessible. */
export function SelectedWebsite({ site, children }: { site: WorkspaceOverview; children: ReactNode }) {
  const page = useSessionPage()
  const current = page.data.sites.find(
    (s) => s.workspaceId === site.workspaceId && s.accessRevision === site.accessRevision,
  )
  const [filterText, setFilterText] = useState('')
  if (!current) return <Notice icon="shield" title={page.t('notAvailable')} />
  return (
    <PageContext.Provider
      key={[current.workspaceId, current.accessRevision].join('/')}
      value={{
        ...page,
        site: current,
        filterText,
        setFilterText,
        client: workspaceApi(page.data.identity.session, current),
      }}
    >
      {children}
    </PageContext.Provider>
  )
}

export function Destination({
  feature,
  sites,
  title,
  close,
  children,
}: {
  feature: Feature
  sites?: WorkspaceOverview[]
  title: string
  close: () => void
  children: (site: WorkspaceOverview, action: ReturnType<typeof useCommand>) => ReactNode
}) {
  const { data, t } = usePage()
  const action = useCommand()
  const [chosen, setChosen] = useState('')
  const available = data.sites.filter(
    (site) =>
      site.canStart &&
      site.modules?.includes(feature) &&
      (!sites ||
        sites.some(
          (row) => row.workspaceId === site.workspaceId && row.accessRevision === site.accessRevision,
        )),
  )
  const target = available.find((s) => s.workspaceId === chosen)
  return (
    <Dialog
      title={title}
      close={() => {
        if (!action.pending) close()
      }}
      closeLabel={t('close')}
    >
      <div className="stack">
        {available.length ? (
          <div className="stack compact">
            <strong>{t('docChooseScope')}</strong>
            <Select
              label={t('docChooseWebsite')}
              value={chosen}
              disabled={action.pending || action.retryable}
              change={(value) => {
                action.clear()
                setChosen(value)
              }}
              options={[
                { value: '', label: t('docChooseWebsite') },
                ...available.map((s) => ({
                  value: s.workspaceId,
                  label: s.organization + ' · ' + s.domain,
                })),
              ]}
            />
          </div>
        ) : (
          <Notice title={t('docNoAccess')} />
        )}
        {target && <div key={target.workspaceId}>{children(target, action)}</div>}
      </div>
    </Dialog>
  )
}

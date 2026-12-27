import type { ReactNode } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { workspaceApi } from './api.ts'
import { PageContext, usePage } from './context.ts'

// A window for one website, opened from a page that shows others too.
export function InSite({ site, children }: { site: WorkspaceOverview; children: ReactNode }) {
  const page = usePage()
  return (
    <PageContext.Provider
      value={{ ...page, site, client: workspaceApi(page.data.identity.session, site) }}
    >
      {children}
    </PageContext.Provider>
  )
}

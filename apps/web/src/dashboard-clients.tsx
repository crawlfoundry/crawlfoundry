import { Button } from '@crawlfoundry/ui'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { useSessionPage } from './context.ts'
import { useEditor } from './customers-dialog.tsx'
import { websites } from './customers-data.ts'
import type { Block } from './dashboard-blocks.ts'
import { useClientsPage } from './organization-views.ts'

// The step a block of the dashboard offers in its head.
export function BlockAction({ lead }: { lead: NonNullable<Block['lead']> }) {
  const { t } = useSessionPage()
  const page = useClientsPage(lead.view)
  const rows = websites(lead.view, page.data.sites)
  const editor = useEditor(page, rows, () => undefined)
  if (!canAdminister(lead.view.organization)) return null
  const assigns = lead.kind === 'loose'
  return (
    <>
      <Button
        variant="ghost"
        icon={assigns ? 'folder' : 'plus'}
        onClick={() => editor.open(assigns ? { action: 'assign' } : { action: 'addCustomer' })}
      >
        {t(assigns ? 'cuAssign' : 'cuAdd')}
      </Button>
      {editor.dialog}
    </>
  )
}

import type { PackageId } from '@crawlfoundry/contracts/access'
import { Button, EmptyState, GhostKanban } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useComputer } from './agent-computer.tsx'
import { useAgents, useReadiness } from './action-api.ts'
import { useReadFailure } from './action-failure.tsx'
import { useSetupDraft } from './agents-draft.ts'
import { blockText, placeBlock } from './agents-place.tsx'
import { SearchHint } from './agents-setup-parts.tsx'
import { useSetupKey } from './agents-setup.tsx'
import { useCompany } from './company-profile-api.ts'
import { CompanyHint } from './company-profile.tsx'
import { useLocked } from './empty-state-owner.tsx'

// Why this team cannot start, if the server says so.
function useBlock() {
  const view = useAgents().data?.view
  const readiness = useReadiness(!!view)
  const own = useComputer(view?.environment.kind === 'own_computer')
  const block = view && placeBlock(view, view.environment.kind, readiness.data?.readiness, own)
  return { block, checking: readiness.isLoading }
}

// At most one hint above the plan. The company profile comes first, because the
// team plans nothing before. Without a site audit there is nothing to read yet.
export function PlanHint({ empty, start }: { empty: boolean; start: (packageId: PackageId) => void }) {
  const { site } = usePage()
  const team = useAgents().data?.view?.agents.some((agent) => agent.state !== 'removed')
  const company = useCompany().data?.company
  const { block, checking } = useBlock()
  const reads = company && !company.profile && !block && site.latest
  const first = !checking && !!(company?.proposal || reads)
  // Always in place, so its open dialog can still say that the profile is confirmed.
  return (
    <>
      <CompanyHint hidden={!first} start={start} />
      {!checking && !first && team && !empty && <SearchHint />}
    </>
  )
}

// The plan before the first task: set up the team, continue the setup, or what
// the saved team is waiting for.
export function PlanStart({ columns }: { columns: string[] }) {
  const { t, site, openSite } = usePage()
  const query = useAgents()
  const view = query.data?.view
  const team = view?.agents.some((agent) => agent.state !== 'removed')
  const { block, checking } = useBlock()
  const company = useCompany().data?.company
  const started = useSetupDraft(useSetupKey())
  const locked = useLocked(!!view && !view.canManage && !team, 'settings', {
    organizationId: site.organizationId,
  })
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const frame = { backdrop: <GhostKanban columns={columns} /> }
  const setUp = () => openSite(site, '/action', { action: 'einrichtung' })
  if (query.isPending || checking) return <EmptyState {...frame} state="running" title={t('loading')} />
  if (query.isError)
    return (
      <EmptyState
        {...frame}
        state="failed"
        title={failure.title}
        action={failure.action}
        fine={failure.fine}
        reference={failure.reference}
      />
    )
  if (view && !team)
    return view.canManage ? (
      <EmptyState
        {...frame}
        state="start"
        title={t(started ? 'agContinueTitle' : 'agStartTitle')}
        note={t(started ? 'agContinueHint' : 'agStartHint')}
        action={
          <Button variant="primary" icon="bot" onClick={setUp}>
            {t(started ? 'agContinue' : 'agSetUp')}
          </Button>
        }
      />
    ) : (
      <EmptyState {...frame} state="locked" title={t('agNoTeam')} ask={locked.ask} />
    )
  const audit = site.canStart && (
    <Button
      variant={company?.proposal ? 'plain' : 'primary'}
      icon="audit"
      onClick={() => openSite(site, '/audit')}
    >
      {t('goAudit')}
    </Button>
  )
  return (
    <EmptyState
      {...frame}
      state="empty"
      title={t(block ? 'agQuietBlocked' : 'agQuiet')}
      note={
        block
          ? t(blockText[block][0]) + '.' + (site.latest ? '' : ' ' + t('agAuditAlready'))
          : t(site.latest ? 'agQuietHint' : 'agQuietAudit')
      }
      action={audit}
    />
  )
}

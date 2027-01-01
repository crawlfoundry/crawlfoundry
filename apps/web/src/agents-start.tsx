import type { PackageId } from '@crawlfoundry/contracts/access'
import { Button, EmptyState, GhostKanban, GhostTable } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useAgents } from './action-api.ts'
import { useAi } from './ai-display.ts'
import { useReadFailure } from './action-failure.tsx'
import { useSetupDraft } from './agents-draft.ts'
import { useAgentState, useStateView } from './agent-state.tsx'
import { SearchHint } from './agents-setup-parts.tsx'
import { useSetupKey } from './agents-setup.tsx'
import { useCompany } from './company-profile-api.ts'
import { CompanyHint } from './company-profile.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { columns, lanes } from './plan-sections.tsx'
import type { PlanView } from './plan-view.ts'

// At most one hint above the plan. The company profile comes first, because the
// team plans nothing before. Without a site audit there is nothing to read yet.
export function PlanHint({ empty, start }: { empty: boolean; start: (packageId: PackageId) => void }) {
  const { site } = usePage()
  const ai = useAi()
  const team = useAgents().data?.view?.agents.some((agent) => agent.state !== 'removed')
  const company = useCompany().data?.company
  const { state, checking } = useAgentState()
  const reads = company && !company.profile && !state && site.latest
  const first = !checking && !!(company?.proposal || (ai && reads))
  return (
    <>
      <CompanyHint hidden={!first} start={start} />
      {ai && !checking && !first && team && !empty && !state && <SearchHint />}
    </>
  )
}

// The plan before the first task: set up the team, continue the setup, or what
// the saved team is waiting for.
export const PlanGhost = ({ view }: { view: PlanView }) => {
  const { t } = usePage()
  return view === 'board' ? (
    <GhostKanban columns={lanes.map((lane) => t(columns[lane][0]))} />
  ) : (
    <GhostTable label={t('acPlan')} columns={[t('acTask'), t('acRequestedBy'), t('status')]} rows={7} />
  )
}

export function PlanStart({ view }: { view: PlanView }) {
  return useAi() ? <TeamStart view={view} /> : <PlainStart view={view} />
}

// Without AI the plan fills from the site audit and the own tasks alone.
function PlainStart({ view }: { view: PlanView }) {
  const { t, site, openSite } = usePage()
  return (
    <EmptyState
      backdrop={<PlanGhost view={view} />}
      state="empty"
      title={t('acPlanPlain')}
      note={t('acPlanPlainHint')}
      action={
        site.canStart &&
        !site.archived && (
          <Button variant="primary" icon="audit" onClick={() => openSite(site, '/audit')}>
            {t('goAudit')}
          </Button>
        )
      }
    />
  )
}

function TeamStart({ view: look }: { view: PlanView }) {
  const { t, site, openSite } = usePage()
  const query = useAgents()
  const view = query.data?.view
  const team = view?.agents.some((agent) => agent.state !== 'removed')
  const { state, checking } = useAgentState()
  const blocked = useStateView(state, { primary: true })
  const company = useCompany().data?.company
  const started = useSetupDraft(useSetupKey())
  const locked = useLocked(!!view && !view.canManage && !team, 'settings', {
    organizationId: site.organizationId,
  })
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const frame = { backdrop: <PlanGhost view={look} /> }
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
  // Whatever keeps the team back comes first. A site audit works without agents.
  const audit = site.canStart && !site.archived && (
    <Button
      variant={company?.proposal || blocked?.action ? 'plain' : 'primary'}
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
      title={blocked?.title ?? t('agQuiet')}
      note={
        blocked
          ? blocked.note + (site.latest || !audit ? '' : ' ' + t('agAuditAlready'))
          : t(site.latest ? 'agQuietHint' : 'agQuietAudit')
      }
      action={
        <>
          {blocked?.action}
          {audit}
        </>
      }
    />
  )
}

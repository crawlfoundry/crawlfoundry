import './company-profile.css'
import { Button, Notice, type SymbolName } from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { useAgents, useTaskBoard } from './action-api.ts'
import { useReadFailure } from './action-failure.tsx'
import { AgentProblem } from './agents-dialogs.tsx'
import { useCompany, useCompanyCommands, type Company } from './company-profile-api.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import type { Label, Translate } from './messages.ts'

type Hint = { title: Label; text: Label; icon: SymbolName; action?: 'review' | 'analyse'; again?: true }
// Why the plan stands still, or undefined when the profile keeps nothing waiting.
function hintOf(company: Company, reading: boolean): Hint | undefined {
  if (company.proposal && company.profile)
    return { title: 'fpChange', text: 'fpChangeHint', icon: 'eye', action: 'review' }
  if (company.proposal)
    return company.canManage
      ? { title: 'fpWaits', text: 'fpWaitsHint', icon: 'eye', action: 'review' }
      : { title: 'fpWaitsOther', text: 'fpWaitsOtherHint', icon: 'eye', action: 'review' }
  if (company.profile) return undefined
  if (reading) return { title: 'fpReads', text: 'fpReadsHint', icon: 'activity' }
  if (company.rejectedAt)
    return { title: 'fpRefused', text: 'fpRefusedHint', icon: 'info', action: 'analyse', again: true }
  return { title: 'fpStart', text: 'fpStartHint', icon: 'bot', action: 'analyse' }
}

// One line above the plan. `start` opens the usual start dialog of a task with
// its price preview, so nothing here ever starts a paid run. A proposal is decided on the
// company page, where everything else about the company stands.
// `hidden` holds back a hint that has no place yet. A failed read still shows.
export function CompanyHint({
  start,
  hidden = false,
}: {
  start: (packageId: PackageId) => void
  hidden?: boolean
}) {
  const { t, site, go } = usePage()
  const query = useCompany()
  const agents = useAgents().data?.view?.agents
  const work = useTaskBoard().data?.work
  const commands = useCompanyCommands()
  const command = useCommand('company-analysis')
  const failure = useReadFailure(query.error, () => query.refetch())
  const company = query.data?.company
  const team = agents?.some((agent) => agent.type === 'strategist' && agent.state !== 'removed')
  const reading = !!company?.analysis && work?.get(company.analysis)?.lane === 'working'
  const shown = !hidden && (team || company?.proposal)
  const hint = company && shown ? hintOf(company, reading) : undefined
  const label = hint && company && actionLabel(t, hint, company)
  function act() {
    if (hint?.action === 'review') go('/wissen', { site: site.workspaceId, entry: 'proposal' })
    else command.run(commands.analyse, start)
  }
  if (query.isError)
    return (
      <div className="panel fp-hint">
        <Notice alert tone="red" title={failure.title} action={failure.action} />
      </div>
    )
  return (
    hint && (
      <div className="panel fp-hint">
        <Notice
          icon={hint.icon}
          tone={hint.action ? 'amber' : 'neutral'}
          title={t(hint.title)}
          description={t(hint.text)}
          action={
            label && (
              <Button
                variant={hint.action === 'review' && company?.canManage ? 'primary' : 'plain'}
                icon={hint.action === 'review' ? 'eye' : 'play'}
                disabled={command.busy}
                onClick={act}
              >
                {label}
              </Button>
            )
          }
        />
        <AgentProblem error={command.error} />
      </div>
    )
  )
}
function actionLabel(t: Translate, { action, again }: Hint, { canManage }: Company) {
  if (action === 'review') return t(canManage ? 'fpReview' : 'fpView')
  return action && canManage ? t(again ? 'fpAgain' : 'fpAnalyse') : undefined
}

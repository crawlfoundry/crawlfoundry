import { useQuery } from '@tanstack/react-query'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { Button, Notice } from '@crawlfoundry/ui'
import { assignmentPaused, type Website } from './customers-data.ts'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { assignmentPreview } from './team-access.ts'
import { roleLabel } from './team-permissions.tsx'

const groups = [
  ['lost', 'cuMinus'],
  ['gained', 'cuPlus'],
  ['uncertain', 'cuUnknown'],
  ['retained', 'cuKeep'],
  ['formerRecipients', 'cuFormerReport'],
  ['recipients', 'cuNewReport'],
] as const

// What another client changes for a website: who may open it afterwards and what ends.
export function AssignmentReview({
  page,
  selected,
  next,
  note,
}: {
  page: OrganizationPage
  selected: Website
  next: string | null
  note?: string | undefined
}) {
  const { t, view } = page
  const paused = assignmentPaused(selected.site)
  return (
    <>
      <Notice
        tone="amber"
        icon="warning"
        title={t('cuWarning')}
        description={
          <div className="stack compact">
            <span>{t('cuSameOrg', { name: view.organization.name })}</span>
            <span>{t('cuRevokeAccess')}</span>
            {selected.site.receivedAudits && <strong>{t('cuReceived')}</strong>}
            <details>
              <summary>{t('cuConsequences')}</summary>
              <p>{t('cuBindings')}</p>
              <p>{t('cuDocuments')}</p>
            </details>
            {note && <span>{note}</span>}
          </div>
        }
      />
      {paused ? (
        <PendingAssignmentJobs page={page} site={selected.site} />
      ) : (
        <AssignmentPreview
          key={selected.site.workspaceId + (next ?? '')}
          page={page}
          selected={selected}
          next={next}
        />
      )}
    </>
  )
}

function PendingAssignmentJobs({
  page: { t, go },
  site,
}: {
  page: Pick<OrganizationPage, 't' | 'go'>
  site: Website['site']
}) {
  if (!site.canStart)
    return (
      <p className="sub" role="status">
        {t('arcReadOnly')}
      </p>
    )
  return (
    <div role="status">
      <p className="sub">{t('ssAssignmentPaused')}</p>
      <Button
        variant="link"
        onClick={() =>
          go('/dashboard', {
            ansicht: 'jobs',
            org: site.organizationId,
            filter: site.workspaceId,
          })
        }
      >
        {t('ssOpenJobs')}
      </Button>
    </div>
  )
}

function AssignmentPreview({
  page,
  selected,
  next,
}: {
  page: OrganizationPage
  selected: Website
  next: string | null
}) {
  const {
    t,
    connected,
    data: { identity },
    view: { organization: org },
  } = page
  const allowed = connected && canAdminister(org)
  const team = useQuery({
    queryKey: [
      'assignment-preview',
      page.generation,
      identity.subject,
      org.organizationId,
      org.accessRevision,
      org.revision,
    ],
    queryFn: ({ signal }) => orgApi(identity.session, org).team(signal),
    enabled: allowed,
    gcTime: 0,
    retry: false,
  })
  const { workspaceId, domain } = selected.site
  const result =
    allowed &&
    team.isSuccess &&
    assignmentPreview(
      team.data,
      org,
      { workspaceId, domain, customerId: selected.customer?.id ?? null },
      next,
      identity.subject,
    )
  if (!result)
    return (
      <p role="status" className="sub">
        {t(allowed && team.isFetching ? 'cuChecking' : 'cuNoPreview')}
      </p>
    )
  const reports = selected.site.modules?.includes('reports')
  const names = Map.groupBy(Object.values(result).flat(), (member) => member.name)
  return (
    <section className="cu-access-summary" aria-label={t('cuAccess')}>
      <strong>{t('cuAccess')}</strong>
      {groups.map(([group, label]) => {
        const members = result[group]
        if (!members.length || (!reports && (group === 'recipients' || group === 'formerRecipients')))
          return null
        return (
          <details key={group} open={group !== 'retained' && group !== 'recipients'}>
            <summary>
              {t(label)} ({members.length})
            </summary>
            {group === 'uncertain' && <p className="sub">{t('cuLegacy')}</p>}
            <ul>
              {members.map((member) => (
                <li key={member.id}>
                  <bdi>
                    {member.name}
                    {names.get(member.name)?.length !== 1 && ' · ' + member.email}
                  </bdi>
                  <span className="sub">{roleLabel(member, t)}</span>
                </li>
              ))}
            </ul>
          </details>
        )
      })}
      <span className="sub">{t('cuCurrent')}</span>
    </section>
  )
}

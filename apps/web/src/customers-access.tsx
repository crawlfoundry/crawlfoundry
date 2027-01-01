import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { Button, Layers, Notice, Pager } from '@crawlfoundry/ui'
import { assignmentPaused, type Website } from './customers-data.ts'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { pagerText } from './overview-pager.ts'
import { Paged } from './paged.tsx'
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

// One after the other in the place of the longest, so turning a page moves nothing.
const effects = ['cuRevokeAccess', 'cuBindings', 'cuDocuments'] as const
type Part = { page: OrganizationPage; selected: Website }

// What another client changes for a website: what ends and who may open it afterwards. The
// settings show both below each other, a window shows them one after the other.
export function AssignmentReview({ next, ...part }: Part & { next: string | null }) {
  return (
    <>
      <AssignmentEffects {...part} />
      <AssignmentAccess {...part} next={next} />
    </>
  )
}

export function AssignmentEffects({
  page: { t, locale, view },
  selected,
  note,
}: Part & { note?: string | undefined }) {
  const [at, turn] = useState(0)
  return (
    <>
      <Notice
        tone="amber"
        icon="warning"
        title={t('cuWarning')}
        description={
          <div className="stack compact">
            <span>{t('cuSameOrg', { name: view.organization.name })}</span>
            {selected.site.receivedAudits && <strong>{t('cuReceived')}</strong>}
            {note && <span>{note}</span>}
          </div>
        }
      />
      <section className="cu-effects stack compact" aria-label={t('cuConsequences')}>
        <strong>{t('cuConsequences')}</strong>
        <Layers at={effects[at]!} of={effects.map((key) => ({ key, node: <p>{t(key)}</p> }))} />
        <Pager
          compact
          page={at + 1}
          pageSize={1}
          total={effects.length}
          text={pagerText(t, locale)}
          change={({ page }) => turn(page - 1)}
        />
      </section>
    </>
  )
}

export function AssignmentAccess({ page, selected, next }: Part & { next: string | null }) {
  return assignmentPaused(selected.site) ? (
    <PendingAssignmentJobs page={page} site={selected.site} />
  ) : (
    <AssignmentPreview
      key={selected.site.workspaceId + (next ?? '')}
      page={page}
      selected={selected}
      next={next}
    />
  )
}

export function PendingAssignmentJobs({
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
  const entries = groups.flatMap(([group, label]) =>
    !reports && (group === 'recipients' || group === 'formerRecipients')
      ? []
      : result[group].map((member) => ({ group, label, member })),
  )
  return (
    <section className="cu-access-summary" aria-label={t('cuAccess')}>
      <strong>{t('cuAccess')}</strong>
      <Paged items={entries} most={6}>
        {(shown) =>
          [...Map.groupBy(shown, ({ group }) => group)].map(([group, rows]) => (
            <div key={group} role="group" aria-label={t(rows[0]!.label)}>
              <b>
                {t(rows[0]!.label)} ({result[group].length})
              </b>
              {group === 'uncertain' && <p className="sub">{t('cuLegacy')}</p>}
              <ul>
                {rows.map(({ member }) => (
                  <li key={member.id}>
                    <bdi>
                      {member.name}
                      {names.get(member.name)?.length !== 1 && ' · ' + member.email}
                    </bdi>
                    <span className="sub">{roleLabel(member, t)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))
        }
      </Paged>
      <span className="sub">{t('cuCurrent')}</span>
    </section>
  )
}

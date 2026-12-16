import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { canAdminister, type Organization, type OrgView } from '@crawlfoundry/contracts/organization'
import { Button, Notice, Select } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { PendingAssignmentJobs } from './customers-access.tsx'
import { assignmentPaused, customerLabels, websites } from './customers-data.ts'
import { useEditor } from './customers-dialog.tsx'
import { ResultPanel } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'
import { SaveSettings, SettingsSection } from './site-settings-form.tsx'

function Assignment({ view }: { view: OrgView }) {
  const page = usePage()
  const { t, site, feed, data } = page
  const { organization, customers } = view
  const rows = websites(view, [site])
  const website = rows[0]
  const editor = useEditor(
    {
      ...page,
      view,
      async change(command) {
        try {
          return await orgApi(data.identity.session, organization).change(command)
        } catch (error) {
          if (feed.getSnapshot().generation === page.generation) {
            if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
            else feed.refresh()
          }
          throw error
        }
      },
    },
    rows,
    feed.refresh,
  )
  const [draft, setDraft] = useState<string>()
  if (!editor.allowed || !website) return <Notice title={t('notAvailable')} />
  const current = website.customer?.id ?? ''
  const selected = draft ?? current
  const dirty = selected !== current
  const paused = assignmentPaused(site)
  const label = customerLabels(customers)
  const confirm = () => {
    if (dirty && !paused && !editor.active)
      editor.open({ action: 'assign', website, targetId: selected })
  }
  return (
    <>
      <SettingsSection title={t('ssCustomer')} subtitle={t('ssCustomerHelp')} save={confirm}>
        <div className="settings-fields">
          <div className="field">
            <span>{t('ssCustomer')}</span>
            <Select
              label={t('ssCustomer')}
              value={selected}
              disabled={!customers.length}
              options={[
                ...customers.map((c) => ({ value: c.id, label: label(c) })),
                { value: '', label: t('ssCustomerNone') },
              ]}
              change={setDraft}
            />
          </div>
          {dirty && paused && <PendingAssignmentJobs page={page} site={site} />}
        </div>
        {customers.length ? (
          <SaveSettings
            dirty={dirty}
            blocked={paused || editor.active}
            discard={() => setDraft(undefined)}
          />
        ) : (
          <footer className="site-setting-foot">
            <span className="sub">{t('cuNoCustomers')}</span>
            <Button icon="plus" onClick={() => editor.open({ action: 'addCustomer' })}>
              {t('cuAdd')}
            </Button>
          </footer>
        )}
      </SettingsSection>
      {editor.dialog}
    </>
  )
}

export function CustomerSettings({ org }: { org: Organization }) {
  const { data, generation, site } = usePage()
  const query = useQuery({
    queryKey: [
      'site-customer',
      generation,
      site.workspaceId,
      site.accessRevision,
      org.organizationId,
      org.accessRevision,
      org.revision,
    ],
    queryFn: async ({ signal }) => {
      const view = await orgApi(data.identity.session, org).view(signal)
      if (
        view.organization.organizationId !== site.organizationId ||
        view.organization.accessRevision !== org.accessRevision ||
        view.organization.revision < org.revision ||
        !canAdminister(view.organization)
      )
        throw new RequestError('proxy')
      return view
    },
    retry: false,
    gcTime: 0,
  })
  return (
    <ResultPanel query={query}>
      {(view) => <Assignment view={view} key={view.organization.revision} />}
    </ResultPanel>
  )
}

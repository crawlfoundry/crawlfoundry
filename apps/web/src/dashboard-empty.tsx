import { useState } from 'react'
import {
  Button,
  Dialog,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
} from '@crawlfoundry/ui'
import { ConnectionPanel } from './connections.tsx'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteOptions } from './site-options.ts'

// Before the first measurement the summaries show their shape and the first
// real step: connecting a data source for the open website, in place.
export function DashboardEmpty() {
  const { t, site } = usePage()
  const prefs = useSiteOptions()
  const owner = prefs.data?.owner === true
  const [open, setOpen] = useState(false)
  const locked = prefs.isSuccess && !owner
  const lock = useLocked(locked, 'settings')
  if (prefs.isError && !open) return <LoadProblem query={prefs} />
  return (
    <>
      <EmptyState
        state={locked ? 'locked' : 'connect'}
        backdrop={
          <GhostGrid columns="1fr 1fr 1fr">
            <div>
              <GhostKpis labels={[t('msVisitors'), t('msViews')]} />
              <GhostChart label={t('msVisitors')} />
            </div>
            <div>
              <GhostKpis labels={[t('msClicks'), t('msImpressions')]} />
              <GhostChart label={t('dbSearch')} />
            </div>
            <GhostChart label={t('jobs')} kind="bars" />
          </GhostGrid>
        }
        title={t('dbEsTitle')}
        ask={lock.ask}
        action={
          locked ? undefined : (
            <Button
              variant="primary"
              icon="plus"
              disabled={!prefs.isSuccess}
              onClick={() => setOpen(true)}
            >
              {t('dbEsConnect')}
            </Button>
          )
        }
        fine={locked ? undefined : t('esFree')}
      />
      {open && (
        <Dialog
          title={t('dbEsConnectTitle', { site: site.domain })}
          close={() => setOpen(false)}
          closeLabel={t('close')}
        >
          <div className="dashboard-connect">
            <ConnectionPanel />
          </div>
        </Dialog>
      )}
    </>
  )
}

// No job yet: the job list as shape, the first audit as the first job.
export function JobsEmpty({ jobs }: { jobs: boolean }) {
  const { t, site, openSite } = usePage()
  return (
    <EmptyState
      state="empty"
      backdrop={
        <GhostTable
          label={t('jobs')}
          columns={[t('sites'), t('service'), t('status'), t('esColDate')]}
          rows={7}
          marks
        />
      }
      title={t('emptyJobs')}
      note={t(jobs ? 'odEmpty' : 'emptyJobsText')}
      action={
        <Button variant="primary" icon="play" onClick={() => openSite(site, '/audit')}>
          {t('goAudit')}
        </Button>
      }
    />
  )
}

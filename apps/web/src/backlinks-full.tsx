import { useState } from 'react'
import type { BacklinkTable } from '@crawlfoundry/contracts/backlinks'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Loading, Select } from '@crawlfoundry/ui'
import { adoptCheck } from './checks-api.ts'
import { checkTeams, linkAmounts, reasonLabel } from './checks-data.ts'
import { MissingDialog, missingOf, OfferDialog } from './checks-dialogs.tsx'
import { useCheckEntry, useCheckTerms } from './checks-query.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'

type List = {
  module: 'links' | 'referrers' | 'anchors' | 'linkPages'
  refresh: () => void
}

export function FullList({ data, ...list }: List & { data: BacklinkTable }) {
  const { t, site, data: session } = usePage()
  const [step, setStep] = useState<number | 'offer'>()
  const team = checkTeams(session.directory).find((item) => item.organizationId === site.organizationId)
  if (!team || !site.canStart || data.workspaceId !== site.workspaceId) return null
  const stored = data.excerpt?.rows ?? data.loaded ?? 0
  const limit = Math.min(data.reported ?? Infinity, linkAmounts.at(-1)!)
  const amounts = [...new Set(linkAmounts.map((n) => Math.min(n, limit)))].filter((n) => n > stored)
  if (!amounts.length) return null
  const close = () => setStep(undefined)
  return (
    <>
      <Button icon="download" onClick={() => setStep('offer')}>
        {t('lnFull')}
      </Button>
      {step === 'offer' && (
        <Quote {...{ team, amounts, close }} domain={data.domain} module={list.module} open={setStep} />
      )}
      {typeof step === 'number' && (
        <Take {...list} {...{ team, close }} domain={data.domain} number={step} />
      )}
    </>
  )
}

type Check = { team: Organization; domain: string; close: () => void }

function Quote({
  team,
  domain,
  module,
  amounts,
  open,
  close,
}: Check &
  Pick<List, 'module'> & {
    amounts: number[]
    open: (number: number) => void
  }) {
  const { site, t } = usePage()
  const terms = useCheckTerms(team, 'links')
  const [rows, setRows] = useState(amounts[0]!)
  const title = t('lnFull') + ' · ' + domain
  if (terms.isError || !terms.data || !terms.data.mayBuy || terms.data.blocked)
    return (
      <Dialog title={title} close={close} closeLabel={t('close')}>
        {terms.isError ? (
          <LoadProblem query={terms} />
        ) : !terms.data ? (
          <Loading label={t('loading')} />
        ) : (
          t(
            !terms.data.mayBuy
              ? 'ckLocked'
              : terms.data.blocked === 'offline'
                ? 'ckOfflineNote'
                : 'ckClosedNote',
          )
        )}
      </Dialog>
    )
  return (
    <OfferDialog
      {...{ team, title, open, close }}
      terms={terms.data}
      request={{ site: site.workspaceId, check: { kind: 'links', domain, modules: [{ module, rows }] } }}
    >
      <Select
        label={t('ckAmount')}
        value={String(rows)}
        options={amounts.map((count) => ({ value: String(count), label: t('lnUpTo', { count }) }))}
        change={(value) => setRows(Number(value))}
      />
      <p>{t('lnTake')}</p>
    </OfferDialog>
  )
}

// Link checks belong to the organization. Only copy into the site that requested this list.
function Take({ team, number, domain, module, close, refresh }: Check & List & { number: number }) {
  const { t, data, site, go } = usePage()
  const query = useCheckEntry(team, number, null)
  const command = useCommand('check-adopt')
  const [missing, setMissing] = useState<ReturnType<typeof missingOf>>()
  const entry = query.data
  const part = entry?.modules?.[module]
  const usable = entry?.kind === 'links' && entry.domain === domain && entry.number === number && part
  if (missing) return <MissingDialog missing={missing} go={close} />
  const take = () =>
    command.run(
      () => adoptCheck(data.identity.session, site, number),
      (result) => {
        refresh()
        const left = missingOf(result)
        if (left.length) setMissing(left)
        else close()
      },
    )
  return (
    <Dialog
      title={t('ckAdoptTitle', { name: domain })}
      close={close}
      dismissible={!command.pending}
      closeLabel={t('close')}
    >
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !entry || entry.state === 'running' ? (
        <Loading label={t('ckBusy', { name: domain })} />
      ) : (
        <>
          {entry.state !== 'complete' && <p>{t(reasonLabel(entry.reason))}</p>}
          {usable && <p>{t('lnTakeRows', { count: usable.rows })}</p>}
          {usable && usable.rows > 0 && (
            <Button variant="primary" disabled={command.pending} onClick={take}>
              {t('ckAdoptSaveOwn')}
            </Button>
          )}
          {command.problem}
        </>
      )}
      <Button
        disabled={command.pending}
        onClick={() => go('/tools', { org: team.organizationId, check: number })}
      >
        {t('ckToCheck')}
      </Button>
    </Dialog>
  )
}

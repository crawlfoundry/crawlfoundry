import { useState } from 'react'
import { Button, Segments } from '@crawlfoundry/ui'
import type { AnswerOrigin, RivalReason } from '@crawlfoundry/contracts/visibility-summary'
import type { VisibilityCitations } from '@crawlfoundry/contracts/visibility-citations'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { AddRival } from './overview-setup.tsx'

type Origins = Pick<VisibilityCitations, 'origins' | 'origin'>
const originOrder: AnswerOrigin[] = ['app', 'search', 'api', 'unknown']
// A chosen origin without answers in this period stays visible.
const shownOrigins = (data: Origins) =>
  originOrder.filter(
    (origin) => origin === data.origin || data.origins.some((row) => row.origin === origin),
  )

// The answers of one origin at a time. With only one there is nothing to choose.
export function OriginPicker({
  data,
  change,
}: {
  data: Origins | undefined
  change: (origin: AnswerOrigin) => void
}) {
  const { t } = usePage()
  if (!data?.origin) return null
  const options = shownOrigins(data)
  if (options.length < 2) return null
  return (
    <Segments<AnswerOrigin>
      label={t('ztOrigin')}
      value={data.origin}
      options={options.map((origin) => ({ value: origin, label: t(`ztOrigin_${origin}`) }))}
      change={change}
    />
  )
}

// The one next step towards competitors, for every view that needs them.
export function useRivalStep(data?: { reason: RivalReason | null; offer: string[] }) {
  const { t, site, go, client, data: dashboard } = usePage()
  const { run, pending, problem } = useCommand('rivals')
  const [adding, add] = useState(false)
  const dialog = adding && <AddRival close={() => add(false)} saved={() => add(false)} />
  if (!data?.reason) return dialog ? { kind: null, dialog } : { kind: null, dialog: null }
  const organization = dashboard.directory?.organizations.find(
    (o) => o.organizationId === site.organizationId,
  )
  if (data.reason === 'module')
    return {
      kind: 'module' as const,
      domains: [],
      problem: null,
      dialog,
      action: organization && canAdminister(organization) && (
        <Button onClick={() => go('/org/einstellungen', { org: site.organizationId, s: 'modules' })}>
          {t('ztOpenModule')}
        </Button>
      ),
    }
  if (data.offer.length)
    return {
      kind: 'adopt' as const,
      domains: data.offer,
      problem,
      dialog,
      action: site.canStart && (
        <Button
          disabled={pending}
          onClick={() => run(() => client.adoptRivals({ domains: data.offer }))}
        >
          {t('ztAdoptAction')}
        </Button>
      ),
    }
  return {
    kind: 'none' as const,
    domains: [],
    problem: null,
    dialog,
    action: site.canStart && (
      <Button icon="plus" onClick={() => add(true)}>
        {t('ztAddRival')}
      </Button>
    ),
  }
}

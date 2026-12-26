import { useState, type ReactNode } from 'react'
import { Button, Notice, Segments } from '@crawlfoundry/ui'
import type { AnswerOrigin, RivalReason } from '@crawlfoundry/contracts/visibility-summary'
import type { VisibilityCitations } from '@crawlfoundry/contracts/visibility-citations'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { AddRival } from './overview-setup.tsx'

type Origins = Pick<VisibilityCitations, 'origins' | 'origin'>
const originOrder: AnswerOrigin[] = ['app', 'search', 'api', 'unknown']
// A chosen origin without answers in this period stays visible.
export const shownOrigins = (data: Origins) =>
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

export type RivalStep = {
  kind: 'module' | 'adopt' | 'none'
  action: ReactNode
  domains: string[]
  problem: ReactNode
  dialog: ReactNode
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

// At most one hint, inside the frame of the table it concerns: what is still on its way comes
// before what could be set up.
export function CitationHint({ data }: { data: VisibilityCitations }) {
  const { t, locale } = usePage()
  const step = useRivalStep(data)
  const n = (value: number) => value.toLocaleString(locale)
  if (data.waiting)
    return (
      <Notice
        tone="blue"
        icon="clock"
        title={t('ztCounting')}
        description={t('ztCountingNote', { count: data.waiting })}
      />
    )
  if (data.running)
    return (
      <Notice
        tone="blue"
        icon="clock"
        title={t('ztRunning')}
        description={t('ztRunningNote', {
          answers: n(data.running.answers),
          expected: n(data.running.expected),
        })}
      />
    )
  if (!step.kind) return step.dialog
  const text = {
    module: [t('ztNoModule'), t('ztNoModuleNote')],
    none: [t('ztNoRival'), t('ztNoRivalNote')],
    adopt: [t('ztAdopt', { count: step.domains.length }), step.domains.join(', ')],
  }[step.kind]
  return (
    <>
      <Notice icon="info" title={text[0] ?? ''} description={text[1]} action={step.action} />
      {step.problem}
      {step.dialog}
    </>
  )
}

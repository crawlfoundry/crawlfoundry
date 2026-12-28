import './guide.css'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  GuideDialog,
  GuideList,
  GuideQuiet,
  GuideResult,
  LinkPicture,
  Switch,
  type GuideButton,
  type SymbolName,
} from '@crawlfoundry/ui'
import type { Connection, SourceFeature, SourceState } from '@crawlfoundry/contracts/sources'
import type { ConnectVisit } from './connect-visit.ts'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { ProblemReference } from './evidence.tsx'
import type { GuideAnswer } from './guide-fields.tsx'
import { Give, press, say } from './guide-say.tsx'

// What every window of a website gets. `done`: something is connected now.
export type SiteWindow = { visit: ConnectVisit; close: (done: boolean) => void }

// One page without steps: something is still loading, missing or not allowed.
export function SiteNotice({
  name,
  title,
  why,
  icon,
  state = 'open',
  list,
  children,
  back,
  main,
  left,
  close,
}: {
  name: string
  title: string
  why: ReactNode
  icon: SymbolName
  state?: 'open' | 'ok' | 'late'
  // What there is to choose from, in place of a picture.
  list?: ReactNode
  children?: ReactNode
  back?: GuideButton
  main?: GuideButton
  left?: ReactNode
  close: () => void
}) {
  const { t } = usePage()
  return (
    <GuideDialog
      tone="website"
      name={name}
      view="notice"
      title={title}
      why={why}
      picture={list ? <GuideList>{list}</GuideList> : <LinkPicture icon={icon} state={state} />}
      list={!!list}
      left={left}
      back={back}
      main={main ?? { label: t('close'), run: close }}
      entered={false}
      close={close}
      closeLabel={t('close')}
    >
      {children}
    </GuideDialog>
  )
}

// The window stands at once and says what it is waiting for.
export function SiteWait({
  name,
  icon,
  query,
  close,
}: {
  name: string
  icon: SymbolName
  query: { error: unknown; isError: boolean; refetch: () => Promise<unknown> }
  close: () => void
}) {
  const { t, site } = usePage()
  const { error, isError } = query
  return (
    <SiteNotice
      name={name}
      icon={icon}
      title={t('gsFor', { name, domain: site.domain })}
      why={t('gsLooking')}
      left={isError && <GuideQuiet label={t('close')} run={close} />}
      main={
        isError
          ? {
              label: t('gdCheckAgain'),
              primary: true,
              run: () => {
                query.refetch().catch(() => undefined)
              },
            }
          : { label: t('gdMoment'), busy: true, primary: true }
      }
      close={close}
    >
      <GuideResult state={isError ? 'bad' : 'busy'}>
        {isError ? (
          <>
            <strong>{t(errorLabel(error))}</strong> <ProblemReference error={error} />
          </>
        ) : (
          t('gsReading')
        )}
      </GuideResult>
    </SiteNotice>
  )
}

// The operator has not opened this service yet, so somebody else gets the way to them.
export function SiteLocked({
  name,
  icon,
  address,
  close,
}: {
  name: string
  icon: SymbolName
  address: string
  close: () => void
}) {
  const { t } = usePage()
  return (
    <SiteNotice
      name={name}
      icon={icon}
      state="late"
      title={t('gsLocked', { name })}
      why={t('gsLockedWhy')}
      close={close}
    >
      <p>{t('gsLockedSend')}</p>
      <Give value={address} />
    </SiteNotice>
  )
}

// Keep the guide open across revisions, but recheck visitor access when a
// different tab disconnects the installation or withdraws its approval.
export function useLinkedSource(feature: SourceFeature) {
  const { site, client, generation, feed } = usePage()
  const cache = useQueryClient()
  const queryKey = [
    'site-guide',
    generation,
    site.workspaceId,
    feature,
    feature === 'monitoring' ? site.revision : 0,
  ]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.source(feature, signal),
    placeholderData: (previous, before) =>
      before && queryKey.slice(0, 4).every((part, i) => before.queryKey[i] === part)
        ? previous
        : undefined,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  return {
    query,
    put: (next: SourceState) => {
      cache.setQueryData(queryKey, next)
      feed.refresh()
    },
  }
}

// Whether new numbers arrive every day on their own.
export function useDaily(feature: SourceFeature, source: Connection | null | undefined) {
  const { client, site, generation } = usePage()
  const cache = useQueryClient()
  const id = source?.id
  const ready = !!source?.fetchedAt && !source.restored
  const queryKey = [
    'site-guide-daily',
    generation,
    site.workspaceId,
    site.revision,
    id,
    source?.fetchedAt,
  ]
  const { data: plan } = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.sourceSchedule({ feature, id: id!, action: 'status' }, signal),
    enabled: ready,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  return {
    // Unknown until the server has said it.
    on: plan && plan.mode === 'on',
    async enable() {
      if (!plan) return
      const { version } = plan
      cache.setQueryData(
        queryKey,
        await client.sourceSchedule({ feature, id: plan.id, action: 'enable', version }),
      )
    },
  }
}
// A new connection reads its numbers every day. Whoever switched that off keeps it off.
export async function readDaily(
  client: ReturnType<typeof usePage>['client'],
  feature: SourceFeature,
  source: Connection | null,
) {
  if (!source?.fetchedAt) return
  try {
    const { id } = source
    const { mode, version } = await client.sourceSchedule({ feature, id, action: 'status' })
    if (mode === 'blocked' || (mode === 'off' && version === null))
      await client.sourceSchedule({ feature, id, action: 'enable', version })
  } catch {
    // The connection works without it, and the overview says how things stand.
  }
}
// Says how new numbers come, and offers what is missing.
export function DailyWords({ daily }: { daily: ReturnType<typeof useDaily> }) {
  const { t } = usePage()
  if (daily.on === undefined) return t('gsLinkedWhy')
  if (daily.on) return t('gsDaily')
  return say(t('gsNotDaily'), {
    on: press(() => {
      daily.enable().catch(() => undefined)
    }),
  })
}

// Shares a sign-in with the other websites of the organization.
export function ShareRow({ on, busy, change }: { on: boolean; busy: boolean; change: () => void }) {
  const { t } = usePage()
  return (
    <div className="guide-share">
      <label htmlFor="guide-share">
        <strong>{t('gsShare')}</strong>
        <span>{t('gsShareWhy')}</span>
      </label>
      <Switch id="guide-share" on={on} disabled={busy} change={change} />
    </div>
  )
}

export const wrong = (
  what: ReactNode,
  fix?: ReactNode,
  more: Partial<GuideAnswer> = {},
): GuideAnswer => ({
  state: 'bad',
  again: 'check',
  ...more,
  say: (
    <>
      <strong>{what}</strong> {fix}
    </>
  ),
})
// The same check twice within seconds reads nothing new, and nobody should believe it did.
export const unread = (before: Connection, after: Connection | null) =>
  !!after && after.id === before.id && after.attemptedAt === before.attemptedAt && !after.loading

export function Change({ label, words, run }: { label: string; words?: string; run: () => void }) {
  const { t } = usePage()
  const text = words ?? t('gdChange')
  return <GuideQuiet label={text} about={`${label}: ${text}`} run={run} />
}

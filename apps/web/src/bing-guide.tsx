import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  GuideFacts,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchEnd,
  SketchHead,
  SketchPerson,
  SketchPush,
  type GuideState,
} from '@crawlfoundry/ui'
import type { BingConnection } from '@crawlfoundry/contracts/bing'
import { errorLabel, RequestError } from './api.ts'
import { leaveForProvider, useConnectVisit } from './connect-visit.ts'
import { RemovalDialog } from './removal-dialog.tsx'
import { displayDate, usePage } from './context.ts'
import { signInLabels } from './google-messages.ts'
import { ProviderAccess } from './guide-access.tsx'
import { Guide, type GuidePage } from './guide-flow.tsx'
import { goTo, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { providerLinks } from './provider-links.ts'
import { Change, ShareRow, SiteWait, type SiteWindow } from './site-parts.tsx'

const name = 'Bing'
type Said = { state: GuideState; say: ReactNode }
// Why no new numbers arrive from Bing.
export function bingTrouble(connection: BingConnection['connection']): Label | undefined {
  if (!connection) return undefined
  if (!connection.signedIn || connection.failure === 'access') return 'gsNoAccess'
  if (!connection.failure) return undefined
  if (connection.failure === 'quota') return 'gsQuota'
  if (connection.failure === 'mismatch') return 'gsGone'
  return connection.failure === 'setup' ? 'biRefused' : 'gsNoAnswer'
}

export function BingGuide({ visit, close }: SiteWindow) {
  const { site, client, generation, feed } = usePage()
  const cache = useQueryClient()
  const queryKey = ['site-guide-bing', generation, site.workspaceId]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.bing(signal),
    // The first numbers are fetched right after the sign-in.
    refetchInterval: ({ state }) => (state.data?.connection?.loading ? 2000 : false),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const leave = () => close(false)
  if (!query.data) return <SiteWait name={name} icon="globe" query={query} close={leave} />
  if (!query.data.configured)
    return (
      <ProviderAccess
        word="bing"
        name={name}
        icon="globe"
        done={() => {
          query.refetch().then(
            ({ data }) => {
              if (!data?.configured) leave()
            },
            () => leave(),
          )
        }}
        close={leave}
      />
    )
  return (
    <Steps
      visit={visit}
      connection={query.data.connection}
      put={(next) => {
        cache.setQueryData(queryKey, next)
        feed.refresh()
      }}
      close={close}
    />
  )
}

function Steps({
  visit: { answer },
  connection,
  put,
  close,
}: SiteWindow & {
  connection: BingConnection['connection']
  put: (next: BingConnection) => void
}) {
  const { t, data, site, locale, client, openSite } = usePage()
  const [shared, share] = useState(false)
  const [pending, setPending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<unknown>()
  const [looked, setLooked] = useState<Said>()
  const [removing, remove] = useState(false)
  const away = useConnectVisit()?.away === true
  const words = { name, domain: site.domain }
  const trouble = bingTrouble(connection)
  const expired = trouble === 'gsNoAccess'

  function sign() {
    setPending(true)
    setFailed(undefined)
    const start = async () => {
      // A sign-in of the organization may already cover this website. Otherwise Bing asks for one.
      const found = connection ? undefined : await client.connectBing()
      if (found?.connection) return put(found)
      const { url } = await client.beginBing({ shared })
      leaveForProvider()
      window.location.assign(url)
    }
    start()
      .catch(setFailed)
      .finally(() => setPending(false))
      .catch(() => undefined)
  }
  // What the way to Bing brought, in one sentence.
  function returned(): Said | undefined {
    if (failed) return { state: 'bad', say: t(errorLabel(failed)) }
    if (answer?.bing === 'cancelled') return { state: 'bad', say: t('gsCancelled') }
    if (answer?.bing === 'missing')
      return {
        state: 'bad',
        say: (
          <>
            <strong>{t('gsBingMissing', words)}</strong>{' '}
            {say(t('gsBingAdd'), { link: goTo(providerLinks.bing.account) })}
          </>
        ),
      }
    if (answer?.bing !== 'failed') return undefined
    return {
      state: 'bad',
      say: (
        <>
          <strong>{t('gsSignFailed')}</strong>{' '}
          {t(answer.reason ? signInLabels[answer.reason] : 'biUnavailable')}
        </>
      ),
    }
  }
  const back = returned()
  const found: Said | undefined =
    connection && !expired
      ? connection.loading
        ? { state: 'ok', say: t('gsBingComing', words) }
        : trouble
          ? { state: 'late', say: t(trouble, words) }
          : { state: 'ok', say: t('gsBingFound', words) }
      : undefined
  const page: GuidePage = {
    title: t('gsSignTitle', words),
    why: t('gsReadsOnly'),
    todo: [
      { sign: t('gsSignTitle', words), busy: pending || away, run: sign },
      say(t('gsTakeAccount', words)),
      t('gsAllowReading'),
    ],
    state: (back ?? found)?.state ?? 'open',
    picture: (from) => (
      <Sketch host="www.bing.com" first={from}>
        <SketchPerson n={from + 1} letter={data.identity.name.slice(0, 1).toUpperCase()} />
        <SketchHead title="Crawl Foundry" />
        <SketchEnd>
          <SketchPush n={from + 2}>{t('gsAllow')}</SketchPush>
        </SketchEnd>
      </Sketch>
    ),
    body: () => (
      <>
        <GuideResult state={(back ?? found)?.state ?? 'open'}>
          {(back ?? found)?.say ?? say(t('gsWhichBing'), { link: goTo(providerLinks.bing.account) })}
        </GuideResult>
        {!connection && (
          <ShareRow on={shared} busy={pending || away} change={() => share((before) => !before)} />
        )}
      </>
    ),
  }
  const check = () => {
    setBusy(true)
    setLooked(undefined)
    client
      .refreshBing()
      .then((next) => {
        put(next)
        const issue = bingTrouble(next.connection)
        setLooked(
          issue ? { state: 'bad', say: t(issue, words) } : { state: 'ok', say: t('gsArrives', words) },
        )
      })
      .catch((error: unknown) => {
        const soon = error instanceof RequestError && error.code === 'rate_limited'
        setLooked(
          soon ? { state: 'late', say: t('gsJustNow') } : { state: 'bad', say: t(errorLabel(error)) },
        )
      })
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  const reading = busy || connection?.loading === true
  return (
    <>
      <Guide
        tone="website"
        name={name}
        steps={() => [{ id: 'login', label: t('gsStepSign'), done: !!found && !back, pages: [page] }]}
        // Back from the sign-in, the window first says what it brought.
        settled={!!connection && answer?.bing !== 'connected'}
        end={{
          title: t('gsLinked', words),
          why: t(connection?.fetchedAt ? 'gsBingBeside' : 'gsBingSoon'),
          picture: <LinkPicture icon="globe" state="ok" />,
          body: (
            <GuideRecap
              facts={[
                { id: 'site', label: 'Website', value: connection?.address ?? site.domain },
                { id: 'login', label: t('gsStepSign'), value: t('gsStored') },
              ]}
            />
          ),
          left: <GuideQuiet label={t('payFinish')} run={() => close(true)} />,
          main: {
            label: t('gsShowNumbers'),
            primary: true,
            run: () => {
              close(true)
              openSite(site, '/uebersicht', { tab: 'google' })
            },
          },
        }}
        overview={(change) => {
          const line = back ?? looked ?? (trouble && { state: 'bad' as const, say: t(trouble, words) })
          const again = {
            label: t(trouble ? 'gdCheckAgain' : 'gsCheckNow'),
            run: check,
            busy: reading,
            // Only whoever may use the stored sign-in can read with it.
            disabled: connection?.usable === false,
          }
          const anew = { label: t('gsSignAgain'), run: sign, busy: pending || away, disabled: reading }
          return {
            title: t(trouble ? 'gsBroken' : 'gsLinked', words),
            why: t(trouble ? 'gsDataStays' : 'gsDaily'),
            picture: <LinkPicture icon="globe" state={trouble ? 'late' : 'ok'} />,
            body: (
              <>
                <GuideFacts
                  facts={[
                    { id: 'site', label: 'Website', value: connection?.address ?? site.domain },
                    {
                      id: 'numbers',
                      label: t('gsLastNumbers'),
                      value: connection?.fetchedAt
                        ? displayDate(connection.fetchedAt, locale)
                        : t('gsNoNumbers'),
                      ...(trouble && { state: 'late' as const }),
                    },
                    {
                      id: 'login',
                      label: t('gsStepSign'),
                      value: t(expired ? 'gsNotValid' : 'gsStored'),
                      ...(trouble
                        ? { state: 'late' as const }
                        : {
                            action: <Change label={t('gsStepSign')} run={() => change('login')} />,
                          }),
                    },
                  ]}
                />
                {(reading || line) && (
                  <GuideResult state={reading ? 'busy' : (line?.state ?? 'open')}>
                    {reading ? t('gdAsking', { name }) : line?.say}
                  </GuideResult>
                )}
              </>
            ),
            left: <GuideQuiet label={t('gsDrop')} run={() => remove(true)} />,
            ...(!trouble
              ? { main: again }
              : expired
                ? { back: again, main: { ...anew, primary: true } }
                : { back: anew, main: { ...again, primary: true } }),
          }
        }}
        close={() => close(false)}
      />
      {removing && (
        <RemovalDialog
          title={t('scDrop')}
          label={connection?.address ?? site.domain}
          text={t('scDropHint', { domain: site.domain })}
          send={async () => {
            await client.disconnectBing()
            close(true)
          }}
          close={() => remove(false)}
        />
      )}
    </>
  )
}

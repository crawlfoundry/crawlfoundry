import { useEffect, useState, type ReactNode } from 'react'
import {
  ChoiceRows,
  GuideFacts,
  GuideField,
  GuideFields,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  Icon,
  LinkPicture,
  Select,
  Sketch,
  SketchPerson,
  SketchTicks,
  type GuideFact,
  type GuideState,
} from '@crawlfoundry/ui'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { errorLabel, RequestError } from './api.ts'
import { useChoose } from './connect-visit.ts'
import { RemovalDialog } from './removal-dialog.tsx'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { googleFeatures, type GoogleShown } from './google-services.ts'
import { linkedHere, skipped, undecided, useGoogleLink, type GoogleLink } from './google-link.ts'
import { accountName, matchKey } from './google-match.ts'
import { signInLabels } from './google-messages.ts'
import { returnedAccount } from './google-rows.ts'
import { googleFailures, useMatchText, useSignIn } from './google-sign.ts'
import { Figures } from './guide-figures.tsx'
import { Guide, type GuidePage, type GuideStep } from './guide-flow.tsx'
import { goTo, press, say } from './guide-say.tsx'
import { serviceLinks } from './provider-links.ts'
import { ProviderAccess } from './guide-access.tsx'
import {
  Change,
  DailyWords,
  ShareRow,
  SiteNotice,
  SiteWait,
  unread,
  useDaily,
  type SiteWindow,
} from './site-parts.tsx'
import { sourceName } from './source-info.tsx'
import { sourceTrouble } from './source-link.ts'

const name = 'Google'
const accountPages = {
  gsc: serviceLinks.searchConsole.account,
  ga4: serviceLinks.analytics.account,
} as const satisfies Record<GoogleProvider, string>
type Said = { state: GuideState; say: ReactNode }

export function GoogleGuide({ visit, close }: SiteWindow) {
  const link = useGoogleLink(visit)
  const { start, choices, configured, settled, rows } = link
  const [asked] = rows
  const leave = () => close(Object.keys(link.joined).length > 0)
  if (!start.data || (!settled && !choices.isError))
    return <SiteWait name={name} icon="search" query={start} close={leave} />
  if (choices.isError) return <SiteWait name={name} icon="search" query={choices} close={leave} />
  if (!configured)
    return (
      <ProviderAccess
        word="google"
        name={name}
        icon="search"
        done={() => {
          start.refetch().then(
            ({ data }) => {
              if (!data?.[0]?.list.configured) leave()
            },
            () => leave(),
          )
        }}
        close={leave}
      />
    )
  if (asked?.row.state === 'taken')
    return <Taken name="Google Analytics" by={asked.row.by} close={leave} />
  return <Steps visit={visit} link={link} close={close} />
}

// Another service already counts the visitors of this website.
export function Taken({
  name,
  by,
  close,
}: {
  name: string
  by: Connection['provider']
  close: () => void
}) {
  const { t, site } = usePage()
  const choose = useChoose()
  const other = sourceName(t, by)
  return (
    <SiteNotice
      name={name}
      icon="chart"
      title={t('gsTaken', { name: other, domain: site.domain })}
      why={t('gsTakenWhy', { name: other })}
      left={<GuideQuiet label={t('close')} run={close} />}
      main={{
        label: t('gsManage', { name: other }),
        primary: true,
        run: () => choose({ service: 'visitors' }),
      }}
      close={close}
    />
  )
}

function Steps({ visit, link, close }: SiteWindow & { link: GoogleLink }) {
  const { t, data, site, locale, client, openSite, feed } = usePage()
  const { answer } = visit
  const login = useSignIn()
  const share = useCommand()
  const [removing, remove] = useState(false)
  const [picked, pick] = useState('')
  const [looked, setLooked] = useState<Said>()
  const [busy, setBusy] = useState(false)
  const rows = link.rows.filter(({ row }) => row.state !== 'taken')
  const asked = rows[0]
  const linked = rows.flatMap((shown) => {
    const source = linkedHere(shown)
    return source ? [{ ...shown, source }] : []
  })
  const service = (provider: GoogleProvider) => sourceName(t, provider)
  const words = { name, domain: site.domain }
  const first = linked[0]
  const daily = useDaily(first ? googleFeatures[first.provider] : 'googleSearch', first?.source)
  const settled = !!asked && !!linkedHere(asked) && !(answer?.google && link.choosable.length > 0)

  // The first sign-in asks for every service that has nothing connected yet, a further one only
  // for what the first one did not bring.
  const open = rows.filter(({ row }) => row.state !== 'linked')
  const lacking = open.filter(({ row }) => row.state !== 'choose')
  const vacant = lacking.length ? lacking : open
  function signIn(wanted: GoogleShown[] = vacant, change = false) {
    const [one, two] = wanted
    if (one) login.add(two ? [one.provider, two.provider] : [one.provider], link.accounts, change)
  }
  const expired = rows.find(({ row }) => row.state === 'expired' && row.account)
  function sign() {
    if (expired?.row.state === 'expired' && expired.row.account)
      login.renew(expired.provider, expired.row.account)
    else signIn()
  }

  // What the sign-in brought, in one sentence. Everything in it comes from the server.
  function told(): Said {
    if (login.error) {
      const soon = login.error instanceof RequestError && login.error.code === 'unavailable'
      return {
        state: 'bad',
        say: (
          <>
            <strong>{t(soon ? 'gcSoon' : errorLabel(login.error))}.</strong> {soon && t('gcSoonNote')}
          </>
        ),
      }
    }
    if (link.choices.isFetching) return { state: 'busy', say: t('gsLookingFor', words) }
    if (answer?.google === 'cancelled') return { state: 'bad', say: t('gsCancelled') }
    if (answer?.google === 'failed')
      return {
        state: 'bad',
        say: (
          <>
            <strong>{t('gsSignFailed')}</strong>{' '}
            {t(
              answer.reason === 'other_account'
                ? 'gcOtherKept'
                : answer.reason
                  ? signInLabels[answer.reason]
                  : 'gcFailure',
            )}
          </>
        ),
      }
    const good = rows.filter(({ row }) => row.state === 'choose' || row.state === 'linked')
    const rest = rows.find((shown) => !good.includes(shown))
    if (!rest)
      return {
        state: 'ok',
        say: t('gsAllowed', { service: rows.map((row) => service(row.provider)).join(t('gsAnd')) }),
      }
    const { provider, row } = rest
    const about = { ...words, service: service(provider) }
    const state = good.length ? 'late' : 'bad'
    const later = good.length ? ' ' + t('gsOrOn') : ''
    if (row.state === 'missing') {
      if (!link.accounts.length)
        return { state: 'open', say: say(t('gsWhichGoogle'), { link: goTo(accountPages[provider]) }) }
      return {
        state,
        say: (
          <>
            <strong>{t('gsLeftOut', about)}</strong> {t('gsLeftOutFix', about)}
            {later}
          </>
        ),
      }
    }
    if (row.state === 'none')
      return {
        state,
        say: (
          <>
            <strong>{t('gsNotIn', about)}</strong>{' '}
            {say(t('gsNotInFix', about), { link: goTo(accountPages[provider]) })}
            {later}
          </>
        ),
      }
    if (row.state === 'expired')
      return { state, say: t(row.account ? 'gsExpired' : 'gcExpiredOther', about) }
    if (row.state === 'failed')
      return {
        state,
        say: (
          <>
            {t(googleFailures[row.issue])}{' '}
            {say(t('gsRetry'), { again: press(() => link.search(false)) })}
          </>
        ),
      }
    return { state: 'busy', say: t('gsLookingFor', words) }
  }
  const result = told()
  const letter = data.identity.name.slice(0, 1).toUpperCase()
  const signPage: GuidePage = {
    title: t('gsSignTitle', words),
    why: t(asked?.list.testing ? 'gsTesting' : 'gsReadsOnly'),
    todo: [
      { sign: t('gsSignTitle', words), busy: login.pending, run: sign },
      say(t('gsTakeAccount', words)),
      t(vacant.length > 1 ? 'gsBothTicks' : 'gsOneTick'),
    ],
    state: result.state,
    picture: (from) => (
      <Sketch host="accounts.google.com" first={from}>
        <SketchPerson n={from + 1} letter={letter} />
        <SketchTicks
          n={from + 2}
          label={t('gsTicksLabel')}
          items={(vacant.length ? vacant : rows).map((row) => brief[row.provider])}
          missing={answer?.missing && brief[answer.missing]}
        />
      </Sketch>
    ),
    body: () => <GuideResult state={result.state}>{result.say}</GuideResult>,
  }

  const trouble = Object.values(link.troubles).find((text) => text !== undefined)
  const matchPage: GuidePage = {
    title: t('gsBelongs', words),
    why: t(link.choosable.every(({ row }) => row.best) ? 'gsPreselected' : 'gsChooseFitting'),
    state: link.ready ? 'ok' : trouble ? 'bad' : 'open',
    before: { label: t('gcConfirm'), run: () => link.connect() },
    picture: () => <Figures sources={linked.map(({ source }) => source)} icon="search" />,
    body: () => (
      <>
        <GuideFields>
          {link.choosable.map(({ provider, row }) => (
            <Match key={provider} link={link} provider={provider} row={row} label={service(provider)} />
          ))}
        </GuideFields>
        <GuideResult state={trouble ? 'bad' : 'open'}>
          {trouble ??
            say(t('gsNotListed'), {
              other: press(() =>
                signIn(rows.filter(({ row }) => row.state === 'choose' || !linked.length)),
              ),
            })}
        </GuideResult>
      </>
    ),
  }

  // Another account for the same property. The numbers so far stay.
  function changePage({ provider, source, list }: (typeof linked)[number]): GuidePage {
    const choice = link.choices.data?.[provider]
    const found = choice?.ok ? choice.found : undefined
    const current = found?.current
    const matches = found?.matches.filter((match) => match.target === source.target) ?? []
    const back = returnedAccount(link.rows, provider, answer?.google)
    const value =
      picked || (matches.some((match) => match.account === back) ? (back ?? '') : (current ?? ''))
    const other = matches.find((match) => match.account === value && match.account !== current)
    const failed = link.troubles[provider]
    const lost = !!back && back !== current && !matches.some((match) => match.account === back)
    const state: GuideState = other ? 'ok' : failed || lost ? 'bad' : 'open'
    return {
      title: t('gsWhichAccount', { service: service(provider) }),
      why: t('gsDataStays'),
      changed: t('gsDataStays'),
      todo: [
        {
          sign: t('gsOtherAccount'),
          busy: login.pending,
          run: () => login.add([provider], link.accounts, true),
        },
      ],
      state,
      ...(other && {
        before: { label: t('gsTakeOver'), run: () => link.replace(provider, other, source.id) },
      }),
      picture: (from) => (
        <Sketch host="accounts.google.com" first={from}>
          <SketchPerson letter={letter} />
          <SketchPerson letter="+" />
        </Sketch>
      ),
      body: () => (
        <>
          {matches.length > 1 && (
            <ChoiceRows
              legend={t('gsWhichAccount', { service: service(provider) })}
              options={matches.slice(0, 4).map((match) => {
                const account = list.accounts.find((row) => row.id === match.account)
                return {
                  value: match.account,
                  title: account ? accountName(account, list.accounts, locale) : match.name,
                  note: match.account === current ? t('gsInUse') : undefined,
                }
              })}
              value={value}
              change={pick}
            />
          )}
          <GuideResult state={failed || lost ? 'bad' : 'open'}>
            {failed ??
              (lost
                ? t('gsNotIn', { ...words, service: service(provider) })
                : t('gsSameSite', { target: targetName(source) }))}
          </GuideResult>
        </>
      ),
    }
  }

  const check = () => {
    setBusy(true)
    setLooked(undefined)
    const read = async (): Promise<Said> => {
      let late = false
      for (const { provider, source } of linked) {
        const { source: next } = await client.sourceRefresh({
          feature: googleFeatures[provider],
          id: source.id,
          automatic: false,
        })
        if (!next) continue
        late ||= unread(source, next)
        link.join((before) => ({ ...before, [provider]: next }))
        const issue = sourceTrouble(next)
        if (issue) return { state: 'bad', say: t(issue, { ...words, name: service(provider) }) }
      }
      feed.refresh()
      return late ? { state: 'late', say: t('gsJustNow') } : { state: 'ok', say: t('gsArrives', words) }
    }
    read()
      .then(setLooked, (error: unknown) => setLooked({ state: 'bad', say: t(errorLabel(error)) }))
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  // Back from a renewed sign-in, the numbers are read once more at once.
  const renewed = !!answer?.google && !visit.change && linked.some(({ source }) => source.failure)
  useEffect(() => {
    if (renewed) check()
    // Only the way back from Google starts this, not every new answer.
  }, [])

  const broken = linked.find(({ source, row }) => sourceTrouble(source) || row.state === 'expired')
  const account = linked.flatMap(({ provider, list }) => {
    const choice = link.choices.data?.[provider]
    const id = choice?.ok ? choice.found.current : undefined
    const own = list.accounts.find((row) => row.id === id && row.own)
    return own ? [{ provider, ...own }] : []
  })
  const shared = account.length > 0 && account.every((row) => row.shared)
  const sharing = account.length > 0 && (
    <ShareRow
      on={shared}
      busy={share.pending}
      change={() =>
        share.run(
          async () => {
            for (const { provider, id, label } of account)
              await client.googleChange({ provider, label, shared: !shared, account: id })
          },
          () => {
            link.start.refetch().catch(() => undefined)
          },
        )
      }
    />
  )
  const numbers = {
    label: t('gsShowNumbers'),
    primary: true,
    run: () => {
      close(true)
      openSite(site, '/uebersicht', { tab: first?.provider === 'ga4' ? 'besucher' : 'google' })
    },
  }
  const figures = <Figures sources={linked.map(({ source }) => source)} icon="search" />
  const named = (id: string) => linked.find(({ provider }) => provider === id)

  return (
    <>
      <Guide
        tone="website"
        name={name}
        settled={settled}
        first={visit.change && settled && (!broken || answer?.google) ? asked?.provider : undefined}
        steps={(changing) => {
          const change = changing ? named(changing) : undefined
          if (change)
            return [
              { id: change.provider, label: t('gsAccount'), done: false, pages: [changePage(change)] },
            ]
          const steps: GuideStep[] = [
            {
              id: 'login',
              label: t('gsStepSign'),
              done: result.state === 'ok',
              pages: [signPage],
            },
            {
              id: 'property',
              label: t('gsStepMatch'),
              done: !link.choosable.length && linked.length > 0,
              pages: [matchPage],
            },
          ]
          return steps
        }}
        end={{
          title: t('gsLinked', words),
          why: <DailyWords daily={daily} />,
          picture: figures,
          body: (
            <>
              <GuideRecap
                facts={linked.map(({ provider, source }) => ({
                  id: provider,
                  label: service(provider),
                  value: targetName(source),
                }))}
              />
              {sharing}
            </>
          ),
          left: <GuideQuiet label={t('payFinish')} run={() => close(true)} />,
          main: numbers,
        }}
        overview={(change) => {
          const issue = broken && (sourceTrouble(broken.source) ?? 'gsNoAccess')
          const back = answer?.google === 'failed' || answer?.google === 'cancelled'
          const line: Said | undefined =
            looked ??
            (back ? result : undefined) ??
            (broken && issue
              ? { state: 'bad', say: t(issue, { ...words, name: service(broken.provider) }) }
              : undefined)
          const facts: GuideFact[] = rows.map((shown) => {
            const { provider } = shown
            const source = linkedHere(shown)
            const label = service(provider)
            const state = shown === broken || !source ? ('late' as const) : ('ok' as const)
            return {
              id: provider,
              label,
              state,
              value: source ? targetName(source) : t('gsNotLinked'),
              action: source ? (
                <Change label={label} run={() => change(provider)} />
              ) : (
                <Change label={label} words={t('gcConfirm')} run={() => signIn([shown])} />
              ),
            }
          })
          if (first)
            facts.push({
              id: 'numbers',
              label: t('gsLastNumbers'),
              value: first.source.fetchedAt
                ? displayDate(first.source.fetchedAt, locale)
                : t('gsNoNumbers'),
              ...(broken && { state: 'late' as const }),
            })
          const again = { label: t(broken ? 'gdCheckAgain' : 'gsCheckNow'), run: check, busy }
          const access = broken && (broken.row.state === 'expired' || broken.source.failure === 'access')
          const anew = {
            label: t('gsSignAgain'),
            disabled: login.pending || busy,
            run: () => {
              if (broken?.row.state === 'expired' && broken.row.account)
                login.renew(broken.provider, broken.row.account)
              else if (broken) change(broken.provider)
            },
          }
          return {
            title: t(broken ? 'gsBroken' : 'gsLinked', words),
            why: broken ? t('gsDataStays') : <DailyWords daily={daily} />,
            picture: <LinkPicture icon="search" state={broken ? 'late' : 'ok'} />,
            body: (
              <>
                <GuideFacts facts={facts} />
                {!broken && sharing}
                {(busy || line || login.error) && (
                  <GuideResult state={busy ? 'busy' : login.error ? 'bad' : (line?.state ?? 'open')}>
                    {busy
                      ? t('gdAsking', { name })
                      : login.error
                        ? t(errorLabel(login.error))
                        : line?.say}
                  </GuideResult>
                )}
              </>
            ),
            left: <GuideQuiet label={t('gsDrop')} run={() => remove(true)} />,
            ...(!broken
              ? { main: again }
              : access
                ? { back: again, main: { ...anew, primary: true } }
                : { back: anew, main: { ...again, primary: true } }),
          }
        }}
        close={() => close(Object.keys(link.joined).length > 0)}
      />
      {removing && first && (
        <RemovalDialog
          title={t('gsDropGoogle')}
          label={linked.map(({ provider }) => service(provider)).join(t('gsAnd'))}
          text={t('scDropHint', { domain: site.domain })}
          send={async () => {
            for (const { provider, source } of linked)
              await client.removeConnection({
                kind: 'website',
                feature: googleFeatures[provider],
                id: source.id,
              })
            close(true)
          }}
          close={() => remove(false)}
        />
      )}
    </>
  )
}
// The picture has little room.
const brief = { gsc: 'Search Console', ga4: 'Analytics' } as const satisfies Record<
  GoogleProvider,
  string
>
const targetName = (source: Connection) =>
  source.provider === 'gsc' ? source.label.replace('sc-domain:', '') : source.label

function Match({
  link,
  provider,
  row,
  label,
}: {
  link: GoogleLink
  provider: GoogleProvider
  row: GoogleLink['choosable'][number]['row']
  label: string
}) {
  const { t } = usePage()
  const text = useMatchText(row.accounts)
  const { matches, best } = row
  const names = matches.map((match) => text(match).name)
  // The names of the properties. Only equal ones need their number or account beside them.
  const items = matches.map((match, index) => {
    const { name: title, covers, account } = text(match)
    const twin = names.some((other, at) => at !== index && other === title)
    const same = matches.some((other, at) => at !== index && other.target === match.target)
    return { value: matchKey(match), label: twin ? title + ' · ' + (same ? account : covers) : title }
  })
  return (
    <GuideField label={label} named action={<></>}>
      <Select
        face={<Icon name="expand" />}
        label={t('gcProperty', { service: label })}
        value={link.choice(provider, row).value}
        options={[
          ...(best ? [] : [{ value: undecided, label: t('gcPick') }]),
          ...items,
          { value: skipped, label: t('gcSkip') },
        ]}
        change={(value) => link.pick(provider, value)}
      />
    </GuideField>
  )
}

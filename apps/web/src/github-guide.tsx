import { useState } from 'react'
import {
  ChoiceRows,
  GuideEntry,
  GuideFacts,
  GuideField,
  GuideFields,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchEnd,
  SketchGroup,
  SketchBox,
  SketchPush,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { Guide, type GuidePage, type GuideStep } from './guide-flow.tsx'
import { Give, goTo, onDay, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { serviceLinks } from './provider-links.ts'
import { registerGithubApp, useGithubSetup, type Place } from './repository-api.ts'

const start = 'node dist/cf.mjs github --home "$HOME/crawl/instance"'
// What GitHub answered after the app was to be created.
const failures: Partial<Record<string, Label>> = {
  failed: 'gxHubFailed',
  cancelled: 'oauthCancelled',
}

// The app with which every website of the installation proposes its changes on GitHub.
export function GithubSetUp({
  place,
  canInvite = false,
  from,
  returned,
  ...way
}: {
  // The website somebody came for. After the app its project follows right away.
  place?: Place | undefined
  // Somebody else may share the project of that website.
  canInvite?: boolean
  // Where GitHub leads back to. Without it: the website.
  from?: 'settings' | undefined
  // What GitHub said, as the address reports it.
  returned?: string | undefined
  sheet?: number | undefined
  turn?: ((sheet: number | undefined) => void) | undefined
  close: () => void
}) {
  const { data, locale, t } = useSessionPage()
  const { session } = data.identity
  const { data: setup, load, put, saveHook } = useGithubSetup()
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [hookError, setHookError] = useState<Label>()
  const [looking, setLooking] = useState(false)
  const [silent, setSilent] = useState(false)
  const [owner, setOwner] = useState<'mine' | 'org'>('mine')
  const [who, setWho] = useState<'me' | 'customer'>('me')
  const [account, setAccount] = useState('')
  const [leaving, leave] = useState(false)
  const [failed, setFailed] = useState<Label | undefined>(() =>
    returned ? failures[returned] : undefined,
  )
  if (!setup) return null
  const version = setup.hookVersion
  const save = (next: string | null) => {
    if (version === undefined || saving) return
    setSaving(true)
    setHookError(undefined)
    saveHook(version, next)
      .then((result) => {
        put(result)
        setSecret('')
      })
      .catch((error: unknown) => setHookError(errorLabel(error)))
      .finally(() => setSaving(false))
  }
  const step = (id: string) => setup.steps.find((entry) => entry.id === id)
  const off = step('app')?.reason === 'unavailable'
  const made = step('app')?.state === 'done'
  const filed = step('app')?.copy.some(({ id, value }) => id === 'source' && value === 'file')
  const installed = step('installation')
  const name = 'GitHub'

  // The service answers, or it still does not.
  function look() {
    setLooking(true)
    setSilent(false)
    load()
      .then((next) => {
        const still = next.steps.some(({ reason }) => reason === 'unavailable')
        // Only a page loaded after the service started may post to GitHub.
        if (off && !still) return location.reload()
        put(next)
        setSilent(still)
        setLooking(false)
      })
      .catch(() => {
        setSilent(true)
        setLooking(false)
      })
  }
  const target = account.trim()
  const ready = owner === 'mine' || /^[A-Za-z0-9-]{1,39}$/.test(target)
  function create() {
    if (!ready) return
    leave(true)
    setFailed(undefined)
    registerGithubApp(session, {
      ...(place && { workspaceId: place.workspaceId, ...(from && { from }) }),
      ...(owner === 'org' && { account: target }),
      ...(place && who === 'customer' && { customer: true }),
    }).catch((error: unknown) => {
      leave(false)
      setFailed(errorLabel(error))
    })
  }

  const services: GuidePage = {
    title: t('gxHubStartTitle'),
    why: t('gxHubStartWhy'),
    todo: [
      t('gxHubFolder'),
      say(t('gxHubRun'), { command: <Give value={start} words={t('gxHubCommand')} /> }),
    ],
    picture: (first) => (
      <Sketch host={t('gxHubTerminal')}>
        <SketchGroup n={first + 1}>
          <SketchBox value={start} />
        </SketchGroup>
      </Sketch>
    ),
    state: looking ? 'busy' : !off ? 'ok' : silent ? 'bad' : 'open',
    act: { label: t('gdCheck'), again: t('gdCheckAgain'), run: look },
    body: () => (
      <GuideResult state={looking ? 'busy' : !off ? 'ok' : silent ? 'bad' : 'open'}>
        {looking
          ? t('gdAsking', { name: t('gxHubService') })
          : !off
            ? t('gxHubRuns')
            : silent
              ? say(t('gxHubSilent'))
              : t('gxHubPath')}
      </GuideResult>
    ),
  }
  const register: GuidePage = {
    title: t('gxHubTitle'),
    why: t('gxHubWhy'),
    // Once the app exists, the window opens as its overview.
    state: leaving ? 'busy' : failed ? 'bad' : 'open',
    todo: [
      ...(ready ? [{ sign: t('gxHubCreate'), busy: leaving, run: create }] : [t('gxHubNameIt')]),
      say(t('gxHubConfirm')),
    ],
    picture: (first) => (
      <Sketch host="github.com" first={first}>
        <SketchBox label="GitHub App name" value="Crawl Foundry …" />
        <SketchEnd>
          <SketchPush n={first + 1}>Create GitHub App</SketchPush>
        </SketchEnd>
      </Sketch>
    ),
    body: () => (
      <>
        <ChoiceRows
          legend={t('ghSetupWhere')}
          value={owner}
          options={[
            { value: 'mine', title: t('ghSetupMine') },
            { value: 'org', title: t('ghSetupOrg') },
          ]}
          change={(next) => setOwner(next === 'org' ? next : 'mine')}
        />
        {owner === 'org' && (
          <GuideFields>
            <GuideField label={t('ghSetupName')} state="open">
              <GuideEntry
                name="guide-account"
                maxLength={39}
                value={account}
                placeholder={t('ghSetupName')}
                onChange={(event) => setAccount(event.target.value)}
              />
            </GuideField>
          </GuideFields>
        )}
        <GuideResult state={leaving ? 'busy' : failed ? 'bad' : 'open'}>
          {leaving ? t('gdMoment') : failed ? <strong>{t(failed)}</strong> : t('gxHubKeys')}
        </GuideResult>
      </>
    ),
  }
  const people: GuidePage = {
    title: t('gkWho'),
    why: t(who === 'customer' ? 'gkCustomerHint' : 'gkMeHint'),
    picture: () => <LinkPicture icon="layers" state="open" />,
    body: () => (
      <ChoiceRows
        legend={t('gkWho')}
        value={who}
        options={[
          { value: 'me', title: t('gkMe') },
          { value: 'customer', title: t('gkCustomer') },
        ]}
        change={(next) => setWho(next === 'customer' ? next : 'me')}
      />
    ),
  }
  const steps = (): GuideStep[] => [
    { id: 'service', label: t('gxHubServiceStep'), done: !off, pages: [services] },
    {
      id: 'app',
      label: t('gxApp'),
      done: made,
      pages: place && canInvite ? [people, register] : [register],
    },
  ]
  const facts = [
    {
      id: 'app',
      label: t('gxApp'),
      value: t(filed ? 'gxFiled' : 'gxHubAppMade'),
    },
    {
      id: 'installation',
      label: t('gxHubAccounts'),
      value: installed?.checkedAt
        ? t('gxHubSince', { date: onDay(installed.checkedAt, locale) })
        : t(installed?.state === 'done' ? 'gxHubLinked' : 'gxHubNone'),
    },
  ]
  const rest = {
    title: t('gxOpenToAll', { name }),
    why: t('gxHubDone'),
    picture: <LinkPicture icon="layers" state="ok" />,
  }
  return (
    <Guide
      {...way}
      name={name}
      steps={steps}
      end={{ ...rest, body: <GuideRecap facts={facts} /> }}
      overview={() => ({
        ...rest,
        body: (
          <>
            <GuideFacts facts={facts} />
            {version !== undefined && (
              <GuideFields>
                <GuideField label={t('ghHook')} state={version ? 'ok' : 'open'}>
                  <GuideEntry
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    maxLength={256}
                    disabled={saving}
                    placeholder={t(version ? 'ghHookSet' : 'ghHookSecret')}
                    onChange={(event) => setSecret(event.target.value)}
                  />
                </GuideField>
                <GuideResult state={hookError ? 'bad' : 'open'}>
                  {hookError ? t(hookError) : t('ghHookHelp')}
                </GuideResult>
                <GuideQuiet
                  label={t('ghHookSave')}
                  disabled={saving || secret.length < 32}
                  run={() => save(secret)}
                />
                {version > 0 && (
                  <GuideQuiet label={t('ghHookStop')} disabled={saving} run={() => save(null)} />
                )}
              </GuideFields>
            )}
            <GuideResult state="open">
              {say(t('gxHubGrants'), { page: goTo(serviceLinks.github.grants) })}
            </GuideResult>
          </>
        ),
        left: <GuideQuiet label={t('gdCheckNow')} disabled={looking} run={look} />,
      })}
    />
  )
}

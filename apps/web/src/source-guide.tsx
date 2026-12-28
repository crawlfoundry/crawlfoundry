import { useState, type ReactNode } from 'react'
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
  SketchBox,
  SketchEnd,
  SketchGroup,
  SketchHead,
  SketchOptions,
  SketchPush,
} from '@crawlfoundry/ui'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { RemovalDialog } from './removal-dialog.tsx'
import { displayDate, usePage } from './context.ts'
import { useGuideFields, type GuideAnswer, type GuideInput } from './guide-fields.tsx'
import { Figures } from './guide-figures.tsx'
import { Guide, type GuidePage, type GuideTask } from './guide-flow.tsx'
import { press, say } from './guide-say.tsx'
import { serviceLinks } from './provider-links.ts'
import { Change, DailyWords, useDaily, wrong } from './site-parts.tsx'
import {
  fullAddress,
  needsAccess,
  sourceTrouble,
  useSourceLink,
  type Home,
  type SourceKind,
} from './source-link.ts'

export const sourceIcons = {
  umami: 'activity',
  plausible: 'chart',
  matomo: 'chart',
  cloudflare: 'globe',
} as const satisfies Record<SourceKind, string>
// The page of a Matomo where tokens are made (plugins/UsersManager/Menu.php).
const matomoTokens = (address: string) =>
  address.replace(/\/index\.php$/, '') + '/index.php?module=UsersManager&action=userSecurity'

// One of the services that count visitors, for one website: where it runs, its key, and what the
// server found with it.
export function SourceGuide({
  kind,
  state,
  put,
  close,
}: {
  kind: SourceKind
  state: SourceState
  put: (next: SourceState) => void
  close: (done: boolean) => void
}) {
  const { t, locale, site, client, openSite } = usePage()
  const link = useSourceLink(kind, state, put)
  const { name, words, source, choices, target } = link
  const linkedOnly = kind === 'umami' && state.linkedOnly
  const [home, live] = useState<Home>(linkedOnly ? 'linked' : kind === 'matomo' ? 'server' : 'cloud')
  const [typed, type] = useState('')
  const [left, leave] = useState(false)
  const [many, setMany] = useState(false)
  const [picked, setPicked] = useState<GuideAnswer>()
  const [looked, setLooked] = useState<GuideAnswer>()
  const [busy, setBusy] = useState(false)
  const [removing, remove] = useState(false)
  const daily = useDaily('monitoring', source)
  const address = home === 'server' ? fullAddress(typed) : undefined
  const login = kind === 'umami' && home === 'server'
  const inputs: GuideInput[] = login
    ? [
        { id: 'user', label: t('scUser'), secret: false },
        { id: 'password', label: t('scPass') },
      ]
    : [
        ...(many ? [{ id: 'account', label: t('gsAccountId'), secret: false }] : []),
        { id: 'key', label: t(kind === 'matomo' || kind === 'cloudflare' ? 'gsToken' : 'gsKey') },
      ]
  // Whoever has several accounts at Cloudflare names the right one, also after a refusal.
  const accounts =
    kind === 'cloudflare' && !many
      ? say(t('gsManyAccounts'), { more: press(() => setMany(true)) })
      : undefined
  const fields = useGuideFields(inputs, async (values) => {
    const answer = await link.check(home, { ...values, ...(address && { address }) })
    if (!accounts || answer.state !== 'bad' || answer.reason === 'unavailable') return answer
    return {
      ...answer,
      say: (
        <>
          {answer.say} {accounts}
        </>
      ),
    }
  })
  const settle = async (run: () => Promise<GuideAnswer | undefined>) => {
    setPicked(undefined)
    const answer = await run().catch(() => wrong(t('gsFailed')))
    if (answer?.state === 'bad') setPicked(answer)
    return answer !== undefined && answer.state !== 'bad'
  }

  const homes = [
    ...(state.linkedSite && kind === 'umami'
      ? [{ value: 'linked', title: t('gsHere'), note: t('gsHereNote') }]
      : []),
    {
      value: 'cloud',
      title: kind === 'umami' ? 'Umami Cloud' : 'Plausible Cloud',
      note: kind === 'umami' ? 'cloud.umami.is' : 'plausible.io',
    },
    { value: 'server', title: t('gsOwnServer'), note: t('gsOwnServerNote') },
  ].filter((item) => !linkedOnly || item.value === 'linked')
  const odd = left && !!typed && !address
  const where: GuidePage = {
    title: linkedOnly ? t('gsExisting') : t('gsWhere', words),
    why: t(linkedOnly ? 'gsExistingWhy' : kind === 'matomo' ? 'gsWhereAddress' : 'gsWhereWhy'),
    entered: !!typed,
    state: home !== 'server' || address ? 'ok' : odd ? 'bad' : 'open',
    ...(home === 'linked' &&
      state.linkedSite && {
        before: {
          label: t('gcConfirm'),
          run: () => settle(() => link.linked(state.linkedSite ?? '')),
        },
      }),
    picture: () => <LinkPicture icon={sourceIcons[kind]} state="open" />,
    body: () => (
      <>
        {kind !== 'matomo' && (
          <ChoiceRows
            legend={t('gsWhere', words)}
            options={homes}
            value={home}
            change={(next) => {
              fields.reset()
              setPicked(undefined)
              live(next as Home)
            }}
          />
        )}
        {home === 'server' && (
          <GuideFields>
            <GuideField label={t('gsAddress')} named state={odd ? 'bad' : 'open'}>
              <GuideEntry
                type="url"
                name="guide-address"
                maxLength={512}
                value={typed}
                placeholder={`https://${kind}.example.com`}
                aria-invalid={odd || undefined}
                onChange={(event) => {
                  leave(false)
                  type(event.target.value)
                }}
                onBlur={() => leave(true)}
              />
            </GuideField>
          </GuideFields>
        )}
        {home === 'server' && (
          <GuideResult state={odd ? 'bad' : 'open'}>
            {t(odd ? 'gsAddressOdd' : 'gsAddressHint')}
          </GuideResult>
        )}
        {home === 'linked' && picked && <GuideResult state={picked.state}>{picked.say}</GuideResult>}
      </>
    ),
  }

  const open = (href: string): GuideTask => ({ open: t('gvOpen', { name }), href })
  const once = t('gsCopyOnce')
  const ways: Record<SourceKind, { title: string; why: string; todo: GuideTask[]; sketch: Sketched }> = {
    umami: login
      ? {
          title: t('gsLoginTitle', words),
          why: t('gsEncrypted'),
          todo: [t('gsLoginTake', words), say(t('gsLoginRight', words))],
          sketch: (first) => (
            <Sketch host={hostOf(address)}>
              <SketchGroup n={first}>
                <SketchBox label="Username" value={t('gsReader')} />
                <SketchBox label="Password" value="••••••••••••" />
              </SketchGroup>
              <SketchOptions n={first + 1} label="Role" chosen="View only" others={['User', 'Admin']} />
            </Sketch>
          ),
        }
      : {
          title: t('gsKeyTitle', words),
          why: t('gsEncrypted'),
          todo: [open(serviceLinks.umami.account), say(t('gsUmamiPlace')), say(t('gsUmamiKey'))],
          sketch: (first) => (
            <Sketch host="cloud.umami.is" first={first}>
              <SketchHead title="Settings" />
              <SketchGroup n={first + 1}>
                <strong>API keys</strong>
              </SketchGroup>
              <SketchEnd>
                <SketchPush n={first + 2} icon="plus">
                  Create key
                </SketchPush>
              </SketchEnd>
            </Sketch>
          ),
        },
    plausible: {
      title: t('gsKeyTitle', words),
      why: t('gsEncrypted'),
      todo: [
        open(address ? address + '/settings/api-keys' : serviceLinks.plausible.key),
        say(t('gsPlausibleKey')),
        once,
      ],
      sketch: (first) => (
        <Sketch host={address ? hostOf(address) : 'plausible.io'} first={first}>
          <SketchHead title="API Keys">
            <SketchPush n={first + 1}>New API Key</SketchPush>
          </SketchHead>
          <SketchGroup n={first + 2}>
            <SketchBox label="Stats API" value="••••••••••••" copy />
          </SketchGroup>
        </Sketch>
      ),
    },
    matomo: {
      title: t('gsTokenTitle', words),
      why: t('gsEncrypted'),
      todo: [open(matomoTokens(address ?? '')), say(t('gsMatomoToken')), once],
      sketch: (first) => (
        <Sketch host={hostOf(address)} first={first}>
          <SketchHead title="Auth tokens">
            <SketchPush n={first + 1}>Create new token</SketchPush>
          </SketchHead>
          <SketchGroup n={first + 2}>
            <SketchBox value="••••••••••••" copy />
          </SketchGroup>
        </Sketch>
      ),
    },
    cloudflare: {
      title: t('gsTokenTitle', words),
      why: t('gsCloudflareWhy'),
      todo: [open(serviceLinks.cloudflare.token), say(t('gsCloudflareToken')), once],
      sketch: (first) => (
        <Sketch host="dash.cloudflare.com" first={first}>
          <SketchBox label="Permissions" value="Account Analytics · Read" />
          <SketchEnd>
            <SketchPush n={first + 1}>Continue to summary</SketchPush>
          </SketchEnd>
          <SketchGroup n={first + 2}>
            <SketchBox label="API token" value="••••••••••••" copy />
          </SketchGroup>
        </Sketch>
      ),
    },
  }
  const way = ways[kind]
  const key: GuidePage = {
    ...fields.page({
      hint: accounts ?? t('gsReadsOnly'),
      checking: t('gdAsking', { name }),
    }),
    title: way.title,
    why: way.why,
    changed: t('gsDataStays'),
    todo: way.todo,
    picture: way.sketch,
  }
  const which: GuidePage = {
    title: t('gsWhich', words),
    why: t('gsWhichWhy', words),
    state: 'ok',
    before: { label: t('gcConfirm'), run: () => settle(() => link.choose(home)) },
    picture: () => <LinkPicture icon={sourceIcons[kind]} state="open" />,
    body: () => (
      <>
        <ChoiceRows
          legend={t('gsWhich', words)}
          options={choices.slice(0, 5).map((item) => ({
            value: item.id,
            title: item.name,
            note: item.id === item.name ? undefined : item.id,
          }))}
          value={target}
          change={link.aim}
        />
        {picked && <GuideResult state={picked.state}>{picked.say}</GuideResult>}
      </>
    ),
  }

  const trouble = source && sourceTrouble(source)
  const line = looked ?? (trouble ? { state: 'bad' as const, say: t(trouble, words) } : undefined)
  const check = () => {
    setBusy(true)
    link
      .again()
      .then(setLooked, () => setLooked(wrong(t('gsFailed'))))
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  const numbers = {
    label: t('gsShowNumbers'),
    primary: true,
    run: () => {
      close(true)
      openSite(site, '/uebersicht', { tab: 'besucher' })
    },
  }
  return (
    <>
      <Guide
        tone="website"
        name={name}
        steps={(changing) => [
          {
            id: 'access',
            label: t('gxAccess'),
            done: changing ? false : !!source || link.joined,
            pages: [
              ...(kind === 'cloudflare' ? [] : [where]),
              ...(home === 'linked' ? [] : [key]),
              ...(choices.length > 1 ? [which] : []),
            ],
          },
        ]}
        settled={!!source}
        end={{
          title: t('gsLinked', words),
          why: <DailyWords daily={daily} />,
          picture: <Figures sources={source ? [source] : []} icon={sourceIcons[kind]} />,
          body: (
            <GuideRecap
              facts={[
                { id: 'site', label: 'Website', value: source?.label ?? site.domain },
                { id: 'access', label: t('gxAccess'), value: t('gsStored') },
              ]}
            />
          ),
          left: <GuideQuiet label={t('payFinish')} run={() => close(true)} />,
          main: numbers,
        }}
        overview={(change) => {
          const renew = () => {
            fields.reset()
            setLooked(undefined)
            change('access')
          }
          const again = { label: t('gdCheckAgain'), run: check, busy }
          const anew = { label: t('gsAnew'), run: renew, disabled: busy }
          const access = !!source && needsAccess(source)
          return {
            title: t(trouble ? 'gsBroken' : 'gsLinked', words),
            why: trouble ? t('gsDataStays') : <DailyWords daily={daily} />,
            picture: <LinkPicture icon={sourceIcons[kind]} state={trouble ? 'late' : 'ok'} />,
            body: (
              <>
                <GuideFacts
                  facts={[
                    { id: 'site', label: 'Website', value: source?.label ?? site.domain },
                    {
                      id: 'numbers',
                      label: t('gsLastNumbers'),
                      value: source?.fetchedAt
                        ? displayDate(source.fetchedAt, locale)
                        : t('gsNoNumbers'),
                      ...(trouble && { state: 'late' as const }),
                    },
                    {
                      id: 'access',
                      label: t('gxAccess'),
                      value: t('gsStored'),
                      ...(trouble
                        ? { state: 'late' as const }
                        : { action: <Change label={t('gxAccess')} run={renew} /> }),
                    },
                  ]}
                />
                {(busy || line) && (
                  <GuideResult state={busy ? 'busy' : (line?.state ?? 'open')}>
                    {busy ? t('gdAsking', { name }) : line?.say}
                  </GuideResult>
                )}
              </>
            ),
            left: <GuideQuiet label={t('gsDrop')} run={() => remove(true)} />,
            ...(!trouble
              ? { main: { ...again, label: t('gsCheckNow') } }
              : access
                ? {
                    ...(!source.restored && { back: again }),
                    main: { ...anew, primary: true },
                  }
                : { back: anew, main: { ...again, primary: true } }),
          }
        }}
        close={() => close(link.joined)}
      />
      {removing && source && (
        <RemovalDialog
          title={t('scDrop')}
          label={source.label}
          text={t('scDropHint', { domain: site.domain })}
          send={async () => {
            const { id } = source
            await client.removeConnection({ kind: 'website', feature: 'monitoring', id })
            close(true)
          }}
          close={() => remove(false)}
        />
      )}
    </>
  )
}
type Sketched = (first: number) => ReactNode
const hostOf = (address?: string) => URL.parse(address ?? '')?.hostname ?? ''

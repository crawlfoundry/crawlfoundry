import { useState } from 'react'
import type { SignInImpact } from '@crawlfoundry/contracts/provider-settings'
import {
  GuideFacts,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  Sketch,
  SketchBox,
  SketchCard,
  SketchEnd,
  SketchGroup,
  SketchHead,
  SketchOptions,
  SketchPush,
  SketchTicks,
} from '@crawlfoundry/ui'
import { Form } from './form-dialog.tsx'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import { Guide, type GuidePage, type GuideStep } from './guide-flow.tsx'
import { Give, onDay, say } from './guide-say.tsx'
import { refused } from './payment-board.ts'
import { providerLinks } from './provider-links.ts'
import type { SignInAccess } from './sign-in-setup.tsx'

type Way = {
  sheet?: number | undefined
  turn?: ((sheet: number | undefined) => void) | undefined
  close: () => void
}
const app = 'Crawl Foundry'
const google = providerLinks.google
const bing = providerLinks.bing
const consoleHost = 'console.cloud.google.com'

// The access of the whole installation to Google or Bing. Every website signs in with it.
export function SignInGuide({ access, close, ...way }: Way & { access: SignInAccess }) {
  const { t, locale, kind, name, item, filed, stored, clientId, testing, probe } = access
  const [stopping, stop] = useState<SignInImpact>()
  const leave = () => {
    access.left()
    close()
  }
  const fields = useGuideFields(
    [
      {
        id: 'id',
        label: 'Client ID',
        secret: false,
        keep: true,
        stored: clientId,
      },
      { id: 'secret', label: kind === 'google' ? 'Client secret' : 'Client Secret' },
    ],
    async ({ id = '', secret = '' }): Promise<GuideAnswer> => {
      if (id === secret)
        return {
          state: 'bad',
          at: 'secret',
          again: 'paste',
          say: (
            <>
              <strong>{t('gxSame')}</strong> {t('gxSameFix')}
            </>
          ),
        }
      // Whoever comes this way has just published the app.
      return access.save({ clientId: id, secret, testing: false }, () => fields.retry())
    },
  )
  const [published, setPublished] = useState<GuideAnswer>()
  const keyPage = (known: boolean) => ({
    ...fields.page({
      hint: t(kind === 'google' ? 'gxIdEnds' : 'gxEncrypted'),
      checking: t('gdAsking', { name }),
      known: known ? { state: 'ok', say: t('gxStored') } : undefined,
    }),
  })

  // What Google and Bing show nobody asks for here. The server learns it from the access itself.
  const googleSteps = (changing: string | undefined): GuideStep[] => [
    {
      id: 'services',
      label: t('gxServices'),
      done: stored && changing !== 'services',
      outside: true,
      pages: [
        {
          title: t('gxServicesTitle'),
          why: say(t('gxServicesWhy')),
          todo: [
            { open: 'Search Console', href: google.searchApi },
            { open: 'Analytics Admin', href: google.adminApi },
            { open: 'Analytics Data', href: google.dataApi },
          ],
          picture: (first) => (
            <Sketch host={consoleHost}>
              {[
                'Google Search Console API',
                'Google Analytics Admin API',
                'Google Analytics Data API',
              ].map((service, index) => (
                <SketchCard key={service}>
                  <SketchHead title={service}>
                    <SketchPush n={first + index}>Enable</SketchPush>
                  </SketchHead>
                </SketchCard>
              ))}
            </Sketch>
          ),
        },
      ],
    },
    {
      id: 'app',
      label: t('gxApp'),
      done: stored && changing !== 'app',
      outside: true,
      pages: [
        {
          title: t('gxAppTitle'),
          why: t('gxAppWhy'),
          todo: [
            { open: t('gvOpen', { name }), href: google.app },
            say(t('gxAppStart')),
            say(t('gxAppName'), { name: <Give value={app} /> }),
          ],
          picture: (first) => (
            <Sketch host={consoleHost} first={first}>
              <SketchHead title="Google Auth Platform">
                <SketchPush n={first + 1}>Get started</SketchPush>
              </SketchHead>
              <SketchGroup n={first + 2}>
                <SketchBox label="App name" value={app} />
              </SketchGroup>
            </Sketch>
          ),
        },
        {
          title: t('gxAudienceTitle'),
          why: say(t('gxAudienceWhy')),
          todo: [say(t('gxAudience')), t('gxContact'), say(t('gxTerms'))],
          picture: (first) => (
            <Sketch host={consoleHost}>
              <SketchOptions n={first} label="Audience" chosen="External" others={['Internal']} />
              <SketchGroup n={first + 1}>
                <SketchBox label="Contact Information" value="name@example.com" />
              </SketchGroup>
              <SketchEnd>
                <SketchPush n={first + 2}>Create</SketchPush>
              </SketchEnd>
            </Sketch>
          ),
        },
      ],
    },
    {
      id: 'publish',
      label: t('gxPublish'),
      done: stored && !testing && changing !== 'publish',
      outside: !stored,
      pages: [
        {
          title: t('gxPublishTitle'),
          why: t('gxPublishWhy'),
          changed: t('gxPublishWhy'),
          todo: [{ open: t('gvOpen', { name }), href: google.publish }, say(t('gxPublishGo'))],
          // An access that was stored while the app was still being tested.
          ...(testing &&
            clientId && {
              before: {
                run: () =>
                  access
                    .save({ clientId, testing: false }, () => undefined)
                    .then((answer) => {
                      setPublished(answer.state === 'ok' ? undefined : answer)
                      return answer.state === 'ok'
                    }),
              },
              body: () =>
                published && <GuideResult state={published.state}>{published.say}</GuideResult>,
            }),
          picture: (first) => (
            <Sketch host={consoleHost} first={first}>
              <SketchCard>
                <SketchHead title="Publishing status" />
                <SketchHead title="Testing">
                  <SketchPush n={first + 1}>Publish app</SketchPush>
                </SketchHead>
              </SketchCard>
            </Sketch>
          ),
        },
      ],
    },
    {
      id: 'access',
      label: t('gxAccess'),
      done: stored && changing !== 'access',
      pages: [
        {
          title: t('gxClientTitle'),
          why: t('gxClientWhy'),
          todo: [
            { open: t('gvOpen', { name }), href: google.client },
            say(t('gxClientType')),
            say(t('gxClientBack'), {
              address: <Give value={access.callback} words={t('gxAddress')} />,
            }),
          ],
          picture: (first) => (
            <Sketch host={consoleHost} first={first}>
              <SketchHead title="Clients">
                <SketchPush n={first + 1} icon="plus">
                  Create client
                </SketchPush>
              </SketchHead>
              <SketchGroup n={first + 2}>
                <SketchBox label="Authorized redirect URIs" value={access.callback} />
              </SketchGroup>
            </Sketch>
          ),
        },
        {
          ...keyPage(stored && changing !== 'access'),
          title: t('gxPairTitle'),
          why: t('gxEncrypted'),
          todo: [say(t('gxPairCreate')), t('gxPairCopy')],
          picture: (first) => (
            <Sketch host={consoleHost}>
              <SketchEnd>
                <SketchPush n={first}>Create</SketchPush>
              </SketchEnd>
              <SketchGroup n={first + 1}>
                <SketchBox label="Client ID" value="1048….apps.googleusercontent.com" copy />
                <SketchBox label="Client secret" value="••••••••••••" copy />
              </SketchGroup>
            </Sketch>
          ),
        },
      ],
    },
  ]
  const bingSteps = (changing: string | undefined): GuideStep[] => [
    {
      id: 'client',
      label: t('gxCreate'),
      done: stored && changing !== 'client',
      outside: true,
      pages: [
        {
          title: t('gxBingTitle'),
          why: t('gxBingWhy'),
          todo: [
            { open: t('gvOpen', { name }), href: bing.client },
            say(t('gxBingTerms')),
            say(t('gxBingClient')),
          ],
          picture: (first) => (
            <Sketch host="bing.com/webmasters" first={first}>
              <SketchHead title="API Access" />
              <SketchTicks n={first + 1} items={[t('gxTermsWord')]} single />
              <SketchEnd>
                <SketchPush n={first + 2}>OAuth Client</SketchPush>
              </SketchEnd>
            </Sketch>
          ),
        },
        {
          title: t('gxBingNameTitle'),
          why: t('gxBingNameWhy'),
          todo: [
            say(t('gxBingName'), { name: <Give value={app} /> }),
            say(t('gxBingBack'), {
              address: <Give value={access.callback} words={t('gxAddress')} />,
            }),
          ],
          picture: (first) => (
            <Sketch host="bing.com/webmasters">
              <SketchHead title="OAuth Client" />
              <SketchGroup n={first}>
                <SketchBox label="Client Name" value={app} />
              </SketchGroup>
              <SketchGroup n={first + 1}>
                <SketchBox label="Redirect URI" value={access.callback} />
              </SketchGroup>
            </Sketch>
          ),
        },
      ],
    },
    {
      id: 'access',
      label: t('gxAccess'),
      done: stored && changing !== 'access',
      pages: [
        {
          ...keyPage(stored && changing !== 'access'),
          title: t('gxPairTitle'),
          why: t('gxBingPairWhy'),
          todo: [say(t('gxBingPick')), t('gxPairCopy')],
          picture: (first) => (
            <Sketch host="bing.com/webmasters">
              <SketchHead title="OAuth Client" />
              <SketchGroup n={first}>
                <strong>{app}</strong>
              </SketchGroup>
              <SketchGroup n={first + 1}>
                <SketchBox label="Client ID" value="4499…" copy />
                <SketchBox label="Client Secret" value="••••••••••••" copy />
              </SketchGroup>
            </Sketch>
          ),
        },
      ],
    },
  ]

  const line = (
    <GuideResult state={probe.state}>
      {probe.state === 'busy'
        ? t('gdAsking', { name })
        : (probe.answer?.say ?? t(probe.site ? 'gxProbeHint' : 'gxProbeNoSite'))}
    </GuideResult>
  )
  const again = probe.state !== 'open' && probe.state !== 'busy'
  const signIn = {
    sign: t(again ? 'gxSignAgain' : 'gxSignIn', { name }),
    busy: probe.state === 'busy',
    run: probe.signIn,
  }
  // Without a website nobody can sign in yet. The first one that does proves the access.
  const waits = !probe.site && probe.state === 'open'
  const probePage: GuidePage = {
    title: t('gxProbeTitle'),
    why: t('gxProbeWhy'),
    ...(!waits && {
      state: probe.state,
      todo:
        kind === 'google' ? [signIn, t('gxProbeWarn'), t('gxProbeTicks')] : [signIn, t('gxProbeAllow')],
    }),
    picture: (first) =>
      waits ? (
        <LinkPicture icon="shield" state="open" />
      ) : kind === 'google' ? (
        <Sketch host="accounts.google.com" first={first}>
          <SketchGroup n={first + 1}>
            <strong>{t('gxUnchecked')}</strong>
          </SketchGroup>
          <SketchTicks
            n={first + 2}
            label={app}
            items={[t('gxSeeSearch'), t('gxSeeAnalytics')]}
            single
          />
        </Sketch>
      ) : (
        <Sketch host="bing.com" first={first}>
          <SketchHead title={app} />
          <SketchEnd>
            <SketchPush n={first + 1}>{t('gxAllow')}</SketchPush>
          </SketchEnd>
        </Sketch>
      ),
    body: () => line,
  }
  const steps = (changing: string | undefined): GuideStep[] => [
    ...(kind === 'google' ? googleSteps(changing) : bingSteps(changing)),
    {
      id: 'probe',
      label: t('gxProbe'),
      done: probe.proven,
      pages: [probePage],
    },
  ]

  const checked = access.stepOf('login')?.checkedAt
  const facts = [
    {
      id: 'access',
      label: t('gxAccess'),
      value: filed ? t('gxFiled') : (clientId ?? ''),
    },
    ...(kind === 'google'
      ? [
          {
            id: 'publish',
            label: t('gxApp'),
            value: t(testing ? 'gxTesting' : 'gxPublic'),
            ...(testing && { state: 'late' as const }),
          },
        ]
      : []),
    {
      id: 'probe',
      label: t('gxProbe'),
      value: probe.proven
        ? checked
          ? t('gxProvenOn', { date: onDay(checked, locale) })
          : t('gxProven')
        : t('gxProbeOpen'),
    },
  ]
  const works = probe.state !== 'bad'
  const picture = <LinkPicture icon="shield" state={works ? 'ok' : 'late'} />
  const title = t(kind === 'google' ? 'gxGoogle' : 'gxBing')
  return (
    <>
      <Guide
        {...way}
        name={title}
        steps={steps}
        // Back from the trial its own page says how it went.
        settled={(filed || probe.proven) && !access.returned}
        first={undefined}
        end={{
          title: t('gxOpenToAll', { name }),
          why: t('gxOpenToAllWhy'),
          picture: <LinkPicture icon="shield" state="ok" />,
          body: <GuideRecap facts={facts} />,
        }}
        overview={(change) => ({
          title: t(works ? 'gxOpenToAll' : 'gxBroken', { name }),
          why: t(filed ? 'gxFiledWhy' : 'gvForAll'),
          picture,
          body: (
            <>
              <GuideFacts
                facts={facts.map((fact) => ({
                  ...fact,
                  ...(fact.id !== 'probe' &&
                    (fact.id !== 'publish' || testing) && {
                      action: (
                        <GuideQuiet
                          label={t('gdChange')}
                          about={`${fact.label}: ${t('gdChange')}`}
                          run={() => {
                            fields.reset()
                            change(fact.id)
                          }}
                        />
                      ),
                    }),
                }))}
              />
              {line}
            </>
          ),
          ...(item && {
            left: (
              <GuideQuiet
                label={t('gdRemove')}
                run={() => {
                  access
                    .impactOf()
                    .then(stop)
                    .catch(() => stop({ accounts: 0, connections: 0 }))
                }}
              />
            ),
          }),
          ...(probe.site && {
            main: {
              label: t('gxSignTry', { name }),
              run: probe.signIn,
              busy: probe.state === 'busy',
              primary: !works,
            },
          }),
        })}
        close={leave}
      />
      {stopping && (
        <Form
          title={t('gdRemoveTitle', { name: title })}
          label={t('gdRemove')}
          ready
          close={() => stop(undefined)}
          run={async () => {
            await access.remove(stopping)
            leave()
          }}
          failure={refused}
        >
          <p className="sub">{t('gxRemove', { name, count: stopping.connections })}</p>
        </Form>
      )}
    </>
  )
}

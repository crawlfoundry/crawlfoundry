import { useState } from 'react'
import {
  Sketch,
  SketchBox,
  SketchGroup,
  SketchHead,
  SketchMade,
  SketchPush,
  SketchTicks,
} from '@crawlfoundry/ui'
import type { GuideStep } from './guide-flow.tsx'
import { Give, say } from './guide-say.tsx'
import { PaymentGuide, type PaymentGuideProps } from './payment-guide.tsx'
import { missingRight } from './payment-reasons.tsx'
import {
  enableStep,
  keyPage,
  makePage,
  usePaymentSetup,
  useTax,
  type PaymentAccess,
} from './payment-setup.tsx'
import { paymentLinks } from './provider-links.ts'

const app = 'Crawl Foundry'
// Two pages at Polar for the key. Product and messages are created from here.
export function PolarGuide({ payments, board, setup, ...rest }: PaymentGuideProps) {
  const access = usePaymentSetup(payments, board, setup, 'polar_oat_')
  const { t, mode, publicWebhook, host, facts, made, hooked, stepOf } = access
  const tax = useTax(access, t('gdTaxQuestionPolar'))
  // Keep the pages stable when saving a new key in this window.
  const [stored] = useState(!!access.account?.current && !!access.account.hint)
  const live = mode === 'live'
  const arrived = stepOf('webhook')?.checkedAt
  const created = {
    id: 'rest',
    label: t('gdMadeByUs'),
    value: t(!publicWebhook || !hooked ? 'gdMadeDaily' : 'gdMadeAll'),
    state: hooked ? ('ok' as const) : ('late' as const),
  }
  const shown = [facts.key(false), created, ...(live ? [facts.tax()] : [])]
  return (
    <PaymentGuide
      {...rest}
      access={access}
      recap={shown}
      facts={[
        { ...facts.key(true), act: t('gdChange') },
        {
          ...created,
          ...(hooked && publicWebhook && { value: t(arrived ? 'gdMadeAll' : 'gdMadeWaiting') }),
          ...(!hooked && { act: t('gdCatchUp') }),
        },
        ...(live ? [{ ...facts.tax(), act: t('gdChange') }] : []),
      ]}
      steps={(changing, remove) => [
        keyStep(access, changing === 'key', remove, stored),
        {
          id: 'rest',
          label: t('gdCreate'),
          done: made && changing !== 'rest',
          pages: [
            makePage(access, {
              title: t('gdRestTitle'),
              all: changing === 'rest',
              rows: [
                { id: 'product', icon: 'tag', title: t('gdProduct'), text: t('gdProductNote') },
                ...(publicWebhook
                  ? [
                      {
                        id: 'hook' as const,
                        icon: 'bell' as const,
                        title: t('gdMessages'),
                        text: t('gdMessagesTo', { host: host }),
                      },
                    ]
                  : []),
              ],
              picture: (done) => (
                <Sketch host={hostOf(mode)}>
                  <SketchHead title="Catalog" />
                  <SketchMade made={done.product} name={t('gdProductName')} kind="One-time purchase" />
                  {publicWebhook && (
                    <>
                      <SketchHead title="Webhooks" />
                      <SketchMade made={done.hook} name={host} kind="Raw" />
                    </>
                  )}
                </Sketch>
              ),
            }),
          ],
        },
        ...(live && (tax.asked || changing === 'tax') ? [tax.step] : []),
        enableStep(
          access,
          shown,
          t(live ? 'gdOnLiveWhy' : 'gdOnTestWhy'),
          t(live ? 'gdNetPrice' : 'gdNoMoney'),
        ),
      ]}
    />
  )
}

const hostOf = (mode: PaymentAccess['mode']) => (mode === 'live' ? 'polar.sh' : 'sandbox.polar.sh')

function keyStep(
  access: PaymentAccess,
  changing: boolean,
  remove: () => void,
  stored: boolean,
): GuideStep {
  const { t, mode, publicWebhook, stepOf, keyed, key } = access
  const live = mode === 'live'
  const { key: address } = paymentLinks.polar[mode]
  // Polar lists its rights by name.
  const rights = (stepOf('key')?.copy ?? []).map(({ value }) => value).sort()
  const page = keyPage(access, { changing, remove, hint: t('gdStartsWith', { prefix: 'polar_oat_' }) })
  const missing = page.state === 'bad' ? missingRight(key.reason ?? stepOf('key')?.reason) : undefined
  const step = { id: 'key', label: t('payKey'), done: keyed && !changing }
  if (stored && !changing && access.account?.current && access.account.hint) {
    return {
      ...step,
      pages: [
        {
          ...page,
          title: t('gdCheckStoredKey'),
          why: t('gdEnds', { hint: access.account.hint }),
          ...(page.state === 'open' &&
            !page.entered && {
              act: { label: t('gdCheckNow'), again: t('gdCheckAgain'), run: key.checkStored },
            }),
          picture: () => (
            <Sketch host={hostOf(mode)}>
              <SketchTicks n={1} label="Scopes" items={rights} missing={missing} />
            </Sketch>
          ),
        },
      ],
    }
  }
  return {
    ...step,
    pages: [
      {
        title: t(live ? 'gdKeyLive' : 'gdKeyTest'),
        why: t(changing ? 'gdStillValid' : live ? 'gdKeyLiveWhy' : 'gdKeyTestWhy'),
        todo: [
          { open: t(live ? 'gdOpenLive' : 'gdOpenTest'), href: address },
          say(t('gdPolarCreate')),
          say(t('gdPolarName'), { name: <Give value={app} /> }),
        ],
        picture: (first) => (
          <Sketch host={hostOf(mode)} first={first}>
            <SketchHead title="Access Tokens">
              <SketchPush n={first + 1}>Create token</SketchPush>
            </SketchHead>
            <SketchGroup n={first + 2}>
              <SketchBox label="Name" value={app} />
              <SketchBox label="Expiration" value="No expiration" />
            </SketchGroup>
          </Sketch>
        ),
      },
      {
        ...page,
        title: t('gdPolarRights'),
        why: changing
          ? t('gdStillValid')
          : say(t(publicWebhook ? 'gdPolarRightsWhy' : 'gdPolarRightsLocal')),
        todo: [
          <>
            {say(t('gdPolarScopes', { count: rights.length }))}
            <span className="sr">{rights.join(', ')}</span>
          </>,
          t('gdKeyCopy'),
        ],
        picture: (first) => (
          <Sketch host={hostOf(mode)}>
            <SketchTicks n={first} label="Scopes" items={rights} missing={missing} />
            <SketchGroup n={first + 1}>
              <SketchBox value="polar_oat_••••••••••••" copy />
            </SketchGroup>
          </Sketch>
        ),
      },
    ],
  }
}

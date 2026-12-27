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
import { sellerSteps, useSeller } from './seller-setup.tsx'

const app = 'Crawl Foundry'
const site = 'dashboard.stripe.com'
// Stripe only takes the money. Who sells, how it is taxed and the invoice are ours.
export function StripeGuide({ payments, board, setup, ...rest }: PaymentGuideProps) {
  const access = usePaymentSetup(payments, board, setup)
  const { t, mode, publicWebhook, host, facts, made, hooked, stepOf } = access
  const tax = useTax(access, t('gdTaxQuestionStripe'))
  const seller = useSeller(payments, board)
  const live = mode === 'live'
  const arrived = stepOf('webhook')?.checkedAt
  const selling = {
    id: 'who',
    label: t('csSeller'),
    value: board.seller?.name ?? '–',
  }
  const hooks = {
    id: 'rest',
    label: t('gdMadeByUs'),
    value: t(hooked && publicWebhook ? 'gdMadeHooks' : 'gdMadeHooksNone'),
    state: hooked ? ('ok' as const) : ('late' as const),
  }
  const shown = [selling, facts.key(false), hooks, ...(live ? [facts.tax()] : [])]
  return (
    <PaymentGuide
      {...rest}
      access={access}
      recap={shown}
      facts={[
        { ...selling, act: t('gdChange') },
        { ...facts.key(true), act: t('gdChange') },
        {
          ...hooks,
          ...(hooked && publicWebhook && !arrived && { value: t('gdMadeHooksWaiting') }),
          ...(!hooked && { act: t('gdCatchUp') }),
        },
        ...(live ? [{ ...facts.tax(), act: t('gdChange') }] : []),
      ]}
      steps={(changing, remove) => [
        ...sellerSteps(seller, changing),
        keyStep(access, changing === 'key', remove),
        ...(publicWebhook
          ? [
              {
                id: 'rest',
                label: t('gdCreate'),
                done: made && changing !== 'rest',
                pages: [
                  makePage(access, {
                    title: t('gdStripeHooks'),
                    all: changing === 'rest',
                    rows: [
                      {
                        id: 'hook',
                        icon: 'bell',
                        title: t('gdMessages'),
                        text: t('gdMessagesTo', { host }),
                      },
                    ],
                    picture: (done) => (
                      <Sketch host={site}>
                        <SketchHead title="Webhooks" />
                        <SketchMade made={done.hook} name={host} kind="Checkout, Refunds" />
                      </Sketch>
                    ),
                  }),
                ],
              },
            ]
          : []),
        ...(live && (tax.asked || changing === 'tax') ? [tax.step] : []),
        enableStep(
          access,
          shown,
          t(live ? 'gdOnStripeWhy' : 'gdOnTestWhy'),
          t(live ? 'gdNetPlus' : 'gdNoMoney'),
        ),
      ]}
    />
  )
}

// checkout_sessions:write is "Checkout Sessions" with "Write" on the page of Stripe.
const nameOf = (right: string) =>
  (right.split(':')[0] ?? '')
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

function keyStep(access: PaymentAccess, changing: boolean, remove: () => void): GuideStep {
  const { t, mode, stepOf, keyed, key } = access
  const live = mode === 'live'
  const all = (stepOf('key')?.copy ?? []).map(({ value }) => value)
  // Whoever may write may read as well.
  const rights = all
    .filter((right) => !right.endsWith(':read') || !all.includes(right.replace(/read$/, 'write')))
    .sort()
  const page = keyPage(access, {
    changing,
    remove,
    hint: t('gdStartsWith', { prefix: live ? 'rk_live_' : 'rk_test_' }),
  })
  const right = page.state === 'bad' ? missingRight(key.reason ?? stepOf('key')?.reason) : undefined
  const columns = (['Read', 'Write'] as const).map((label) => ({
    label,
    items: rights.filter((item) => item.endsWith(label.toLowerCase())).map(nameOf),
  }))
  return {
    id: 'key',
    label: t('payKey'),
    done: keyed && !changing,
    pages: [
      {
        title: t(live ? 'gdKeyLive' : 'gdKeyTest'),
        why: t(changing ? 'gdStillValid' : live ? 'gdKeyLiveWhy' : 'gdKeyTestWhy'),
        todo: [
          { open: t(live ? 'gdOpenLive' : 'gdOpenTest'), href: paymentLinks.stripe[mode].key },
          say(t('gdStripeCreate')),
          say(t('gdStripeName'), { name: <Give value={app} /> }),
        ],
        picture: (first) => (
          <Sketch host={site} first={first}>
            <SketchHead title="API keys">
              <SketchPush n={first + 1}>{t('gdStripeButton')}</SketchPush>
            </SketchHead>
            <SketchGroup n={first + 2}>
              <SketchBox label={t('gdStripeNameField')} value={app} />
            </SketchGroup>
          </Sketch>
        ),
      },
      {
        ...page,
        title: t('gdPolarRights'),
        why: t(changing ? 'gdStillValid' : 'gdStripeRightsWhy'),
        todo: [
          <>
            {t('gdStripeRights', { count: rights.length })}
            <span className="sr">
              {columns.map(({ label, items }) => `${label}: ${items.join(', ')}`).join('. ')}
            </span>
          </>,
          t('gdStripeFinish'),
        ],
        picture: (first) => (
          <Sketch host={site}>
            <SketchTicks n={first} columns={columns} missing={right && nameOf(right)} />
            <SketchGroup n={first + 1}>
              <SketchBox value={(live ? 'rk_live_' : 'rk_test_') + '••••••••••••'} copy />
            </SketchGroup>
          </Sketch>
        ),
      },
    ],
  }
}

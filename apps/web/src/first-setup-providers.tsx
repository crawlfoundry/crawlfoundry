import { useState } from 'react'
import { Button, Loading } from '@crawlfoundry/ui'
import { OwnPicture, PaymentsPicture, SetupLinks, type PicturePanel } from '@crawlfoundry/ui/setup'
import { useSessionPage } from './context.ts'
import { Stage, Unread, useFlow, usePictureApp } from './first-setup-stage.tsx'
import { useWindows } from './first-setup-windows.tsx'
import { usePaymentBoard } from './payment-board.ts'
import { PolarGuide } from './payment-guide-polar.tsx'
import { StripeGuide } from './payment-guide-stripe.tsx'
import { SellerGuide } from './seller-setup.tsx'
import { ownAccesses, type OwnAccess } from './setup-accesses.ts'
import { mailRole, supplyOf } from './setup-supply.ts'
import type { PaymentSetupWord } from './setup-words.ts'
import { sourceNames } from './top-up.tsx'

const state = (on: boolean) => (on ? ('ready' as const) : ('missing' as const))

export function ProvidersPage() {
  const { t } = useSessionPage()
  const { setup, wish } = useFlow()
  const app = usePictureApp()
  const { window, show } = useWindows()
  const { sources: query, connect, registration, modules, github } = setup
  const sources = query.data
  const way = registration.data?.chosen ?? registration.data?.way
  const supply = sources && supplyOf(sources, connect.view, wish)
  const rows =
    sources && supply ? ownAccesses(sources, supply, way, modules.data?.enabled ?? [], github.on) : []
  const has = (id: OwnAccess['id']) => rows.some((row) => row.id === id && row.on)
  const role = supply && mailRole(supply, way)
  const panels: PicturePanel[] = [
    { label: t('fsGoogleClicks'), icon: 'search', art: 'searches', state: state(has('google')) },
    { label: t('fsBingClicks'), icon: 'globe', art: 'bing', state: state(has('bing')) },
    { label: t('fsSpeed'), icon: 'activity', art: 'speed', state: state(has('crux')) },
    ...(rows.some((row) => row.id === 'openrouter')
      ? [
          {
            label: t('fsAgents'),
            icon: 'jobs',
            art: 'agents',
            state: state(has('openrouter')),
          } as const,
        ]
      : []),
    role
      ? {
          label: t('fsMails'),
          icon: 'mail',
          art: 'mails',
          state: state(has('mail')),
          mails: [t('fsMailInvitation'), t(role === 'extra' ? 'fsMailPassword' : 'fsMailCode')],
        }
      : { label: t('monitoring'), icon: 'activity', art: 'visits', state: state(has('google')) },
  ]
  return (
    <Stage
      title={t('fsProvidersTitle')}
      why={t('fsProvidersWhy')}
      picture={<OwnPicture app={app} panels={panels} />}
      set={rows.some((row) => row.on)}
      windows={window}
    >
      {!supply ? (
        <Unread query={query} />
      ) : github.waits ? (
        <Loading label={t('loading')} />
      ) : (
        <SetupLinks
          rows={rows.map(({ id, icon, label, text, on, small }) => ({
            id,
            icon,
            label: t(label),
            text: t(on ? 'cnConnected' : text),
            on,
            ...(small && { small }),
            action: (
              <Button
                variant={on ? 'ghost' : 'plain'}
                aria-label={t(label) + ': ' + t(on ? 'gdView' : 'prvSetUp')}
                onClick={() => show(id)}
              >
                {t(on ? 'gdView' : 'prvSetUp')}
              </Button>
            ),
          }))}
        />
      )}
    </Stage>
  )
}

const payers = [
  { id: 'polar', text: 'fsPolar' },
  { id: 'stripe', text: 'fsStripe' },
] as const

export function PaymentsPage() {
  const { t } = useSessionPage()
  const app = usePictureApp()
  const payments = usePaymentBoard()
  const { query } = payments
  const [word, change] = useState<PaymentSetupWord>()
  const [sheet, turn] = useState<number>()
  const { board, setups = [] } = query.data ?? {}
  const live = board?.accounts.find((account) => account.mode === 'live' && !account.retiredAt)
  const setup = setups.find(({ provider, mode }) => `${provider}-${mode}` === word)
  const way = {
    payments,
    sheet,
    turn,
    change: (next: PaymentSetupWord) => {
      turn(undefined)
      change(next)
    },
    close: () => {
      turn(undefined)
      change(undefined)
    },
  }
  const window =
    !board || !word ? null : word === 'seller' ? (
      <SellerGuide {...way} board={board} />
    ) : setup?.provider === 'polar' ? (
      <PolarGuide {...way} board={board} setup={setup} />
    ) : (
      setup && <StripeGuide {...way} board={board} setup={setup} />
    )
  return (
    <Stage
      title={t('fsPaymentsTitle')}
      why={t('fsPaymentsWhy')}
      picture={
        <PaymentsPicture
          app={app}
          seller={live?.provider === 'stripe' ? t('fsYou') : sourceNames.polar}
        />
      }
      set={!!live}
      blue={!!board && !live}
      windows={window}
    >
      {board ? (
        <SetupLinks
          rows={payers.map(({ id, text }) => {
            const on = live?.provider === id
            const next = !live && id === 'polar'
            const label = t(on ? 'gdView' : 'prvSetUp')
            return {
              id,
              icon: 'wallet',
              label: sourceNames[id],
              text: t(text),
              on,
              next,
              action: (
                <Button
                  variant={next ? 'primary' : on ? 'ghost' : 'plain'}
                  aria-label={sourceNames[id] + ': ' + label}
                  onClick={() => change(`${id}-live`)}
                >
                  {label}
                </Button>
              ),
            }
          })}
        />
      ) : query.isPending ? (
        <Loading label={t('loading')} />
      ) : (
        <Unread query={query} />
      )}
    </Stage>
  )
}

import { useState, type ReactNode } from 'react'
import type { PaymentBoard, PaymentSetup } from '@crawlfoundry/contracts/payments'
import {
  Check,
  GuideFacts,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  LinkPicture,
  type GuideFact,
} from '@crawlfoundry/ui'
import { Form } from './form-dialog.tsx'
import { useSessionPage } from './context.ts'
import { Guide, type GuideRest, type GuideStep } from './guide-flow.tsx'
import { TestCard } from './guide-pictures.tsx'
import { refused, type Payments } from './payment-board.ts'
import type { PaymentAccess } from './payment-setup.tsx'
import type { PaymentSetupWord } from './setup-words.ts'

export type PaymentGuideProps = {
  payments: Payments
  board: PaymentBoard
  setup: PaymentSetup
  sheet: number | undefined
  turn: (sheet: number | undefined) => void
  // Opens another setup in place of this one.
  change: (word: PaymentSetupWord) => void
  close: () => void
}

// The window of one payment provider in its test or live account. The provider brings its pages.
export function PaymentGuide({
  access,
  steps,
  recap,
  facts,
  sheet,
  turn,
  change,
  close,
}: Pick<PaymentGuideProps, 'sheet' | 'turn' | 'change' | 'close'> & {
  access: PaymentAccess
  // Gets how to remove the access.
  steps: (changing: string | undefined, remove: () => void) => readonly GuideStep[]
  // What stands at the end of the way.
  recap: readonly GuideFact[]
  // What the overview shows. A label opens the pages of the step with the same ID.
  facts: readonly (GuideFact & { act?: string })[]
}) {
  const { t, data, go } = useSessionPage()
  const { name, mode, provider, title, proof, verify, target, account, payments } = access
  const [stopping, setStopping] = useState<'disable' | 'retire'>()
  const live = mode === 'live'
  const other = `${provider}-${live ? 'test' : 'live'}` as const
  const org = data.directory?.organizations[0]?.organizationId
  const end: GuideRest = live
    ? {
        title: t('gdLiveDone'),
        why: t('gdLiveDoneWhy'),
        picture: <LinkPicture icon="wallet" state="ok" />,
        body: <GuideRecap facts={recap} />,
      }
    : {
        title: t('gdTestDone', { name }),
        why: t('gdTestDoneWhy'),
        picture: <TestCard />,
        body: <GuideRecap facts={recap} />,
        left: <GuideQuiet label={t('payFinish')} run={close} />,
        back: { label: t('gdLiveSetUp'), run: () => change(other) },
        ...(org && {
          main: {
            label: t('gdTestBuy'),
            run: () => go('/org/guthaben', { org }),
            primary: true,
          },
        }),
      }
  const overview = (open: (step: string) => void): GuideRest => {
    const busy = proof === 'busy'
    const answer = typeof proof === 'object' ? proof : undefined
    let result: ReactNode = null
    if (busy) result = t('gdCheckingAll')
    else if (answer) result = answer.say
    return {
      title: t('gdConnected', { name: title }),
      why: t(live ? 'gdLiveNow' : 'gdTestNow'),
      picture: <LinkPicture icon="wallet" state="ok" />,
      body: (
        <>
          <GuideFacts
            facts={facts.map(({ act, ...fact }) => ({
              ...fact,
              ...(act && {
                action: (
                  <GuideQuiet label={act} about={`${fact.label}: ${act}`} run={() => open(fact.id)} />
                ),
              }),
            }))}
          />
          <GuideResult state={busy ? 'busy' : (answer?.state ?? 'open')}>{result}</GuideResult>
        </>
      ),
      left: <GuideQuiet label={t('payDisable')} run={() => setStopping('disable')} />,
      back: { label: t(live ? 'gdToTest' : 'gdToLive'), run: () => change(other) },
      main: { label: t('gdCheckNow'), run: () => verify(t('gdStillFits')), busy },
    }
  }
  return (
    <>
      <Guide
        name={title}
        steps={(changing) => steps(changing, () => setStopping('retire'))}
        end={end}
        overview={overview}
        sheet={sheet}
        turn={turn}
        close={close}
      />
      {stopping && account && (
        <Stop
          name={title}
          live={live}
          retire={stopping === 'retire'}
          run={(action) =>
            payments
              .run(payments.api.command({ action, id: target.id, version: target.version }))
              .then(close)
          }
          close={() => setStopping(undefined)}
        />
      )}
    </>
  )
}

// Switching off keeps everything. Removing makes room for another account of the provider.
function Stop({
  name,
  live,
  retire,
  run,
  close,
}: {
  name: string
  live: boolean
  retire: boolean
  run: (action: 'disable' | 'retire') => Promise<unknown>
  close: () => void
}) {
  const { t } = useSessionPage()
  const [remove, setRemove] = useState(retire)
  return (
    <Form
      title={t(retire ? 'gdRemoveTitle' : 'gdOffTitle', { name })}
      label={t(remove ? 'gdRemove' : 'payDisable')}
      ready
      close={close}
      run={() => run(remove ? 'retire' : 'disable')}
      failure={refused}
    >
      <p className="sub">
        {t(live ? 'gdOffLive' : 'gdOffTest')} {t(remove ? 'gdRemoveKeeps' : 'gdOffKeeps')}
      </p>
      {!retire && <Check label={t('gdOffRemove')} checked={remove} change={setRemove} />}
    </Form>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  PaymentAccountResult,
  PaymentBoard,
  PaymentMode,
  PaymentProviderKind,
  PaymentSetup,
} from '@crawlfoundry/contracts/payments'
import {
  GuideEntry,
  GuideField,
  GuideMake,
  GuideRecap,
  GuideResult,
  type GuideFact,
  type GuideRow,
  type GuideState,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { useGuideFields, type GuideAnswer } from './guide-fields.tsx'
import type { GuidePage, GuideStep } from './guide-flow.tsx'
import { Sheet, TopUpPicture } from './guide-pictures.tsx'
import { Give, onDay, press, say } from './guide-say.tsx'
import type { Payments } from './payment-board.ts'
import { paymentTrouble } from './payment-reasons.tsx'
import { sourceNames } from './top-up.tsx'

export type Access = { provider: PaymentProviderKind; mode: PaymentMode }
type StepName = PaymentSetup['steps'][number]['id']
export const accountOf = (board: PaymentBoard, { provider, mode }: Access) =>
  board.accounts.find((a) => a.provider === provider && a.mode === mode && !a.retiredAt)
// The secret for messages is stored. Whether they arrive shows the first purchase.
export const messagesReady = (setup: PaymentSetup) => {
  const hook = setup.steps.find((step) => step.id === 'webhook')
  return !hook || hook.state === 'done' || hook.reason === 'waiting_for_message'
}

// Everything a payment provider asks for, as far as the server has confirmed it, and what changes it.
export function usePaymentSetup(
  payments: Payments,
  board: PaymentBoard,
  setup: PaymentSetup,
  prefix?: string,
) {
  const { t, locale } = useSessionPage()
  const { api, ask } = payments
  const { provider, mode, publicWebhook } = setup
  // Where the provider sends its messages.
  const host = board.hookPrefix ? new URL(board.hookPrefix).host : ''
  const name = sourceNames[provider]
  const account = accountOf(board, setup)
  const [draft] = useState(() => crypto.randomUUID())
  const target = { id: account?.id ?? draft, provider, mode, version: account?.version ?? 0 }
  const stepOf = (id: StepName) => setup.steps.find((step) => step.id === id)
  const trouble = (problem: Parameters<typeof paymentTrouble>[3]) =>
    paymentTrouble(t, provider, mode, problem)
  const failed = (error: unknown): GuideAnswer => ({
    state: 'bad',
    say: <strong>{t(errorLabel(error))}</strong>,
    again: 'check',
  })
  const outcome = (good: ReactNode, { result, check }: PaymentAccountResult): GuideAnswer =>
    result === 'ok' ? { state: 'ok', say: good } : trouble({ result, reason: check?.reason })
  const fits = t('gdPayKeyOk', { mode })

  const key = useGuideFields(
    [{ id: 'key', label: t('gdKeyHere'), ...(prefix && { prefix }), stored: account?.hint }],
    async ({ key }) => {
      const answer = await ask(key ? api.save({ ...target, key }) : api.check(target))
      // A new Polar account can have a valid key and an empty catalog.
      if (
        !key &&
        !account?.product &&
        answer.result === 'invalid' &&
        answer.check?.reason === 'no_products'
      )
        return { state: 'ok', say: fits }
      return outcome(fits, answer)
    },
  )

  // One click creates at the provider what is still missing there.
  const [making, setMaking] = useState<'busy' | GuideAnswer>()
  // The last try has failed on the way. What stood before still stands.
  const lost = typeof making === 'object' && making.reason === 'unavailable'
  const product =
    provider !== 'polar' || stepOf('product')?.state === 'done' || (lost && !!account?.product)
  const hooked = !publicWebhook || !!account?.hookSet
  const made = product && (messagesReady(setup) || stepOf('webhook')?.state === 'skipped')
  function make() {
    setMaking('busy')
    ask(api.command({ action: 'provision', id: target.id, version: target.version }))
      .then((answer) => outcome(null, answer), failed)
      .then(setMaking)
      .catch(() => undefined)
  }

  // Looks at everything again before it is switched on, and later on request.
  const [proof, setProof] = useState<'busy' | GuideAnswer>()
  function verify(good: ReactNode) {
    setProof('busy')
    ask(api.check(target))
      .then((answer) => outcome(good, answer), failed)
      .then(setProof)
      .catch(() => undefined)
  }
  async function enable() {
    const answer = await ask(
      api.command({ action: 'enable', id: target.id, version: target.version }),
    ).then((result) => outcome(null, result), failed)
    if (answer.state === 'bad') setProof(answer)
    return answer.state === 'ok'
  }

  const checkedAt = stepOf('key')?.checkedAt
  const facts = {
    key: (dated: boolean): GuideFact => ({
      id: 'key',
      label: t('payKey'),
      value: account?.hint
        ? t(dated && checkedAt ? 'gdEndsChecked' : 'gdEnds', {
            hint: account.hint,
            date: checkedAt ? onDay(checkedAt, locale) : '',
          })
        : '–',
      state: stepOf('key')?.state === 'failed' ? 'bad' : 'ok',
    }),
    tax: (): GuideFact => ({
      id: 'tax',
      label: t('payTax'),
      value: t('gdTaxBy', { note: board.saleApproval ?? '–' }),
    }),
  }
  return {
    t,
    name,
    mode,
    provider,
    board,
    setup,
    account,
    target,
    payments,
    publicWebhook,
    host,
    stepOf,
    trouble,
    failed,
    key,
    fits,
    facts,
    keyed: stepOf('key')?.state === 'done' || lost,
    product,
    hooked,
    made,
    making,
    make,
    proof,
    verify,
    enable,
    title: t(mode === 'live' ? 'gdPayLive' : 'gdPayTest', { name }),
  }
}
export type PaymentAccess = ReturnType<typeof usePaymentSetup>

// What the server says about the stored key, for the page with its field.
export function keyPage(
  access: PaymentAccess,
  { changing, hint, remove }: { changing: boolean; hint: string; remove: () => void },
) {
  const { t, key, stepOf, account, fits, trouble, name } = access
  const { state, reason } = stepOf('key') ?? { state: 'open', reason: null }
  return key.page({
    hint: changing
      ? say(t('gdKeyNow', { hint: account?.hint ?? '–' }), { remove: press(remove) })
      : hint,
    checking: t('gdAsking', { name }),
    known: changing
      ? undefined
      : state === 'done'
        ? { state: 'ok', say: say(t('gdKeyStored', { fits }), { remove: press(remove) }) }
        : state === 'failed'
          ? trouble({ reason })
          : undefined,
  })
}

// "We create the rest": the rows on the left, the same things at the provider on the right.
export function makePage(
  { t, name, making, make, product, hooked, publicWebhook, ...access }: PaymentAccess,
  {
    title,
    all = false,
    rows,
    picture,
  }: {
    title: string
    // Also what the access does without.
    all?: boolean
    rows: readonly (Omit<GuideRow, 'state'> & { id: 'product' | 'hook' })[]
    picture: (done: { product: boolean; hook: boolean }) => ReactNode
  },
): GuidePage {
  const made = all ? product && hooked : access.made
  const answer = typeof making === 'object' ? making : undefined
  const busy = making === 'busy'
  const bad = answer?.state === 'bad'
  const state: GuideState = busy ? 'busy' : bad ? 'bad' : made ? 'ok' : 'open'
  const rowState = (id: 'product' | 'hook'): GuideState => {
    if (id === 'product' ? product : hooked && product) return 'ok'
    if (busy) return 'busy'
    // The second one is only tried once the first one stands.
    return bad && (id === 'product' || product) ? 'bad' : 'open'
  }
  const hintOf = (both: boolean) => {
    if (made) return both ? 'gdMadeBoth' : 'gdMadeOne'
    if (!publicWebhook) return 'gdDaily'
    return both ? 'gdMakeHint' : 'gdMakeHintOne'
  }
  return {
    title,
    why: t('gdMakeWhy', { name }),
    state,
    act: { label: t('gdMake'), again: t('gdMakeAgain'), run: make },
    picture: () => picture({ product, hook: hooked && product }),
    body: () => (
      <>
        <GuideMake rows={rows.map((row) => ({ ...row, state: rowState(row.id) }))} />
        <GuideResult state={state}>
          {busy ? t('gdMaking') : bad ? answer.say : t(hintOf(rows.length > 1), { name })}
        </GuideResult>
      </>
    ),
  }
}

// Whoever sells for real has asked a tax adviser once. The answer counts for every provider.
export function useTax({ t, board, payments, failed }: PaymentAccess, question: string) {
  // A step that was open when the window opened stays part of it.
  const [asked] = useState(!board.saleApproval)
  const [entry, setEntry] = useState<string>()
  const [empty, setEmpty] = useState(false)
  const [problem, setProblem] = useState<GuideAnswer>()
  const note = entry ?? board.saleApproval ?? ''
  const save = async () => {
    const text = note.trim()
    setEmpty(!text)
    if (!text) return false
    if (text === board.saleApproval) return true
    const answer = await payments
      .run(payments.api.command({ action: 'approveSales', note: text }))
      .then(() => undefined, failed)
    setProblem(answer)
    if (!answer) setEntry(undefined)
    return !answer
  }
  const page: GuidePage = {
    title: t('gdTaxTitle'),
    why: t('gdTaxWhy'),
    todo: [
      say(t('gdTaxAsk'), { copy: <Give value={question} words={t('gdTaxCopy')} /> }),
      t('gdTaxNote'),
    ],
    entered: entry !== undefined && entry !== (board.saleApproval ?? ''),
    before: { run: save },
    picture: () => (
      <Sheet title={t('gdTaxSheet')} plain>
        <p>{question}</p>
      </Sheet>
    ),
    body: () => (
      <>
        <GuideField label={t('gdTaxWho')} named state={problem || empty ? 'bad' : 'open'} action={<></>}>
          <GuideEntry
            name="guide-approval"
            maxLength={500}
            value={note}
            placeholder={t('gdTaxWhen')}
            onChange={(event) => {
              setEntry(event.target.value)
              setEmpty(false)
              setProblem(undefined)
            }}
          />
        </GuideField>
        <GuideResult state={problem || empty ? 'bad' : 'open'}>
          {problem?.say ?? (empty && <strong>{t('gdTaxEmpty')}</strong>)}
        </GuideResult>
      </>
    ),
  }
  const step: GuideStep = { id: 'tax', label: t('payTax'), done: !!board.saleApproval, pages: [page] }
  return { step, asked }
}

// Runs once when its page appears.
function Once({ run }: { run: () => void }) {
  const ran = useRef(false)
  useEffect(() => {
    if (ran.current) return
    ran.current = true
    run()
  }, [run])
  return null
}
// The last step. Until here everything is only stored.
export function enableStep(
  access: PaymentAccess,
  facts: readonly GuideFact[],
  why: string,
  // Below the prices in the picture.
  note: string,
): GuideStep {
  const { t, mode, proof, verify, enable, stepOf } = access
  const live = mode === 'live'
  const busy = proof === undefined || proof === 'busy'
  const state: GuideState = busy ? 'busy' : proof.state
  const again = () => verify(t('gdAllFits'))
  return {
    id: 'on',
    label: t('gdSwitchOn'),
    done: stepOf('enable')?.state === 'done',
    pages: [
      {
        title: t(live ? 'gdOnLive' : 'gdOnTest'),
        why,
        state,
        before: { label: t('gdSwitchOn'), run: enable },
        picture: () => <TopUpPicture live={live} note={note} />,
        body: () => (
          <>
            <Once run={again} />
            <GuideRecap
              facts={facts.map((fact) => ({ ...fact, state: busy ? 'busy' : (fact.state ?? 'ok') }))}
            />
            <GuideResult state={state}>
              {busy ? (
                t('gdCheckingAll')
              ) : (
                <>
                  {proof.say} {proof.state === 'bad' && press(again)(t('gdCheckAgain'))}
                </>
              )}
            </GuideResult>
          </>
        ),
      },
    ],
  }
}

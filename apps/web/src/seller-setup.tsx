import { useState } from 'react'
import { SellerDetails } from '@crawlfoundry/contracts/customer-invoice'
import type { PaymentBoard } from '@crawlfoundry/contracts/payments'
import {
  Check,
  GuideEntry,
  GuideFacts,
  GuideField,
  GuideFields,
  GuideQuiet,
  GuideResult,
  Select,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useSessionPage } from './context.ts'
import { Guide, type GuidePage, type GuideStep } from './guide-flow.tsx'
import { Sheet } from './guide-pictures.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { refused, type Payments } from './payment-board.ts'
import type { PaymentGuideProps } from './payment-guide.tsx'

const texts = [
  'name',
  'street',
  'postal',
  'city',
  'email',
  'register',
  'taxNumber',
  'vatId',
  'rate',
  'prefix',
] as const
type Text = (typeof texts)[number]
type Draft = Record<Text, string> & { taxation: SellerDetails['taxation'] | '' }
type PageName = 'who' | 'tax' | 'number'
const pageOf: Record<Text | 'taxation', PageName> = {
  name: 'who',
  street: 'who',
  postal: 'who',
  city: 'who',
  taxation: 'tax',
  rate: 'tax',
  taxNumber: 'tax',
  vatId: 'tax',
  prefix: 'number',
  email: 'number',
  register: 'number',
}

// Who sells on our own invoices. Nothing about the taxation is preselected.
export function useSeller(payments: Payments, board: PaymentBoard) {
  const { t, locale } = useSessionPage()
  const { seller, retentionPaused } = board
  const [entered, setEntered] = useState<Partial<Draft>>({})
  const [shown, setShown] = useState<PageName>()
  const [problem, setProblem] = useState<Label>()
  // Kept, so a change by somebody else in between is noticed.
  const [version, setVersion] = useState(seller?.version ?? 0)
  const draft: Draft = {
    ...(Object.fromEntries(texts.map((key) => [key, String(seller?.[key] ?? '')])) as Record<
      Text,
      string
    >),
    taxation: seller?.taxation ?? '',
    ...entered,
  }
  const small = draft.taxation === 'small'
  const parsed = SellerDetails.safeParse({
    active: seller?.active ?? true,
    name: draft.name,
    street: draft.street,
    postal: draft.postal,
    city: draft.city,
    country: 'DE',
    email: draft.email.trim(),
    register: draft.register.trim() || null,
    taxNumber: draft.taxNumber.trim() || null,
    vatId: draft.vatId.replace(/[\s.-]/g, '').toUpperCase() || null,
    taxation: draft.taxation,
    rate: small ? 0 : /^\d{1,2}$/.test(draft.rate.trim()) ? Number(draft.rate) : Number.NaN,
    prefix: draft.prefix.trim().toUpperCase(),
  })
  const wrong = new Set(parsed.success ? [] : parsed.error.issues.map(({ path }) => String(path[0])))
  // Each rule of its own only runs once every field alone is right.
  if (!draft.taxNumber.trim() && !draft.vatId.trim()) wrong.add('taxNumber')
  const gaps = (name: PageName) => [...wrong].some((key) => pageOf[key as Text] === name)

  function store(details: SellerDetails, paused: boolean) {
    setProblem(undefined)
    return payments
      .run(payments.api.command({ action: 'saveSeller', version, details, retentionPaused: paused }))
      .then(
        () => {
          setVersion((before) => before + 1)
          setEntered({})
          return true
        },
        (error: unknown) => {
          setProblem(refused(error) ?? errorLabel(error))
          return false
        },
      )
  }
  const check = (name: PageName) => {
    setShown(name)
    return !gaps(name)
  }
  const save = async (name: PageName) =>
    check(name) && parsed.success && (await store(parsed.data, retentionPaused))

  const field = (key: Text, label: Label, maxLength: number, more: { placeholder?: string } = {}) => (
    <GuideField
      key={key}
      label={t(label)}
      named
      state={shown === pageOf[key] && wrong.has(key) ? 'bad' : 'open'}
      action={<></>}
    >
      <GuideEntry
        name={'seller-' + key}
        type={key === 'email' ? 'email' : 'text'}
        inputMode={key === 'rate' ? 'numeric' : undefined}
        maxLength={maxLength}
        value={draft[key]}
        aria-invalid={(shown === pageOf[key] && wrong.has(key)) || undefined}
        {...more}
        onChange={(event) => setEntered({ ...entered, [key]: event.target.value })}
      />
    </GuideField>
  )
  const result = (name: PageName, hint?: string) => {
    const missing = shown === name && gaps(name)
    return (
      <GuideResult state={problem || missing ? 'bad' : 'open'}>
        {problem || missing ? <strong>{t(problem ?? 'gdSellerGaps')}</strong> : hint}
      </GuideResult>
    )
  }
  const net = 2000
  const rate = small ? 0 : Number(draft.rate) || 0
  const line = (value: string, size: 'long' | 'short') =>
    value.trim() || <u className={'guide-gap ' + size} />
  const picture = () => (
    <Sheet title={t('payInvoice')} note={`${draft.prefix.trim().toUpperCase() || '…'}-1001`}>
      <p className="guide-address">
        <strong>{line(draft.name, 'long')}</strong>
        <span>{line(draft.street, 'long')}</span>
        <span>{line([draft.postal, draft.city].filter(Boolean).join(' '), 'short')}</span>
        <span>{line(draft.vatId || draft.taxNumber, 'short')}</span>
      </p>
      <dl className="guide-bill">
        <div>
          <dt>{t('gdNetAmount')}</dt>
          <dd>{euro(net, locale)}</dd>
        </div>
        <div>
          <dt>{t(small ? 'gdSmallNote' : rate ? 'gdTaxLine' : 'gdTaxOpen', { rate })}</dt>
          <dd>{small ? '' : rate ? euro(Math.round((net * rate) / 100), locale) : '–'}</dd>
        </div>
        <div>
          <dt>{t('payTotal')}</dt>
          <dd>{small || rate ? euro(net + Math.round((net * rate) / 100), locale) : '–'}</dd>
        </div>
      </dl>
    </Sheet>
  )
  const dirty = Object.keys(entered).length > 0
  const pages: Record<PageName, Omit<GuidePage, 'before'>> = {
    who: {
      title: t('gdSellerWho'),
      why: t('gdSellerWhoWhy'),
      entered: dirty,
      picture,
      body: () => (
        <>
          <GuideFields>
            {field('name', 'csName', 200)}
            {field('street', 'ciStreet', 200)}
            <GuideFields pair>
              {field('postal', 'ciPostal', 20)}
              {field('city', 'ciCity', 120)}
            </GuideFields>
          </GuideFields>
          {result('who')}
        </>
      ),
    },
    tax: {
      title: t('gdSellerTax'),
      why: t('gdSellerTaxWhy'),
      entered: dirty,
      picture,
      body: () => (
        <>
          <GuideFields>
            <GuideFields pair>
              <GuideField
                label={t('csTaxation')}
                named
                state={shown === 'tax' && wrong.has('taxation') ? 'bad' : 'open'}
                action={<></>}
              >
                <Select
                  label={t('csTaxation')}
                  value={draft.taxation}
                  change={(taxation) => setEntered({ ...entered, taxation })}
                  options={[
                    ...(draft.taxation ? [] : [{ value: '' as const, label: t('csChoose') }]),
                    { value: 'regular' as const, label: t('csRegular') },
                    { value: 'small' as const, label: t('csSmall') },
                  ]}
                />
              </GuideField>
              {small ? <span /> : field('rate', 'csRate', 2, { placeholder: '19' })}
            </GuideFields>
            <GuideFields pair>
              {field('taxNumber', 'csTaxNumber', 40)}
              {field('vatId', 'ciVat', 14, { placeholder: 'DE…' })}
            </GuideFields>
          </GuideFields>
          {result('tax', t('gdSellerIds'))}
        </>
      ),
    },
    number: {
      title: t('gdSellerNumber'),
      why: t('gdSellerNumberWhy'),
      entered: dirty,
      picture,
      body: () => (
        <>
          <GuideFields>
            <GuideFields pair>
              {field('prefix', 'gdPrefix', 8, { placeholder: 'RE' })}
              {field('email', 'csEmail', 254)}
            </GuideFields>
            {field('register', 'gdRegister', 200)}
          </GuideFields>
          {result('number', t('csPrefixNote', { example: 'RE' }))}
        </>
      ),
    },
  }
  const label = { who: 'gdSellerAddress', tax: 'csTaxation', number: 'payInvoice' } as const
  return {
    seller,
    paused: retentionPaused,
    picture,
    problem,
    // The two switches of the overview. They count at once.
    keep: (active: boolean, pause: boolean) => {
      if (parsed.success) store({ ...parsed.data, active }, pause).catch(() => undefined)
    },
    // The whole setup in one step. It is stored with its last page.
    step: (): GuideStep => ({
      id: 'seller',
      label: t('csSeller'),
      done: !!seller?.active,
      pages: [
        { ...pages.who, before: { run: () => Promise.resolve(check('who')) } },
        { ...pages.tax, before: { run: () => Promise.resolve(check('tax')) } },
        {
          ...pages.number,
          before: {
            run: async () => {
              const saved = await save('number')
              // Switched off before: whoever goes this way wants to sell.
              return saved && (seller?.active ?? true)
                ? true
                : saved && parsed.success
                  ? store({ ...parsed.data, active: true }, retentionPaused)
                  : false
            },
          },
        },
      ],
    }),
    // One page alone, to change what is stored.
    changeStep: (name: PageName): GuideStep => ({
      id: name,
      label: t(label[name]),
      done: false,
      pages: [{ ...pages[name], before: { run: () => save(name) } }],
    }),
    facts: () =>
      seller
        ? [
            { id: 'who', label: t('gdSellerAddress'), value: `${seller.name}, ${seller.city}` },
            {
              id: 'tax',
              label: t('csTaxation'),
              value:
                seller.taxation === 'small'
                  ? t('csSmall')
                  : t('csRegular') + ', ' + t('gdTaxLine', { rate: seller.rate }),
            },
            { id: 'number', label: t('gdSellerNumber'), value: `${seller.prefix}, ${seller.email}` },
          ]
        : [],
  }
}
export type SellerSetup = ReturnType<typeof useSeller>
const isPage = (id: string | undefined): id is PageName =>
  id === 'who' || id === 'tax' || id === 'number'
export const sellerSteps = (seller: SellerSetup, changing: string | undefined) =>
  isPage(changing) ? [seller.changeStep(changing)] : [seller.step()]

// The same details on their own. Bank transfers need them as well.
export function SellerGuide({
  payments,
  board,
  sheet,
  turn,
  close,
}: Pick<PaymentGuideProps, 'payments' | 'board' | 'sheet' | 'turn' | 'close'>) {
  const { t } = useSessionPage()
  const seller = useSeller(payments, board)
  const { problem, paused, keep } = seller
  const stored = board.seller
  const switches = stored && (
    <div className="guide-switches">
      <span title={t('csActiveNote')}>
        <Check
          label={t('csActive')}
          checked={stored.active}
          change={(active) => {
            keep(active, paused)
          }}
        />
      </span>
      <span title={t('csPauseNote')}>
        <Check
          label={t('csPause')}
          checked={paused}
          change={(pause) => {
            keep(stored.active, pause)
          }}
        />
      </span>
    </div>
  )
  return (
    <Guide
      name={t('csSeller')}
      steps={(changing) => sellerSteps(seller, changing)}
      sheet={sheet}
      turn={turn}
      close={close}
      // Switched off it still shows what is stored, not the way through all pages.
      settled={!!stored}
      end={{
        title: t('gdSellerReady'),
        why: t('gdSellerReadyWhy'),
        picture: seller.picture(),
        body: <GuideFacts facts={seller.facts()} />,
      }}
      overview={(change) => ({
        title: stored?.active ? t('gdSellerReady') : t('csOff'),
        why: t(stored?.active ? 'gdSellerReadyWhy' : 'gdSellerOffWhy'),
        picture: seller.picture(),
        body: (
          <>
            <GuideFacts
              facts={seller.facts().map((fact) => ({
                ...fact,
                action: (
                  <GuideQuiet
                    label={t('gdChange')}
                    about={`${fact.label}: ${t('gdChange')}`}
                    run={() => change(fact.id)}
                  />
                ),
              }))}
            />
            {switches}
            {problem && (
              <GuideResult state="bad">
                <strong>{t(problem)}</strong>
              </GuideResult>
            )}
          </>
        ),
      })}
    />
  )
}

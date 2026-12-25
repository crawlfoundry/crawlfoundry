import { useState } from 'react'
import { SellerDetails, type SellerSettings } from '@crawlfoundry/contracts/customer-invoice'
import { Check, Field, Select } from '@crawlfoundry/ui'
import { Form } from './admin-dialogs.tsx'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import './customer-invoice.css'

type Saved = { version: number; details: SellerDetails; retentionPaused: boolean }

type Draft = Record<
  | 'name'
  | 'street'
  | 'postal'
  | 'city'
  | 'email'
  | 'register'
  | 'taxNumber'
  | 'vatId'
  | 'rate'
  | 'prefix',
  string
> & { taxation: SellerDetails['taxation'] | ''; active: boolean }

// Who sells on our own invoices. Nothing about the taxation is preselected.
export function Seller({
  settings: { seller, retentionPaused },
  save,
  failure,
  close,
}: {
  settings: SellerSettings
  save: (input: Saved) => Promise<unknown>
  failure: (error: unknown) => Label | undefined
  close: () => void
}) {
  const { t } = useSessionPage()
  const [details, setDetails] = useState<Draft>(() => ({
    name: seller?.name ?? '',
    street: seller?.street ?? '',
    postal: seller?.postal ?? '',
    city: seller?.city ?? '',
    email: seller?.email ?? '',
    register: seller?.register ?? '',
    taxNumber: seller?.taxNumber ?? '',
    vatId: seller?.vatId ?? '',
    taxation: seller?.taxation ?? '',
    rate: seller?.rate ? String(seller.rate) : '',
    prefix: seller?.prefix ?? '',
    active: seller?.active ?? true,
  }))
  const [paused, setPaused] = useState(retentionPaused)
  // Kept, so a change by somebody else in between is noticed.
  const [version] = useState(seller?.version ?? 0)
  const set = (part: Partial<typeof details>) => setDetails((before) => ({ ...before, ...part }))
  const parsed = SellerDetails.safeParse({
    ...details,
    country: 'DE',
    register: details.register.trim() || null,
    taxNumber: details.taxNumber.trim() || null,
    vatId: details.vatId.replace(/[\s.-]/g, '').toUpperCase() || null,
    rate:
      details.taxation === 'small'
        ? 0
        : /^\d{1,2}$/.test(details.rate.trim())
          ? Number(details.rate)
          : Number.NaN,
    prefix: details.prefix.trim().toUpperCase(),
  })
  const text = (
    key: Exclude<keyof typeof details, 'taxation' | 'active'>,
    label: Label,
    maxLength: number,
    optional = false,
  ) => (
    <Field
      type={key === 'email' ? 'email' : 'text'}
      autoComplete="off"
      label={t(label)}
      value={details[key]}
      change={(value) => set({ [key]: value })}
      maxLength={maxLength}
      optional={optional}
    />
  )
  return (
    <Form
      title={t('csSeller')}
      label={t('paySave')}
      ready={parsed.success}
      close={close}
      run={() =>
        parsed.success
          ? save({ version, details: parsed.data, retentionPaused: paused })
          : Promise.resolve()
      }
      failure={failure}
    >
      <p className="sub">{t('csIntro')}</p>
      {text('name', 'csName', 200)}
      {text('street', 'ciStreet', 200)}
      <div className="ci-place">
        {text('postal', 'ciPostal', 20)}
        {text('city', 'ciCity', 120)}
      </div>
      {text('email', 'csEmail', 254)}
      {text('register', 'csRegister', 200, true)}
      <div className="ci-pair">
        {text('taxNumber', 'csTaxNumber', 40, true)}
        {text('vatId', 'ciVat', 14, true)}
      </div>
      <p className="sub">{t('csTaxId')}</p>
      <div className="ci-pair ci-form">
        <div className="field text">
          <span aria-hidden="true">{t('csTaxation')}</span>
          <Select
            label={t('csTaxation')}
            value={details.taxation}
            change={(taxation) => set({ taxation })}
            options={[
              ...(details.taxation ? [] : [{ value: '' as const, label: t('csChoose') }]),
              { value: 'regular' as const, label: t('csRegular') },
              { value: 'small' as const, label: t('csSmall') },
            ]}
          />
        </div>
        {details.taxation === 'regular' && text('rate', 'csRate', 2)}
      </div>
      {text('prefix', 'csPrefix', 8)}
      <p className="sub">{t('csPrefixNote', { example: 'RE' })}</p>
      <Check
        label={t('csActive')}
        note={t('csActiveNote')}
        checked={details.active}
        change={(active) => set({ active })}
      />
      <Check label={t('csPause')} note={t('csPauseNote')} checked={paused} change={setPaused} />
    </Form>
  )
}

import { useState, type ReactNode } from 'react'
import {
  InvoiceDetails,
  type InvoiceBlock,
  type InvoiceView,
} from '@crawlfoundry/contracts/customer-invoice'
import { Button, Field, Notice, Select } from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useInvoices } from './customer-invoice-api.ts'
import type { Label, Locale, Translate } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'

export type BuyerPage = Pick<OrganizationPage, 't' | 'locale' | 'data' | 'generation' | 'feed'> & {
  view: Pick<OrganizationPage['view'], 'organization'>
}
type Profile = InvoiceView['profile']

// The EU, where we can sell ourselves, and neighbours whose buyers are sent on.
const countries =
  'AT BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IT LI LT LU LV MT NL NO PL PT RO SE SI SK US'.split(
    ' ',
  )
export const countryName = (code: string, locale: Locale) =>
  new Intl.DisplayNames(locale, { type: 'region' }).of(code) ?? code

const names = {
  country: 'ciCountry',
  name: 'ciName',
  street: 'ciStreet',
  postal: 'ciPostal',
  city: 'ciCity',
  vatId: 'ciVat',
  email: 'ciEmail',
  reference: 'ciReferenceShort',
} as const satisfies Record<string, Label>
const isName = (key: unknown): key is keyof typeof names => typeof key === 'string' && key in names

// Why these details allow no purchase from us.
export function blockText(
  { blocked, missing }: InvoiceBlock,
  t: Translate,
  locale: Locale,
  // The seller that can take the purchase instead.
  merchant?: string,
) {
  switch (blocked) {
    case 'seller':
      return t('ciBlockSeller')
    case 'profile':
      return t('ciBlockProfile', {
        fields: new Intl.ListFormat(locale).format((missing ?? []).map((key) => t(names[key]))),
      })
    case 'business':
      return t('payPrivateText')
    case 'outside':
      return merchant ? t('ciBlockOutsideMerchant', { provider: merchant }) : t('ciBlockOutside')
    case 'abroad':
      return t('ciBlockAbroad')
    case 'vat':
      return t('ciBlockVat')
  }
}

// The one form for the details of the buyer, in the tab and inside a purchase.
export function InvoiceDetailsForm({
  profile,
  submit,
  close,
  saved,
  children,
  ...page
}: BuyerPage & {
  profile: Profile
  submit: Label
  close?: () => void
  // Runs after the details are stored. A label it returns stays visible as a warning.
  saved: () => Promise<Label | undefined>
  children?: ReactNode
}) {
  const { t, locale, view, feed } = page
  const { api, refresh } = useInvoices(page, 1, false)
  const [details, setDetails] = useState(() => ({
    name: profile?.name ?? view.organization.name,
    street: profile?.street ?? '',
    postal: profile?.postal ?? '',
    city: profile?.city ?? '',
    country: profile?.country ?? 'DE',
    vatId: profile?.vatId ?? '',
    email: profile?.email ?? '',
    reference: profile?.reference ?? '',
    locale: profile?.locale ?? locale,
  }))
  // Kept, so a change by somebody else in between is noticed and never overwritten.
  const [version, setVersion] = useState(profile?.version ?? 0)
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState<string>()
  const set = (part: Partial<typeof details>) => setDetails((before) => ({ ...before, ...part }))
  const text = (key: 'name' | 'street' | 'postal' | 'city', maxLength: number, autoComplete: string) => (
    <Field
      type="text"
      label={t(names[key])}
      value={details[key]}
      change={(value) => set({ [key]: value })}
      maxLength={maxLength}
      autoComplete={autoComplete}
      disabled={busy}
    />
  )
  async function save() {
    const parsed = InvoiceDetails.safeParse({
      ...details,
      kind: 'business',
      vatId: details.vatId.trim() || null,
      email: details.email.trim() || null,
      reference: details.reference.trim() || null,
    })
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0]
      return setWarning(t('ciInvalid', { field: isName(field) ? t(names[field]) : t('ciDetails') }))
    }
    setBusy(true)
    setWarning(undefined)
    try {
      const { result } = await api.command({
        action: 'save',
        version,
        details: parsed.data,
      })
      if (result === 'ok') setVersion(version + 1)
      const left = result === 'ok' ? await saved() : 'ciConflict'
      await refresh()
      if (left) setWarning(t(left))
    } catch (error) {
      setWarning(t(errorLabel(error)))
    }
    setBusy(false)
  }
  const offered = countries.includes(details.country) ? countries : [...countries, details.country]
  return (
    <form
      className="stack ci-form"
      aria-label={t('ciDetails')}
      onSubmit={(event) => {
        event.preventDefault()
        save().catch(feed.fail)
      }}
    >
      <p className="sub">{t('ciBusinessOnly')}</p>
      {text('name', 200, 'organization')}
      {text('street', 200, 'street-address')}
      <div className="ci-place">
        {text('postal', 20, 'postal-code')}
        {text('city', 120, 'address-level2')}
      </div>
      <div className="ci-pair">
        <div className="field text">
          <span aria-hidden="true">{t('ciCountry')}</span>
          <Select
            label={t('ciCountry')}
            value={details.country}
            change={(country) => set({ country })}
            disabled={busy}
            options={offered
              .map((value) => ({ value, label: countryName(value, locale) }))
              .sort((a, b) => a.label.localeCompare(b.label, locale))}
          />
        </div>
        <Field
          type="text"
          label={t(details.country === 'DE' ? 'ciVatOptional' : 'ciVat')}
          value={details.vatId}
          change={(vatId) => set({ vatId })}
          maxLength={24}
          autoComplete="off"
          disabled={busy}
          optional
        />
      </div>
      <div className="ci-pair ci-extra">
        <Field
          type="email"
          label={t('ciEmail')}
          placeholder={t('ciEmailHint')}
          value={details.email}
          change={(email) => set({ email })}
          autoComplete="email"
          disabled={busy}
          optional
        />
        <Field
          type="text"
          label={t('ciReference')}
          value={details.reference}
          change={(reference) => set({ reference })}
          maxLength={100}
          autoComplete="off"
          disabled={busy}
          optional
        />
      </div>
      {/* The first time it is the language of the page. */}
      {profile && (
        <div className="field text">
          <span aria-hidden="true">{t('ciLanguage')}</span>
          <Select
            label={t('ciLanguage')}
            value={details.locale}
            change={(next) => set({ locale: next })}
            disabled={busy}
            options={[
              { value: 'de', label: t('ciGerman') },
              { value: 'en', label: t('ciEnglish') },
            ]}
          />
        </div>
      )}
      {children}
      {warning && <Notice alert title={warning} />}
      <div className="actions end">
        {close && (
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
        )}
        <Button variant="primary" type="submit" disabled={busy}>
          {t(submit)}
        </Button>
      </div>
    </form>
  )
}

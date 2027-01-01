import { useState } from 'react'
import { RegistrationLinks } from '@crawlfoundry/contracts/session'
import { WelcomeSetting, type WelcomeOverview } from '@crawlfoundry/contracts/signup'
import { Button, Check, ChoiceCard, Field, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { Row, WaitingRow } from './admin-parts.tsx'
import { useSessionPage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'
import { euro, parseEurCents } from './order-money.tsx'
import { useSignups, useWelcome } from './registration-store.ts'
import { SettingDialog } from './site-settings-form.tsx'

const maximumCents = 100_000_000

export function AdminRegistration() {
  return (
    <div className="stack rg-page">
      <Registration />
      <Welcome />
    </div>
  )
}

function Registration() {
  const { t } = useSessionPage()
  const { query, busy, error, save, clear, again, allow: open, link } = useSignups()
  const [links, setLinks] = useState<{ terms: string; privacy: string }>()
  if (query.isPending) return <Loading label={t('loading')} />
  if (!query.data)
    return (
      <Panel>
        <LoadProblem error={query.error} retry={again} />
      </Panel>
    )
  const { allowed, way, requests, links: stored } = query.data
  const allow = (next: boolean) => {
    if (!busy && next !== allowed) save(open(next))
  }
  const draft = RegistrationLinks.safeParse({
    terms: links?.terms.trim() || null,
    privacy: links?.privacy.trim() || null,
  })
  return (
    <>
      <Panel title={t('rgWho')}>
        <fieldset className="rg-choice" disabled={busy}>
          <legend className="sr">{t('rgWho')}</legend>
          <ChoiceCard
            name="registration"
            icon="mail"
            title={t('rgInvited')}
            description={t('rgInvitedText')}
            checked={!allowed}
            change={() => allow(false)}
          />
          <ChoiceCard
            name="registration"
            icon="globe"
            title={t('rgOpen')}
            description={t(allowed && way === 'approval' ? 'rgOpenApproval' : 'rgOpenText')}
            checked={allowed}
            change={() => allow(true)}
          />
        </fieldset>
        {error && !links && <Notice alert tone="red" title={t(error)} />}
      </Panel>
      {requests.length > 0 && (
        <Panel title={t('rgWaiting')}>
          <ul className="ad-rows">
            <WaitingRow count={requests.length} />
          </ul>
        </Panel>
      )}
      <Panel
        title={t('rgLinks')}
        tools={
          <Button
            icon="edit"
            disabled={busy}
            onClick={() => {
              clear()
              setLinks({ terms: stored.terms ?? '', privacy: stored.privacy ?? '' })
            }}
          >
            {t('adChange')}
          </Button>
        }
      >
        <ul className="ad-rows">
          {(['terms', 'privacy'] as const).map((name) => (
            <Row key={name} top={t(name === 'terms' ? 'suTerms' : 'rgPrivacy')}>
              <span className="rg-link">{stored[name] ?? t('rgNoLink')}</span>
            </Row>
          ))}
        </ul>
      </Panel>
      {links && (
        <SettingDialog
          title={t('rgLinks')}
          close={() => setLinks(undefined)}
          busy={busy}
          blocked={!draft.success}
          notice={error && <p role="alert">{t(error)}</p>}
          save={() => {
            if (draft.success) save(link(draft.data), () => setLinks(undefined))
          }}
        >
          <p>{t('rgLinksText')}</p>
          <Field
            type="text"
            label={t('suTerms')}
            placeholder="https://"
            value={links.terms}
            change={(terms) => setLinks({ ...links, terms })}
            maxLength={508}
            autoComplete="off"
          />
          <Field
            type="text"
            label={t('rgPrivacy')}
            placeholder="https://"
            value={links.privacy}
            change={(privacy) => setLinks({ ...links, privacy })}
            maxLength={508}
            autoComplete="off"
          />
        </SettingDialog>
      )}
    </>
  )
}

const states = {
  off: 'wgOff',
  open: 'wgOn',
  day: 'wgDayFull',
  month: 'wgMonthFull',
  total: 'wgTotalFull',
} as const satisfies Record<WelcomeOverview['budget']['status'], Label>
type Draft = {
  total: string
  monthly: string
  daily: string
  days: string
  active: boolean
  freeAudit: boolean
}

// Only a hosted installation gives credit away, so an own server shows nothing.
function Welcome() {
  const { t, locale } = useSessionPage()
  const { query, busy, error, save, clear, again, set } = useWelcome()
  const [draft, setDraft] = useState<Draft>()
  if (query.isPending) return null
  if (!query.data)
    return (
      <Panel title={t('wgTitle')}>
        <LoadProblem error={query.error} retry={again} />
      </Panel>
    )
  const now = query.data
  if (!now.available) return null
  const { budget } = now
  const amount = (cents: number) => euro(cents, locale)
  const plain = (cents: number) => (cents / 100).toLocaleString(locale, { useGrouping: false })
  const daily = parseEurCents(draft?.daily ?? '', maximumCents)
  const monthly = parseEurCents(draft?.monthly ?? '', maximumCents)
  const setting = WelcomeSetting.safeParse({
    total:
      draft?.total === '' && !draft.active && now.total === null
        ? null
        : (parseEurCents(draft?.total ?? '', maximumCents) ?? undefined),
    daily,
    monthly,
    addressDays: /^\d{1,4}$/.test(draft?.days ?? '') ? Number(draft?.days) : null,
    active: draft?.active,
    freeAudit: draft?.freeAudit,
  })
  const fits =
    setting.success &&
    setting.data.daily <= setting.data.monthly &&
    (setting.data.total === null || setting.data.monthly <= setting.data.total)
  const notice = error && <p role="alert">{t(error)}</p>
  return (
    <>
      <Panel
        title={t('wgTitle')}
        tools={
          <Button
            icon="edit"
            disabled={busy}
            onClick={() => {
              clear()
              setDraft({
                total: now.total === null ? '' : plain(now.total),
                monthly: plain(now.monthly),
                daily: plain(now.daily),
                days: String(now.addressDays),
                active: now.active,
                freeAudit: now.freeAudit,
              })
            }}
          >
            {t('adChange')}
          </Button>
        }
      >
        <ul className="ad-rows">
          {now.reviews.length > 0 && <WaitingRow count={now.reviews.length} />}
          <Row
            top={t(states[budget.status])}
            sub={t(budget.status === 'off' ? 'wgOffText' : 'wgOnText')}
          />
          <Row
            top={now.total === null ? t('wgNoTotal') : t('wgTotal', { amount: amount(now.total) })}
            sub={t('wgPromised', { amount: amount(budget.committedCents) })}
          />
          <Row
            top={t('wgMonth', { amount: amount(now.monthly) })}
            sub={t('wgPromised', { amount: amount(budget.monthCents) })}
          />
          <Row
            top={t('wgDay', { amount: amount(now.daily) })}
            sub={t('wgPromised', { amount: amount(budget.todayCents) })}
          />
          <Row top={t('wgSpent')} sub={t('wgSpentText')}>
            {amount(budget.actualCents)}
          </Row>
          <Row top={t('wgFree')} sub={t('wgFreeText')}>
            {t(now.freeAudit ? 'wgOn' : 'wgOff')}
          </Row>
          <Row top={t('wgAddress')} sub={t('wgAddressText')}>
            {t('wgDays', { count: now.addressDays })}
          </Row>
        </ul>
      </Panel>
      {draft && (
        <SettingDialog
          title={t('wgTitle')}
          close={() => setDraft(undefined)}
          busy={busy}
          blocked={!fits}
          notice={notice}
          save={() => {
            if (setting.success) save(set(setting.data), () => setDraft(undefined))
          }}
        >
          <Check
            label={t('wgActive')}
            checked={draft.active}
            change={(active) => setDraft({ ...draft, active })}
          />
          <p className="sub">{t('wgActiveText')}</p>
          <Field
            type="text"
            label={t('wgTotalField')}
            value={draft.total}
            change={(total) => setDraft({ ...draft, total })}
            maxLength={10}
            autoComplete="off"
          />
          <Field
            type="text"
            label={t('wgMonthField')}
            value={draft.monthly}
            change={(value) => setDraft({ ...draft, monthly: value })}
            maxLength={10}
            autoComplete="off"
          />
          <Field
            type="text"
            label={t('wgDayField')}
            value={draft.daily}
            change={(value) => setDraft({ ...draft, daily: value })}
            maxLength={10}
            autoComplete="off"
          />
          {!fits && <p role="alert">{t('wgLimits')}</p>}
          <Check
            label={t('wgFree')}
            checked={draft.freeAudit}
            change={(freeAudit) => setDraft({ ...draft, freeAudit })}
          />
          <p className="sub">{t('wgFreeText')}</p>
          <Field
            type="text"
            label={t('wgDaysField')}
            value={draft.days}
            change={(value) => setDraft({ ...draft, days: value.replace(/\D/g, '') })}
            maxLength={4}
            autoComplete="off"
          />
          <p className="sub">{t('wgAddressText')}</p>
        </SettingDialog>
      )}
    </>
  )
}

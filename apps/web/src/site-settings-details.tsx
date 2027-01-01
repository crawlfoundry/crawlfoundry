import { useState } from 'react'
import { canAdminister, canInvite, type Organization } from '@crawlfoundry/contracts/organization'
import {
  Preferences,
  WebsiteDomain,
  type PreferencePatch,
  type Settings,
} from '@crawlfoundry/contracts/settings'
import { WorkspaceSlug } from '@crawlfoundry/contracts/slugs'
import { Button, Check, Field, Select } from '@crawlfoundry/ui'
import { slugApi } from './address-book.ts'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { useOverviewAreas } from './overview-hidden.tsx'
import { areas } from './overview-parts.tsx'
import { useKeepOptions } from './site-options.ts'
import { BudgetRow } from './site-settings-budget.tsx'
import { ClientRow } from './site-settings-customer.tsx'
import { SettingsSection } from './site-settings-form.tsx'
import { CopyIcon, DetailRow, OpenRow, Pencil, useRow } from './site-settings-rows.tsx'
import { changePeriod, useSlugChange } from './slug-change.ts'

type RowProps = { current: Settings; reload: () => void; editable: boolean }

// Saves one detail together with the value this person saw. Only a change of the same detail
// by somebody else is a conflict.
export function useDetail(reload: () => void) {
  const { site, client, t } = usePage()
  const keep = useKeepOptions()
  const row = useRow()
  const command = useCommand()
  return {
    ...row,
    ...command,
    send: (patch: PreferencePatch) =>
      command.run(
        async () => {
          const result = await client.preferences(patch)
          if (result.workspaceId !== site.workspaceId) throw new RequestError('proxy')
          return result
        },
        (result) => {
          keep(result)
          row.saved(t('ssSaved'))
        },
      ),
    again: () => {
      command.dismiss()
      row.close()
      reload()
    },
  }
}

function NameRow({ current, reload, editable }: RowProps) {
  const { t, site } = usePage()
  const detail = useDetail(reload)
  const [seen, see] = useState(current)
  const [text, write] = useState('')
  const label = t('ssName')
  const shown = current.name ?? site.domain
  if (!detail.open || !editable)
    return (
      <DetailRow
        back={detail.back}
        label={label}
        value={shown}
        action={
          editable && (
            <Pencil
              label={label}
              begin={() => {
                see(current)
                write(shown)
                detail.begin()
              }}
            />
          )
        }
      />
    )
  // The domain itself is no own name.
  const name = text.trim() === site.domain ? null : text.trim()
  const valid = Preferences.shape.name.safeParse(name).success
  return (
    <OpenRow
      label={label}
      busy={detail.busy}
      blocked={!valid || name === seen.name}
      error={detail.error}
      save={() => detail.send({ revision: seen.revision, name, was: { name: seen.name } })}
      close={detail.close}
      reload={detail.again}
    >
      <Field
        label={label}
        type="text"
        value={text}
        change={(value) => {
          write(value)
          detail.dismiss()
        }}
        maxLength={Math.max(100, site.domain.length)}
        autoComplete="off"
      />
    </OpenRow>
  )
}

function DomainRow({ current, reload, editable }: RowProps) {
  const { t } = usePage()
  const detail = useDetail(reload)
  const [seen, see] = useState(current)
  const [text, write] = useState('')
  const label = t('ssCorrectDomain')
  const allowed = editable && current.canCorrectDomain
  if (!detail.open || !allowed)
    return (
      <DetailRow
        back={detail.back}
        label={t('siteDomain')}
        tip={t(allowed ? 'ssCorrectHint' : 'ssDomainHelp')}
        value={current.domain}
        action={
          allowed && (
            <Button
              variant="ghost"
              className="icon-only"
              icon="edit"
              aria-label={label}
              title={label}
              onClick={() => {
                see(current)
                write(current.domain)
                detail.begin()
              }}
            />
          )
        }
      />
    )
  const domain = WebsiteDomain.safeParse(text).data
  return (
    <OpenRow
      label={label}
      busy={detail.busy}
      blocked={!domain || domain === seen.domain}
      error={detail.error}
      close={detail.close}
      reload={detail.again}
      save={() => {
        if (domain) detail.send({ revision: seen.revision, domain })
      }}
    >
      <Field
        label={label}
        value={text}
        maxLength={253}
        autoComplete="off"
        change={(value) => {
          write(value)
          detail.dismiss()
        }}
      />
      <p className="sub">{t('ssCorrectHint')}</p>
    </OpenRow>
  )
}

function MarketRow({ current, reload, editable }: RowProps) {
  const { t, locale } = usePage()
  const detail = useDetail(reload)
  const [seen, see] = useState(current)
  const [draft, write] = useState<Pick<Settings, 'market' | 'language'>>(current)
  const { market, language } = draft
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const label = t('ssMarket')
  if (!detail.open || !editable)
    return (
      <DetailRow
        back={detail.back}
        label={label}
        tip={t('ssMarketHelp')}
        value={[
          names.of(current.market) ?? current.market,
          languages.of(current.language) ?? current.language,
        ].join(', ')}
        action={
          editable && (
            <Pencil
              label={label}
              begin={() => {
                see(current)
                write(current)
                detail.begin()
              }}
            />
          )
        }
      />
    )
  const change = (next: Partial<typeof draft>) => {
    write({ market, language, ...next })
    detail.dismiss()
  }
  return (
    <OpenRow
      label={label}
      tip={t('ssMarketHelp')}
      busy={detail.busy}
      blocked={market === seen.market && language === seen.language}
      error={detail.error}
      save={() =>
        detail.send({
          revision: seen.revision,
          ...{ market, language },
          was: { market: seen.market, language: seen.language },
        })
      }
      close={detail.close}
      reload={detail.again}
    >
      <div className="detail-pair">
        <Select
          label={t('ssCountry')}
          value={market}
          options={Preferences.shape.market.options.map((value) => ({
            value,
            label: names.of(value) ?? value,
          }))}
          change={(value) => change({ market: value })}
        />
        <Select
          label={t('contentLanguage')}
          value={language}
          options={Preferences.shape.language.options.map((value) => ({
            value,
            label: languages.of(value) ?? value,
          }))}
          change={(value) => change({ language: value })}
        />
      </div>
    </OpenRow>
  )
}

function AddressRow({ current, editable }: Pick<RowProps, 'current' | 'editable'>) {
  const { t, site, data, href, locale } = usePage()
  const row = useRow()
  const [text, write] = useState('')
  const slug = useSlugChange({
    kind: 'workspace',
    slug: site.slug,
    slugWindow: site.slugWindow,
    save: (value) => slugApi(data.identity.session).renameWorkspace(site, value),
  })
  if (!site.slug) return null
  const label = t('adSlug')
  const tip = t('ssAddressTip')
  const shown = '…/w/' + site.slug
  const last = current.addressTiming?.lastChangeAt
  const date = (at: number) => displayDate(at, locale)
  if (!row.open || !editable || slug.blocked)
    return (
      <DetailRow
        back={row.back}
        label={label}
        tip={tip}
        value={
          <span className="detail-address">
            <code>{shown}</code>
            <CopyIcon
              text={location.origin + href('/uebersicht', { site: site.workspaceId })}
              label={t('ssAddressCopy')}
            />
          </span>
        }
        hint={
          editable &&
          slug.blocked &&
          slug.next &&
          (last
            ? t('ssAddressLocked', { last: date(last), next: date(slug.next) })
            : t('adSlugNext', { date: date(slug.next) }))
        }
        action={
          editable &&
          !slug.blocked && (
            <Pencil
              label={label}
              begin={() => {
                write(site.slug ?? '')
                slug.dismiss()
                row.begin()
              }}
            />
          )
        }
      />
    )
  const valid = WorkspaceSlug.safeParse(text).success
  return (
    <OpenRow
      label={label}
      tip={tip}
      busy={slug.busy}
      blocked={!valid || text === site.slug}
      error={undefined}
      save={() => {
        slug.submit(text, () => row.saved(t('ssAddressSaved')))
      }}
      close={row.close}
      reload={slug.dismiss}
    >
      <div className="detail-prefix">
        <code>…/w/</code>
        <Field
          label={label}
          type="text"
          value={text}
          change={(value) => {
            write(value.trim().toLowerCase())
            slug.dismiss()
          }}
          maxLength={100}
          autoComplete="off"
        />
      </div>
      {slug.problem ? (
        <p role="alert" className="detail-problem">
          {t(slug.problem)}
        </p>
      ) : (
        <p className="sub" role="status">
          {valid
            ? slug.correction
              ? t('adSlugCorrection', { date: date(slug.correction) })
              : t('ssAddressAfter', { date: date(slug.now + changePeriod) })
            : t('adSlugFormat')}
        </p>
      )}
    </OpenRow>
  )
}

function AreasRow({ editable }: { editable: boolean }) {
  const { t, client } = usePage()
  const row = useRow()
  const { run, busy, error, dismiss } = useCommand()
  const { offered, hidden } = useOverviewAreas()
  const [draft, write] = useState(hidden)
  const label = t('overview')
  const value = hidden.length ? t('ssAreasHidden', { count: hidden.length }) : t('ssAreasAll')
  if (!row.open || !editable)
    return (
      <DetailRow
        back={row.back}
        label={label}
        tip={t('ovAreasHelp')}
        value={value}
        action={
          editable && (
            <Pencil
              label={label}
              begin={() => {
                write(hidden)
                row.begin()
              }}
            />
          )
        }
      />
    )
  const hide = draft.filter((area) => !hidden.includes(area))
  const show = hidden.filter((area) => !draft.includes(area))
  return (
    <OpenRow
      label={label}
      tip={t('ovAreasHelp')}
      busy={busy}
      blocked={!hide.length && !show.length}
      error={error}
      save={() =>
        run(
          () => client.arrangeOverview({ hide, show }),
          () => row.saved(t('ssSaved')),
        )
      }
      close={row.close}
      reload={dismiss}
    >
      <div className="detail-checks">
        {offered.map((area) => (
          <Check
            key={area}
            label={t(areas[area][0])}
            checked={!draft.includes(area)}
            change={(shown) => {
              write(shown ? draft.filter((other) => other !== area) : [...draft, area])
              dismiss()
            }}
          />
        ))}
      </div>
    </OpenRow>
  )
}

export function SiteDetails({
  current,
  org,
  reload,
}: {
  current: Settings
  org: Organization | undefined
  reload: () => void
}) {
  const { t, site } = usePage()
  const editable = current.canManage && site.canStart
  const administers = !!org && canAdminister(org) && editable
  const shared = { current, reload, editable }
  return (
    <SettingsSection
      title={current.name ?? site.domain}
      subtitle={site.archived ? undefined : t(editable ? 'ssRowsHint' : 'preferencesDenied')}
      tools={<CopyIcon text={site.workspaceId} label={t('ssIdCopy')} />}
    >
      <NameRow {...shared} />
      {administers && <ClientRow org={org} />}
      {org && canInvite(org) && editable && !site.archived && <BudgetRow org={org} />}
      <DomainRow {...shared} />
      <MarketRow {...shared} />
      <AddressRow current={current} editable={administers} />
      <AreasRow editable={!!site.canManage && editable} />
    </SettingsSection>
  )
}

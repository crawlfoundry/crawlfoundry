import { useState } from 'react'
import { Preferences, type Settings } from '@crawlfoundry/contracts/settings'
import { Field, LockedField, Select } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import { ChangedElsewhere, SaveSettings, SettingsSection } from './site-settings-form.tsx'
import { auditPageLimit } from '@crawlfoundry/contracts/audit'
import { pageLimitOptions } from './audit-scope.tsx'

function DefaultFields({
  value,
  patch,
}: {
  value: Preferences
  patch: (update: Partial<Preferences>) => void
}) {
  const { t, site, locale } = usePage()
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  return (
    <>
      <Field
        label={t('websiteName')}
        type="text"
        value={value.name ?? site.domain}
        change={(name) => patch({ name: name === site.domain ? null : name })}
        maxLength={Math.max(100, site.domain.length)}
      />
      <div className="site-setting-field">
        <LockedField label={t('siteDomain')} value={site.domain} />
        <p>{t('ssDomainHelp')}</p>
      </div>
      <div className="site-setting-field">
        <div className="settings-pair">
          <div className="field">
            <span>{t('market')}</span>
            <Select
              label={t('market')}
              value={value.market}
              options={Preferences.shape.market.options.map((market) => ({
                value: market,
                label: names.of(market) ?? market,
              }))}
              change={(market) => patch({ market })}
            />
          </div>
          <div className="field">
            <span>{t('contentLanguage')}</span>
            <Select
              label={t('contentLanguage')}
              value={value.language}
              options={[
                { value: 'de', label: 'Deutsch' },
                { value: 'en', label: 'English' },
              ]}
              change={(language) => patch({ language })}
            />
          </div>
        </div>
        <p>{t('ssMarketHelp')}</p>
      </div>
    </>
  )
}

export function PreferencesPanel({
  current,
  crawler,
  reload,
}: {
  current: Settings
  crawler: boolean
  reload: () => void
}) {
  const { t, site, client } = usePage()
  const [draft, setDraft] = useState<Preferences>()
  const [saved, setSaved] = useState<Settings>()
  const { run, busy, error, dismiss } = useCommand()
  const base = saved && saved.revision > current.revision ? saved : current
  const { name, market, language, pageLimit, revision } = base
  const value = draft ?? { name, market, language, pageLimit, revision }
  const differs = (candidate: Preferences) =>
    (candidate.name ?? site.domain) !== (name ?? site.domain) ||
    candidate.market !== market ||
    candidate.language !== language ||
    candidate.pageLimit !== pageLimit
  const valid = Preferences.safeParse(value)
  const dirty = !valid.success || differs(valid.data)
  const conflict =
    (dirty && value.revision !== revision) ||
    (error instanceof RequestError && error.code === 'conflict')
  const patch = (update: Partial<Preferences>) => {
    const next = { ...value, ...update }
    setDraft(differs(next) ? next : undefined)
    dismiss()
  }
  const discard = () => {
    setDraft(undefined)
    dismiss()
  }
  const save = () => {
    if (!site.canStart || !base.canManage || !dirty || busy || conflict || !valid.success) return
    run(
      async () => {
        const result = await client.preferences(valid.data)
        if (result.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return result
      },
      (result) => {
        setSaved(result)
        setDraft(undefined)
        reload()
      },
    )
  }
  return (
    <SettingsSection
      title={t(crawler ? 'crawler' : 'site')}
      subtitle={t(crawler ? 'crawlSettingsHelp' : 'ssSiteHelp')}
      save={save}
    >
      <fieldset className="settings-fields" disabled={!site.canStart || !base.canManage || busy}>
        {crawler ? (
          <>
            <div className="field">
              <span>{t('perRun')}</span>
              <Select
                label={t('perRun')}
                options={pageLimitOptions(1, auditPageLimit, value.pageLimit).map((count) => ({
                  value: String(count),
                  label: String(count),
                }))}
                value={String(value.pageLimit)}
                change={(limit) => patch({ pageLimit: Number(limit) })}
              />
            </div>
            <dl>
              <dt>{t('rendering')}</dt>
              <dd>{t('staticOnly')}</dd>
              <dt>{t('amount')}</dt>
              <dd>{t('cost')}</dd>
            </dl>
          </>
        ) : (
          <DefaultFields value={value} patch={patch} />
        )}
      </fieldset>
      {conflict ? (
        <ChangedElsewhere
          reload={() => {
            discard()
            setSaved(undefined)
            reload()
          }}
        />
      ) : error !== undefined ? (
        <LoadProblem error={error} retry={save} />
      ) : null}
      {(!base.canManage || site.canStart) && (
        <SaveSettings
          dirty={dirty}
          discard={discard}
          busy={busy}
          readOnly={!base.canManage}
          blocked={conflict || !valid.success}
          status={
            !valid.success
              ? t('ssInvalidName')
              : !dirty && saved?.revision === revision
                ? t('preferencesSaved')
                : undefined
          }
        />
      )}
    </SettingsSection>
  )
}

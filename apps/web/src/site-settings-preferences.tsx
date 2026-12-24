import { useState, type ReactNode } from 'react'
import { Preferences, type Settings } from '@crawlfoundry/contracts/settings'
import { Button, Field, LockedField, Select, TextArea } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import { ChangedElsewhere, SettingDialog, SettingRow, SettingsSection } from './site-settings-form.tsx'
import { auditPageLimit } from '@crawlfoundry/contracts/audit'
import { CrawlDefaults, depthLimit, excludeLimit } from '@crawlfoundry/contracts/fetch'
import { pageLimitOptions, paths } from './audit-scope.tsx'
import { useSiteQuery } from './feature-state.tsx'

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

type Setting = 'pageLimit' | keyof CrawlDefaults
const settingLabel = {
  pageLimit: 'perRun',
  rendering: 'crRendering',
  maxDepth: 'crMaxDepth',
  exclude: 'crSkip',
} as const
const renderingLabel = { auto: 'crRenderAuto', all: 'crRenderAll', off: 'crRenderOff' } as const

function CrawlField({
  setting,
  value,
  patch,
}: {
  setting: Setting
  value: Preferences
  patch: (update: Partial<Preferences>) => void
}) {
  const { t, locale } = usePage()
  const [skip, setSkip] = useState(value.crawl.exclude.join('\n'))
  const { crawl } = value
  const label = t(settingLabel[setting])
  if (setting === 'exclude')
    return (
      <div className="site-setting-field">
        <TextArea
          label={label}
          rows={4}
          value={skip}
          placeholder={'/warenkorb\n/suche'}
          change={(text) => {
            setSkip(text)
            patch({ crawl: { ...crawl, exclude: paths(text) } })
          }}
        />
        <p>{t('crSkipHint')}</p>
      </div>
    )
  const select =
    setting === 'pageLimit' ? (
      <Select
        label={label}
        options={pageLimitOptions(1, auditPageLimit, value.pageLimit).map((count) => ({
          value: String(count),
          label: count.toLocaleString(locale),
        }))}
        value={String(value.pageLimit)}
        change={(limit) => patch({ pageLimit: Number(limit) })}
      />
    ) : setting === 'rendering' ? (
      <Select
        label={label}
        options={CrawlDefaults.shape.rendering.options.map((mode) => ({
          value: mode,
          label: t(renderingLabel[mode]),
        }))}
        value={crawl.rendering}
        change={(rendering) => patch({ crawl: { ...crawl, rendering } })}
      />
    ) : (
      <Select
        label={label}
        options={[
          { value: '', label: t('crDepthAny') },
          ...Array.from({ length: depthLimit }, (_, i) => ({
            value: String(i + 1),
            label: t('crDepthOf', { count: i + 1 }),
          })),
        ]}
        value={crawl.maxDepth === null ? '' : String(crawl.maxDepth)}
        change={(depth) => patch({ crawl: { ...crawl, maxDepth: depth ? Number(depth) : null } })}
      />
    )
  return (
    <div className="site-setting-field">
      <div className="field">
        <span>{label}</span>
        {select}
      </div>
      {setting !== 'pageLimit' && <p>{t(setting === 'rendering' ? 'crRenderHint' : 'crDepthHint')}</p>}
    </div>
  )
}

function PreferencesDialog({
  current,
  title,
  invalid,
  reload,
  close,
  children,
}: {
  current: Settings
  title: string
  invalid: string
  reload: () => void
  close: (saved: boolean) => void
  children: (value: Preferences, patch: (update: Partial<Preferences>) => void) => ReactNode
}) {
  const { site, client } = usePage()
  const { name, market, language, pageLimit, crawl, revision } = current
  const [draft, setDraft] = useState<Preferences>()
  const { run, busy, error, dismiss } = useCommand()
  const value = draft ?? { name, market, language, pageLimit, crawl, revision }
  const differs = (candidate: Preferences) =>
    (candidate.name ?? site.domain) !== (name ?? site.domain) ||
    candidate.market !== market ||
    candidate.language !== language ||
    candidate.pageLimit !== pageLimit ||
    candidate.crawl.rendering !== crawl.rendering ||
    candidate.crawl.maxDepth !== crawl.maxDepth ||
    candidate.crawl.exclude.join('\n') !== crawl.exclude.join('\n')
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
  const save = () => {
    if (!dirty || busy || conflict || !valid.success) return
    run(
      async () => {
        const result = await client.preferences(valid.data)
        if (result.workspaceId !== site.workspaceId) throw new RequestError('proxy')
        return result
      },
      () => {
        reload()
        close(true)
      },
    )
  }
  return (
    <SettingDialog
      title={title}
      close={() => close(false)}
      save={save}
      busy={busy}
      blocked={!dirty || conflict || !valid.success}
      notice={
        conflict ? (
          <ChangedElsewhere
            reload={() => {
              setDraft(undefined)
              dismiss()
              reload()
            }}
          />
        ) : error !== undefined ? (
          <LoadProblem error={error} retry={save} />
        ) : !valid.success ? (
          <p className="sub" role="status">
            {invalid}
          </p>
        ) : null
      }
    >
      {children(value, patch)}
    </SettingDialog>
  )
}

function SavedFoot({ current, saved }: { current: Settings; saved: boolean }) {
  const { t } = usePage()
  if (current.canManage && !saved) return null
  return (
    <footer className="site-setting-foot">
      <span className="sub" role="status">
        {t(current.canManage ? 'preferencesSaved' : 'preferencesDenied')}
      </span>
    </footer>
  )
}

type PanelProps = { current: Settings; reload: () => void }

// What a new crawl of this website starts with. The start dialog only asks what to check.
export function CrawlerPanel({ current, reload }: PanelProps) {
  const { t, site, locale, client } = usePage()
  const [open, setOpen] = useState<Setting>()
  const [saved, setSaved] = useState(false)
  const status = useSiteQuery(['site-crawl'], (signal) => client.crawlStatus(signal), site.canStart)
  const renders = !status.isSuccess || status.data.rendering === true
  const editable = current.canManage && site.canStart
  const { crawl } = current
  const edit = (setting: Setting) =>
    editable && (
      <Button
        icon="edit"
        aria-label={t(settingLabel[setting]) + ': ' + t('agChange')}
        onClick={() => {
          setSaved(false)
          setOpen(setting)
        }}
      >
        {t('agChange')}
      </Button>
    )
  return (
    <SettingsSection title={t('crawler')} subtitle={t('crawlSettingsHelp')}>
      <SettingRow
        label={t('perRun')}
        value={current.pageLimit.toLocaleString(locale)}
        action={edit('pageLimit')}
      />
      <SettingRow
        label={t('crRendering')}
        value={t(renders ? renderingLabel[crawl.rendering] : 'crRenderOff')}
        hint={t(renders ? 'crRenderHint' : 'crRenderNone')}
        action={renders && edit('rendering')}
      />
      <SettingRow
        label={t('crMaxDepth')}
        value={crawl.maxDepth === null ? t('crDepthAny') : t('crDepthOf', { count: crawl.maxDepth })}
        hint={t('crDepthHint')}
        action={edit('maxDepth')}
      />
      <SettingRow
        label={t('crSkip')}
        value={crawl.exclude.length ? crawl.exclude.join(', ') : t('crSkipNone')}
        action={edit('exclude')}
      />
      <SavedFoot current={current} saved={saved} />
      {open && editable && (
        <PreferencesDialog
          current={current}
          title={t(settingLabel[open])}
          invalid={t('crSkipInvalid', { limit: excludeLimit })}
          reload={() => {
            reload()
            status.refetch().catch(() => undefined)
          }}
          close={(done) => {
            setOpen(undefined)
            setSaved(done)
          }}
        >
          {(value, patch) => <CrawlField setting={open} value={value} patch={patch} />}
        </PreferencesDialog>
      )}
    </SettingsSection>
  )
}

export function PreferencesPanel({ current, reload }: PanelProps) {
  const { t, site, locale } = usePage()
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState(false)
  const names = new Intl.DisplayNames(locale, { type: 'region' })
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const editable = current.canManage && site.canStart
  return (
    <SettingsSection
      title={t('site')}
      subtitle={t('ssSiteHelp')}
      tools={
        editable && (
          <Button
            icon="edit"
            onClick={() => {
              setSaved(false)
              setOpen(true)
            }}
          >
            {t('ssEditSite')}
          </Button>
        )
      }
    >
      <SettingRow label={t('websiteName')} value={current.name ?? site.domain} />
      <SettingRow label={t('siteDomain')} value={site.domain} hint={t('ssDomainHelp')} />
      <SettingRow
        label={t('ssMarketLanguage')}
        value={
          (names.of(current.market) ?? current.market) +
          ' · ' +
          (languages.of(current.language) ?? current.language)
        }
        hint={t('ssMarketHelp')}
      />
      <SavedFoot current={current} saved={saved} />
      {open && editable && (
        <PreferencesDialog
          current={current}
          title={t('ssEditSite')}
          invalid={t('ssInvalidName')}
          reload={reload}
          close={(done) => {
            setOpen(false)
            setSaved(done)
          }}
        >
          {(value, patch) => <DefaultFields value={value} patch={patch} />}
        </PreferencesDialog>
      )}
    </SettingsSection>
  )
}
